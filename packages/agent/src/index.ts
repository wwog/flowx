import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { toUSVString } from 'node:util'
import type { Context } from '@flowx/kernel'
import { projectSources, type ProjectService } from '@flowx/projects'
import { objectBody, HttpError, HttpResult, eventStream, type FlowxRequest } from '@flowx/server'
import { agentStore, directory, type Chat, type Turn } from './store.ts'
import { hidden, safeText } from '@flowx/discovery/privacy'
import { browserClient as resolveBrowserClient, desktopBrowser, browserInstructions, browserContext, frontendCheck } from './browser.ts'
import { withRuntimeMcp } from './mcp.ts'
import { agentPolicies } from './provider.ts'
import type { AgentChannel, AgentProvider, AgentsService, ChannelBinding, ChannelMessage, Prompt, SessionQuery, TurnSink, IssueLink } from './provider.ts'
import { channelDialog, type ChannelPrompt } from './channel-dialog.ts'
import { answerMessage } from './answers.ts'
import { channelProgress } from './channel-progress.ts'
import { decodeImage, rasterType, viewedImage } from './tool-images.ts'
import { attachmentStore, filePrompt, type Attachment } from './attachments.ts'
import { requests, turnQueue, type TurnOptions, waitingFor } from './turns.ts'
import { promptSuggestions } from './suggestions.ts'
import { checkBinding, type Task } from './tasks.ts'
import { prepare, review } from './worktree.ts'
import { applyFilePatch } from './file-patch.ts'
import { registerNodes } from './nodes.ts'
export type * from './provider.ts'
export { normalizeAgentUsage } from './provider.ts'

export const inject = ['server']

function defaultChatMode(agent: AgentProvider) {
  return agent.defaultChatMode ?? agent.modes[0].id
}

function checkedDirectory(cwd: string) {
  if (directory(cwd) !== cwd) invalid('项目路径已变更，请重新添加目录')
  return cwd
}

function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_AGENT_INPUT', message)
}

function string(value: unknown, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid('请检查输入内容和长度')
  return value.trim()
}

function checkImages(images: unknown): asserts images is string[] {
  if (!Array.isArray(images) || images.length > 6 || images.some(s =>
    typeof s !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/.test(s))) invalid('图片格式不正确或超过 6 张')
  const sizes = images.map(s => Buffer.byteLength(s.slice(s.indexOf(',') + 1), 'base64'))
  if (sizes.some(size => size > 8 * 1024 * 1024) || sizes.reduce((sum, size) => sum + size, 0) > 16 * 1024 * 1024) {
    invalid('单张图片最大 8 MB，总大小不超过 16 MB')
  }
}

function messageInput(data: Record<string, unknown>, files?: Attachment[]) {
  const images = data.images ?? []
  checkImages(images)
  const text = (images.length || files?.length) && (data.text === undefined || (typeof data.text === 'string' && !data.text.trim()))
    ? '' : string(data.text, 200000)
  return { text, images }
}

function checkHeader(req: FlowxRequest) {
  if (req.headers['x-flowx-agent'] !== '1') throw new HttpError(403, 'AGENT_HEADER', '请从智能体页面操作')
}

function insightOptions({ query }: FlowxRequest) {
  function integer(name: string, fallback: number, min: number, max: number) {
    const raw = query.get(name)
    if (raw === null) return fallback
    const n = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) invalid('请检查统计范围和分页参数')
    return n
  }
  const day = query.get('day') ?? undefined
  if (day !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day)) invalid('请检查统计日期')
  return {
    days: integer('days', 30, 1, 90), day, archived: integer('archived', 0, 0, 1) === 1,
    offset: integer('offset', 0, 0, Number.MAX_SAFE_INTEGER), limit: integer('limit', 40, 1, 100),
    project: query.has('project') ? string(query.get('project')) : undefined,
    workflow: query.has('workflow') ? string(query.get('workflow')) : undefined,
  }
}

function body(req: FlowxRequest) {
  checkHeader(req)
  return objectBody(req.body, '缺少请求参数', 'INVALID_AGENT_INPUT')
}

export function apply(ctx: Context, raw: unknown) {
  const { dataDir, defaultProjectDir } = raw as { dataDir: string; defaultProjectDir?: string }
  const browser = desktopBrowser(ctx, (raw as { desktopBrowserKey?: string }).desktopBrowserKey)
  const store = agentStore(dataDir, defaultProjectDir)
  const root = directory(dataDir)
  const attachments = attachmentStore(root)
  const workspace = (id: string) => join(root, 'agent-workspaces', id)
  const providers = new Map<string, { provider: AgentProvider; owner: string }>()
  const suggestionsEnabled = () => ctx.storage.get('promptSuggestions') !== false
  const settings = () => ({
    ...store.tasks.settings(), promptSuggestions: suggestionsEnabled(), scrollDate: ctx.storage.get('scrollDate') !== false,
  })
  const suggestions = promptSuggestions(store, suggestionsEnabled, chatAgent, entry => checkedDirectory(project(entry.project).cwd))
  // A snapshot and the initial SSE handshake can finish in either order.
  const streamId = randomUUID()
  let revision = 0
  const cursor = () => streamId + ':' + revision
  const broadcast = eventStream(ctx, '/api/agent/events', () => ({ cursor: cursor() }))
  function send(event: string, data?: unknown) {
    revision++
    broadcast(event, data)
  }
  const { active, enqueue, dispatchQueued, stopTurns, grants, runningChats } = turnQueue(
    store, send, () => ctx.blobs, () => ctx.emit('flowx/agent-activity-changed'), routeApproval)
  const channels = new Map<string, AgentChannel & { binding: ChannelBinding; dialog: ReturnType<typeof channelDialog> }>()
  function routeApproval(chat: string, turn: string, prompt?: ChannelPrompt) {
    const linked = channels.get(chat)
    if (!linked) return
    // A connector failure must not interrupt the local agent turn.
    if (prompt) {
      try { if (linked.sendBlocked?.()) prompt = undefined } catch { prompt = undefined }
    }
    linked.dialog.update(prompt, turn)
  }
  const verifying = new Map<string, symbol>()
  function source(id: string) {
    const service = ctx.get<ProjectService>('projects:' + id)
    if (!service) throw new HttpError(409, 'NO_APPS', '请启用应用插件')
    return service
  }
  function project(id: string) {
    const value = store.projects(id)[0]
    if (!value) throw new HttpError(404, 'UNKNOWN_PROJECT', '找不到项目')
    return value
  }
  function chat(id: string) {
    const value = store.chat(id)
    if (!value) throw new HttpError(404, 'UNKNOWN_CHAT', '找不到对话')
    return value
  }
  function provider(id: string) {
    const entry = providers.get(id)
    if (!entry) throw new HttpError(409, 'NO_AGENT', '请启用对应的智能体插件')
    return entry
  }
  // A replacement provider with the same ID cannot inherit another plugin's chat.
  function chatAgent(entry: Chat, required = false) {
    const current = required ? provider(entry.provider) : providers.get(entry.provider)
    if (current?.owner === entry.owner) return current.provider
  }
  function canResume(entry: Chat) {
    const agent = chatAgent(entry)
    if (!agent || entry.channel) return false
    if (agent.history === 'messages') return !!entry.completed
    return !!entry.session && agent.canResume?.(entry.session) !== false
  }
  function linkedSession(entry: Chat) {
    const agent = chatAgent(entry)
    if (entry.project && !entry.channel && !entry.worktreeTurn && entry.session && agent?.projectSessions && agent.sessions) {
      return { entry, session: entry.session, sessions: agent.sessions }
    }
  }
  function sessionState(entry: Chat) {
    const linked = linkedSession(entry)
    if (linked) return { canSync: true, canRelease: linked.sessions.held(linked.session) }
  }
  const syncing = new Map<string, Promise<unknown>>()
  const patching = new Set<string>()
  async function sessionOperation<T>(id: string, action: () => Promise<T>) {
    // Two windows may open, release or attempt to send to the same chat.
    // Always read the current native position after the previous operation.
    const previous = syncing.get(id)
    const pending = Promise.resolve(previous).catch(() => {}).then(action)
    syncing.set(id, pending)
    try { return await pending }
    finally { if (syncing.get(id) === pending) syncing.delete(id) }
  }
  function branchMode(entry: Chat) {
    const agent = chatAgent(entry)
    if (!entry.project || entry.channel || entry.worktreeTurn || agent?.history !== 'messages') return
    const { modes } = agent
    const selected = modes.find(mode => mode.id === entry.mode)
    // A confirmation or session grant belongs only to the original chat.
    return selected?.confirmation ? modes[0].id : selected?.id
  }
  function idle(id: string) {
    if (active.has(id)) throw new HttpError(409, 'BUSY', '此对话正在运行')
  }
  function leaveChat(id: string) {
    grants.delete(id)
    suggestions.forget(id)
    const entry = store.chat(id, true)
    const linked = entry && linkedSession(entry)
    // A sync already in progress can still acquire the writer after the chat
    // disappears from the sidebar. Queue its release behind that sync.
    if (linked) return sessionOperation(id, () => linked.sessions.release(linked.session)).catch(() => {})
  }
  function archive() {
    const ids = store.tasks.archive()
    for (const id of ids) void leaveChat(id)
    if (ids.length) send('refresh')
  }
  function sessions(query: SessionQuery) {
    if (query.project) project(query.project)
    const { owner, provider: agent } = provider(query.provider)
    return store.sessions(query, owner, agent.history === 'messages').map(item => ({ ...item, running: active.has(item.chat) }))
  }
  // An exported graph contains a reference, never the authority to grant another
  // node, project, provider or installation access. Check again at execution.
  function accessKey(definitionId: string, nodeId: string, owner: string, providerId: string, projectId: string, mode: string) {
    const instance = ctx.definitions?.instanceId(definitionId)
    if (instance) return 'workflow-access:' + JSON.stringify([instance, nodeId, owner, providerId, projectId, mode])
  }
  function authorized(location: { definitionId?: string; nodeId?: string } | undefined, owner: string,
    providerId: string, projectId: string, mode: string, grant: unknown) {
    const key = location?.definitionId && location.nodeId &&
      accessKey(location.definitionId, location.nodeId, owner, providerId, projectId, mode)
    return key && typeof grant === 'string' && grant && ctx.storage.get(key) === grant
  }
  const needsApproval = '请在此节点的权限模式中重新选择「完全访问」并手动确认'
  ctx.provide<AgentsService>('agents', {
    runningCount: () => runningChats.size,
    sessions,
    requiredApp: id => providers.get(id)?.provider.requiresApp,
    checkWorkflow(config, dynamic, location) {
      const field = (name: string) => typeof config[name] === 'string' ? config[name].trim() : ''
      const projectId = field('project')
      if (!dynamic.has('project')) {
        if (projectId) {
          const local = store.projects(projectId)[0]
          if (!local) return '本机找不到项目，请重新选择本地项目或取消绑定'
          try {
            if (directory(local.cwd) !== local.cwd) return '项目目录已变化，请重新添加本地项目'
          } catch {
            return '本机无法访问项目目录，请重新选择本地项目'
          }
          if (config.issue && !dynamic.has('issue')) {
            try {
              const issue = config.issue as IssueLink
              checkBinding(local, { ...issue, site: issue.site ?? '' })
            } catch {
              return '事项与本地项目绑定不匹配，请检查事项来源和项目设置'
            }
          }
        } else if (config.issue || config.worktree === true) {
          return '关联事项或使用独立 worktree 需要选择本地项目'
        }
      }
      const agent = dynamic.has('provider') ? undefined : providers.get(field('provider') || 'codex')
      if (!agent && !dynamic.has('provider')) return '本机找不到指定的智能体，请启用对应插件或重新选择'
      if (agent && !dynamic.has('mode')) {
        const mode = field('mode') || defaultChatMode(agent.provider)
        const permission = agent.provider.modes.find(m => m.id === mode)
        if (!permission || (permission.confirmation && permission.policy !== 'full-access')) return '该智能体不支持此工作流权限模式，请重新选择'
        if (permission.policy === 'full-access' && (dynamic.has('project') ||
            !authorized(location, agent.owner, agent.provider.id, projectId, mode, config.accessGrant))) return needsApproval
      }
      if (config.accessGrant && ['accessGrant', 'provider', 'mode', 'project'].some(key => dynamic.has(key))) return needsApproval
      if (dynamic.has('approvalChat') || (field('approvalChat') && !store.chat(field('approvalChat'))?.channel)) {
        return '请选择本机绑定的审批私聊，或清除该选项以便在 Flowx 中审批'
      }
      if (dynamic.has('strategy')) return
      if (config.strategy === 'reuse' && !field('taskKey')) return '按任务复用需要填写任务键'
      if (dynamic.has('chat')) return
      const id = field('chat')
      if (config.strategy !== 'resume') return id ? '指定会话时请选择「指定会话续聊」' : undefined
      if (!id) return '指定续聊需要选择会话'
      const entry = store.chat(id)
      if (!entry || !canResume(entry)) return '本机找不到可续聊的会话，请重新选择或新建会话'
      if ((!dynamic.has('project') && entry.project !== projectId) || (agent && entry.provider !== agent.provider.id)) {
        return '指定会话与项目或智能体不匹配，请重新选择'
      }
    },
    channelProjects: () => store.projects().map(({ id, name, cwd, self }) => ({ id, name, cwd, self })),
    boundChannels: current => Array.from(channels.values(), target => ({
      name: target.binding.name, current: target.binding.chat === current, signal: target.binding.signal,
      sendBlocked: target.sendBlocked, send: target.send,
    })),
    prepareChannel({ name, title, project: id, provider: agent }) {
      const { owner, provider: current } = provider(agent)
      // Connectors identify the chat. Only the provider and the owner choose permissions.
      const mode = defaultChatMode(current)
      if (!current.modes.some(m => m.id === mode && !m.confirmation)) invalid('此智能体不支持指定的会话权限')
      const check = () => {
        const value = project(id)
        if (directory(value.cwd) !== value.cwd || provider(agent).provider !== current) invalid('项目或智能体已变化，请重新连接')
      }
      check()
      return () => {
        check()
        const chat = randomUUID()
        store.createChannel({ id: chat, title, provider: agent, owner, project: id, mode, updated: Date.now() }, name)
        return chat
      }
    },
    attachChannel(id, signal, channel) {
      signal.throwIfAborted()
      const entry = chat(id)
      if (!entry.channel || channels.has(id)) invalid('无法关联此对话')
      project(entry.project)
      // Only the authenticated connector supplies identity. Without a stable
      // account ID a new binding must always start with an empty memory.
      const memoryScope = createHash('sha256').update(JSON.stringify([
        entry.owner, entry.provider, entry.channel, channel.space, entry.project,
        channel.spaceOwner ? ['account', channel.spaceOwner] : ['chat', id],
      ])).digest('hex')
      if (!store.bindChannelScope(id, memoryScope)) invalid('通讯会话与当前账号不匹配')
      function launch(message: ChannelMessage, responses?: TurnOptions['responses']) {
        const text = !message.text && message.loadImages ? '[图片]' : message.text
        return continueChat(chat(id), text, [], { message, responses })
      }
      const dialog = channelDialog(channel.send.bind(channel), signal,
        (message, turn, request) => store.recordReply(id, message, turn, request), launch)
      function respond(message: ChannelMessage, options?: { queued?: boolean; approvalOnly?: boolean }) {
        signal.throwIfAborted()
        if (!message.id || store.received(id, message.id)) return true
        return dialog.respond(message, options)
      }
      channels.set(id, {
        dialog,
        binding: { name: entry.channel, chat: id, project: entry.project, space: channel.space,
          spaceOwner: channel.spaceOwner, memoryScope, signal },
        sendBlocked: () => channel.sendBlocked?.(),
        send: (text, turn) => channel.send(text, AbortSignal.any([signal, turn])),
      })
      function refresh() {
        // Rebuild this connector's queue from live turns. No second copy of an approval survives cancellation.
        for (const job of active.values()) if (job.approvalChat === id) job.syncDialog()
        send('refresh')
      }
      refresh()
      signal.addEventListener('abort', () => {
        channels.delete(id)
        grants.delete(id)
        active.get(id)?.controller.abort()
        send('refresh')
      }, { once: true })
      return {
        chat: id, received: messageId => store.received(id, messageId),
        refresh,
        recordWorkflowMessage(input) {
          if (signal.aborted) return
          try {
            const message = store.workflowMessages.record(id, input, ctx.blobs)
            if (message) send('workflow-message', message)
          } catch {
            // A transcript failure must never retry a delivered external message.
            console.warn('[flowx] 未能同步工作流消息到通讯会话', input.runId)
          }
        },
        respond,
        async receive(message, options) {
          if (respond(message, options)) return
          // Ordinary messages stay FIFO. Never reinterpret a backlog as an answer.
          while (active.has(id)) {
            signal.throwIfAborted()
            await active.get(id)!.done
          }
          signal.throwIfAborted()
          if (!message.id || store.received(id, message.id)) return
          message.onAccept?.()
          await launch(message).done
        },
      }
    },
    async call(input, origin, signal) {
      signal.throwIfAborted()
      let id = input.chat
      if (input.strategy === 'resume') {
        if (!id) invalid('指定续聊需要 Flowx 会话 ID')
      } else {
        if (id) invalid('指定会话时请选择 resume')
        if (input.strategy === 'reuse') {
          if (!input.taskKey) invalid('按任务复用需要任务键')
          id = sessions({ project: input.project, provider: input.provider, taskKey: input.taskKey })[0]?.chat
        }
      }
      // Lookup and reservation are synchronous on this single host.
      const job = start({ ...input, chat: id }, {
        signal, approvalChat: input.approvalChat,
        origin: {
          nodeId: origin.nodeId, runId: origin.runId, callIndex: origin.callIndex, attempt: origin.attempt,
          definitionId: origin.definitionId, workflowTitle: origin.workflowTitle,
          taskKey: input.taskKey, issue: input.issue, worktree: input.worktree,
        },
      })
      await job.done
      signal.throwIfAborted()
      const { turn } = job
      if (turn.status !== 'completed') throw new Error(turn.error || '智能体轮次已中断')
      const text = turn.items.findLast(item => item.type === 'message')?.text ?? ''
      return { ...turnRef(job), text, reused: !!id }
    },
    register(value: AgentProvider) {
      const caller = ctx.kernel.applyingFiber('ctx.agents.register')
      if (!/^[a-z][a-z0-9_-]*$/.test(value.id) ||
          providers.has(value.id) || !value.modes.length || value.modes[0].confirmation ||
          new Set(value.modes.map(m => m.id)).size !== value.modes.length ||
          value.modes.some(m => !m.id?.trim() || !agentPolicies.includes(m.policy) ||
            (m.policy === 'full-access' && !m.confirmation?.trim())) ||
          !value.modes.some(m => m.id === defaultChatMode(value) && !m.confirmation)) {
        throw new Error('Invalid agent registration: ' + value.id)
      }
      return caller.ctx.effect(() => {
        providers.set(value.id, { provider: value, owner: caller.name })
        send('refresh')
        return () => {
          providers.delete(value.id)
          suggestions.clear(value)
          stopTurns(value.id)
          send('refresh')
        }
      })
    },
  })
  if (ctx.nodes) registerNodes(ctx)
  ctx.effect(() => {
    archive()
    attachments.recover()
    const sweep = setInterval(() => {
      archive()
      attachments.sweep()
    }, 60_000)
    return () => {
      clearInterval(sweep)
      suggestions.clear()
      stopTurns()
    }
  })

  function post(path: string, handler: (data: Record<string, unknown>, id: string, signal: AbortSignal, req: FlowxRequest) => unknown) {
    ctx.server.route('POST', '/api/agent' + path, req => handler(body(req), req.params.id, req.signal, req))
  }
  ctx.server.route('POST', '/api/agent/attachments', req => {
    checkHeader(req)
    return attachments.upload(req)
  }, { streamBody: true })
  post('/workflow-access', data => {
    const definitionId = string(data.definitionId)
    const nodeId = string(data.nodeId)
    const { owner, provider: agent } = provider(string(data.provider))
    const mode = agent.modes.find(m => m.id === data.mode)
    if (data.confirmed !== true || mode?.policy !== 'full-access') invalid(needsApproval)
    const projectId = data.project ? project(string(data.project)).id : ''
    const key = accessKey(definitionId, nodeId, owner, agent.id, projectId, mode.id)
    if (!key) invalid('请先保存工作流，再确认完全访问')
    const accessGrant = ctx.storage.get(key) ?? randomUUID()
    ctx.storage.set(key, accessGrant)
    return { accessGrant }
  })
  ctx.server.route('GET', '/api/agent/settings', settings)
  post('/settings', data => {
    const { archiveDays, concurrency, promptSuggestions, scrollDate } = data
    if (typeof archiveDays !== 'number' || !Number.isInteger(archiveDays) || archiveDays < 0 || archiveDays > 3650 ||
        typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      invalid('归档天数须为 0 至 3650 的整数，并发数须为 1 至 8 的整数')
    }
    if (typeof promptSuggestions !== 'boolean') invalid('请选择是否开启提示词建议')
    if (typeof scrollDate !== 'boolean') invalid('请选择是否在滚动时显示日期')
    ctx.storage.set('promptSuggestions', promptSuggestions)
    ctx.storage.set('scrollDate', scrollDate)
    if (!promptSuggestions) suggestions.clear()
    store.tasks.configure(archiveDays, concurrency)
    archive()
    dispatchQueued(concurrency)
    send('refresh')
    return settings()
  })
  function summary(task: Task) {
    const job = active.get(task.chat)
    const waiting = job?.turn.id === task.turn ? waitingFor(job) : null
    const canUndo = !!task.workspace?.merged && !task.undoOf && task.status === 'completed' &&
      (!task.undoStatus || task.undoStatus === 'failed' || task.undoStatus === 'interrupted')
    return { ...task, waiting, canUndo }
  }
  function worktreeOrigin({ runId, callIndex, attempt, definitionId, workflowTitle, issue }: Task) {
    return { runId, callIndex, attempt, definitionId, workflowTitle, issue, worktree: true }
  }
  function taskById(id: string) {
    const task = store.tasks.get(id)
    if (!task) throw new HttpError(404, 'UNKNOWN_TASK', '找不到智能体任务')
    return task
  }
  post('/tasks/issue', data => {
    if (data.app !== 'jira' && data.app !== 'tapd') invalid('请选择事项来源')
    const issue: IssueLink = { app: data.app, site: data.site ? string(data.site, 8192) : '',
      project: string(data.project), id: string(data.id), kind: data.kind ? string(data.kind) : '' }
    return store.tasks.forIssue(issue).map(summary)
  })
  function openTask(task: Task) {
    if (store.restore(task.chat)) send('refresh')
    return { project: task.project, chat: task.chat, turn: task.turn }
  }
  post('/tasks/:id/open', (_, id) => openTask(taskById(id)))
  post('/tasks/step', data => {
    const { runId, callIndex, attempt } = data
    if (typeof callIndex !== 'number' || typeof attempt !== 'number' ||
        !Number.isSafeInteger(callIndex) || !Number.isSafeInteger(attempt)) invalid('无效的步骤或尝试次数')
    const task = store.tasks.step(string(runId, 1024), callIndex, attempt)
    if (!task) throw new HttpError(404, 'UNKNOWN_TASK', '本次调用没有可打开的智能体会话')
    return openTask(task)
  })
  post('/tasks/:id/undo', (_, id) => {
    const task = taskById(id)
    const ws = task.workspace
    if (!summary(task).canUndo || !ws?.before || !ws.merged) {
      throw new HttpError(409, 'CANNOT_UNDO', '仅可撤回尚未撤回的已合并修复')
    }
    const original = store.chat(task.chat, true)!
    if (!chatAgent(original, true)) invalid('智能体插件已变化')
    const text = [
      '撤回修复 ' + (task.issue?.id || task.title),
      '只撤销这次修复的代码语义，保留之后的提交和其他功能。请检查原始差异和当前实现，运行相关测试并报告结果。',
      '原始差异请查看 git diff ' + ws.before + ' ' + ws.merged + '。',
    ].join('\n')
    const job = start({ project: task.project, provider: original.provider, model: original.model,
      effort: original.effort, text }, { origin: { ...worktreeOrigin(task), undoOf: task.turn } })
    return { ...turnRef(job), project: task.project }
  })
  ctx.server.route('GET', '/api/agent/mascot.webp', () =>
    new HttpResult(readFileSync(new URL('./mascot.webp', import.meta.url)), {
      headers: { 'content-type': 'image/webp', 'cache-control': 'no-cache' },
    }))
  ctx.server.route('GET', '/api/agent/running', () => ({
    chats: store.runningChats(runningChats).map(row => ({ ...row, workflow: !!active.get(row.id)?.origin })),
  }))
  ctx.server.route('GET', '/api/agent', () => {
    const questions = store.questionChats()
    function activity(id: string) {
      const job = active.get(id)
      const waiting = waitingFor(job) ?? (questions.has(id) ? 'asyncInput' : null)
      return { running: !!job, runningMode: job?.entry.mode, queued: job?.turn.status === 'queued', waiting }
    }
    return {
      cursor: cursor(),
      tasks: store.tasks.queue().map(summary),
      settings: settings(),
      providers: Array.from(providers.values(), ({ provider }) => ({
        id: provider.id, name: provider.name, modes: provider.modes, defaultChatMode: defaultChatMode(provider),
        projectSessions: provider.projectSessions, canEditMessages: provider.history === 'messages',
        canSuggestPrompt: !!provider.suggestPrompt,
      })),
      sources: projectSources(ctx),
      projects: store.projects(),
      chats: store.chats(false, canResume, sessionState).map(row => ({ ...row, ...activity(row.id) })),
      channels: store.channels().map(row => {
        const channel = channels.get(row.id)
        return { ...row, ...activity(row.id), connected: !!channel, space: channel?.binding.space,
          sendBlocked: channel?.sendBlocked?.(), resumable: false }
      }),
    }
  })
  ctx.server.route('GET', '/api/agent/models/:provider', async req => {
    const entry = provider(req.params.provider)
    const id = req.query.get('channel')
    const projectId = req.query.get('project')
    const binding = id && channels.get(id)?.binding
    if (id !== null && (!binding || chatAgent(chat(id)) !== entry.provider)) invalid('请选择已连接的通讯会话')
    if (id !== null && projectId !== null) invalid('不能同时选择项目和通讯会话')
    const cwd = projectId === null ? undefined : project(string(projectId)).cwd
    if (cwd) checkedDirectory(cwd)
    try {
      return await entry.provider.models(binding || undefined, cwd)
    } catch (e) {
      throw new HttpError(503, 'AGENT_UNAVAILABLE', e instanceof Error ? e.message : '连接失败')
    }
  })
  ctx.server.route('GET', '/api/agent/sources/:app', req => source(req.params.app).projects())
  post('/projects', data => {
    const id = store.add(string(data.cwd, 4096))
    send('refresh')
    return { id }
  })
  post('/projects/:id/hide', async (_, id) => {
    const value = project(id)
    for (const { binding } of channels.values()) if (binding.project === value.id) invalid('请先在「应用」断开项目中的通讯应用')
    for (const { entry } of active.values()) if (entry.project === value.id) idle(entry.id)
    for (const key of verifying.keys()) if (key.startsWith(value.id + ':')) verifying.delete(key)
    const sessions = store.hide(value.id)
    for (const [chat, grant] of grants) if (grant.project === value.id) grants.delete(chat)
    await Promise.all(sessions.map(leaveChat))
    send('refresh')
    return { ok: true }
  })
  post('/projects/:id/binding', async (data, id) => {
    const app = string(data.app)
    if (!/^[a-z][a-z0-9_-]*$/.test(app)) invalid('无效应用')
    project(id)
    const name = id + ':' + app
    const attempt = Symbol()
    verifying.set(name, attempt)
    try {
      const binding = data.key === null ? null : await source(app).project(
        data.site ? string(data.site, 8192) : '', string(data.key))
      if (verifying.get(name) !== attempt) throw new HttpError(409, 'SUPERSEDED', '项目绑定已变更')
      const value = project(id)
      if (binding) value.bindings[app] = binding
      else delete value.bindings[app]
      store.bind(value)
      send('refresh')
      return value
    } finally {
      if (verifying.get(name) === attempt) verifying.delete(name)
    }
  })
  post('/projects/:id/issue', (data, id) => {
    const app = string(data.app)
    const bindings = project(id).bindings
    if (!Object.hasOwn(bindings, app)) invalid('请先绑定项目')
    return source(app).issue(bindings[app], string(data.id))
  })
  ctx.server.route('GET', '/api/agent/chats/:id/summary', req => {
    const entry = chat(req.params.id)
    return store.chatSummary(entry.id, chatAgent(entry)?.messageText)
  })
  ctx.server.route('GET', '/api/agent/insights', req => store.insights(insightOptions(req)))
  ctx.server.route('GET', '/api/agent/chats/:id/history-preview', req => {
    const entry = chat(req.params.id)
    const agent = chatAgent(entry)
    if (!agent) return { mode: 'unavailable' }
    // Native project sessions bypass message injection on an ordinary follow-up.
    if (entry.channel || agent.history !== 'messages' || (entry.project && agent.projectSessions && entry.session)) {
      return { mode: 'provider' }
    }
    return store.preview(entry.id, agent.messageText)
  })
  function toolDetails(chatId: string, turn: string, item: string) {
    const saved = store.toolDetails(chatId, turn, item)
    // A live chat snapshot may already include a call awaiting its next flush.
    const job = active.get(chatId)
    const update = job?.turn.id === turn ? job.pendingDetails.get(item) : undefined
    if (saved || update) return { ...saved, ...update }
  }
  post('/chats/:id/activity-order', async (data, id, signal) => {
    const entry = chat(id)
    const agent = chatAgent(entry)
    const turn = string(data.turn)
    if (!entry.project || entry.channel || !agent?.activityOrder) return []
    const session = store.activitySession(id, turn)
    if (!session) return []
    const order = await agent.activityOrder(checkedDirectory(project(entry.project).cwd), session, signal).catch(() => [])
    if (signal.aborted || store.activitySession(id, turn) !== session) return []
    const ids = store.activityIds(id, turn)
    return order.filter(item => ids.has(item.id))
  })
  post('/chats/:id/file-preview', (data, id) => {
    const { index } = data
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) invalid('请检查文件序号')
    const preview = store.filePreview(chat(id).id, string(data.turn), index)
    if (!preview) throw new HttpError(404, 'UNKNOWN_FILE_CHANGE', '找不到这次文件变更')
    return preview
  })
  post('/chats/:id/file-patch', (data, id) => sessionOperation(id, async () => {
    const { action } = data
    if (action !== 'undo' && action !== 'reapply') invalid('请选择撤销或重新应用')
    const entry = chat(id)
    const turn = string(data.turn)
    idle(id)
    const diff = store.patch(id, turn, action)
    const cwd = checkedDirectory(entry.project ? project(entry.project).cwd : workspace(id))
    if (patching.has(cwd) || entry.project && Array.from(active.values()).some(job => job.entry.project === entry.project)) {
      throw new HttpError(409, 'BUSY', '项目正在使用中，请稍后重试')
    }
    patching.add(cwd)
    try {
      await applyFilePatch(cwd, diff, action === 'undo')
      const filePatch = { chat: id, turn, patchAction: store.patched(turn, action) }
      send('refresh', { filePatch })
      return filePatch
    } finally { patching.delete(cwd) }
  }))
  post('/chats/:id/tool-details', (data, id) => {
    const details = toolDetails(chat(id).id, string(data.turn), string(data.item, 1024))
    if (!details) throw new HttpError(404, 'UNKNOWN_TOOL_CALL', '找不到这次工具调用的详情')
    const { images, ...text } = details
    return { ...text, imageCount: images?.files.length, omittedImages: images?.omitted || undefined }
  })
  function imageResponse(bytes: Uint8Array, type: string) {
    return new HttpResult(bytes, { headers: {
      'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    } })
  }
  post('/chats/:id/viewed-image', async (data, id, signal) => {
    if (data.index !== 0 || 'path' in data) invalid('请指定查看图片的操作')
    const chatId = chat(id).id
    const turn = string(data.turn)
    const item = string(data.item, 1024)
    const live = active.get(chatId)?.turn
    const activity = live?.id === turn ? live.items.find(i => i.id === item) : store.activity(chatId, turn, item)
    const image = await viewedImage(activity, signal)
    if (!image) throw new HttpError(404, 'UNKNOWN_VIEWED_IMAGE', '图片不存在或无法预览')
    return imageResponse(image.bytes, image.type)
  })
  post('/chats/:id/tool-image', async (data, id, signal) => {
    const { index } = data
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || 'path' in data) invalid('请检查图片序号')
    const entry = chat(id)
    const turn = string(data.turn)
    const item = string(data.item, 1024)
    const image = toolDetails(entry.id, turn, item)?.images?.files[index]
    const blobs = ctx.blobs
    if (image && blobs?.has(image.id)) return imageResponse(blobs.get(image.id), image.type)
    // A generation can arrive as a provider reference instead of inline bytes.
    // Only the native handle saved for this exact project turn may resolve it.
    const agent = chatAgent(entry)
    if (index === 0 && !entry.channel && agent?.generatedImage) {
      const session = store.generationSession(entry.id, turn, item)
      if (session) {
        const source = await agent.generatedImage(checkedDirectory(project(entry.project).cwd), session, item, signal).catch(() => undefined)
        const result = source && decodeImage(source)
        if (result && !signal.aborted && store.generationSession(entry.id, turn, item) === session) {
          return imageResponse(result.bytes, result.type)
        }
      }
    }
    throw new HttpError(404, 'UNKNOWN_TOOL_IMAGE', '找不到这张工具图片')
  })
  post('/chats/:id/workflow-image', (data, id) => {
    const { message, index } = data
    if (typeof message !== 'number' || !Number.isSafeInteger(message) ||
        typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) invalid('请检查图片序号')
    const image = store.workflowMessages.image(chat(id).id, message, index)
    const bytes = image && ctx.blobs?.has(image) ? ctx.blobs.get(image) : undefined
    const type = bytes && rasterType(bytes)
    if (!bytes || !type) throw new HttpError(404, 'UNKNOWN_WORKFLOW_IMAGE', '找不到这张工作流图片')
    return imageResponse(bytes, type)
  })
  ctx.server.route('GET', '/api/agent/chats/:id', req => {
    const entry = chat(req.params.id)
    const { id, channel } = entry
    const job = active.get(id)
    const records = store.tasks.forChat(id)
    const tasks = new Map(records.map(task => [task.turn, summary(task)]))
    const turns = store.history(id, chatAgent(entry)?.messageText)
      .map(t => ({ ...t, ...(job && t.id === job.turn.id ? job.turn : {}), task: tasks.get(t.id) }))
    if (job?.replacing) {
      const index = turns.findIndex(turn => turn.id === job.replacing)
      if (index >= 0) turns.splice(index, turns.length - index - 1)
    }
    return { cursor: cursor(), turns, requests: requests(job), canBranch: !!branchMode(entry),
      workspace: entry.project ? undefined : workspace(id),
      workflowMessages: channel ? store.workflowMessages.list(id) : undefined }
  })
  post('/chats/:id/prompt-suggestion', async (data, id) => {
    const turn = string(data.turn)
    return { turn, suggestion: await suggestions.get(id, turn, 'catch_up') ?? null }
  })
  function projectSession(id: string) {
    return linkedSession(chat(id)) ?? invalid('此会话没有可同步的项目线程')
  }
  post('/chats/:id/sync', (data, id, signal) => sessionOperation(id, async () => {
    idle(id)
    const { entry, session, sessions } = projectSession(id)
    const view = data.view === undefined ? undefined : string(data.view)
    const cwd = checkedDirectory(project(entry.project).cwd)
    signal.throwIfAborted()
    const held = sessions.held(session)
    const incomplete = store.incompleteImport(id, session)
    const result = await sessions.sync(cwd, session, signal, !!incomplete).catch(error => {
      throw new HttpError(409, 'SYNC_FAILED', error instanceof Error ? error.message : '同步会话失败')
    })
    const current = projectSession(id)
    idle(id)
    if (current.session !== session || current.sessions !== sessions || checkedDirectory(project(entry.project).cwd) !== cwd) {
      throw new HttpError(409, 'EXPIRED', '会话已变化，请重试')
    }
    if (result.turns.length) {
      store.appendProjectTurns(id, session, result.turns, incomplete)
      suggestions.forget(id)
      grants.delete(id)
      send('refresh', { started: id })
    } else if (held !== sessions.held(session)) send('refresh')
    if (view && !result.occupied) sessions.view(result.turns.at(-1)?.session ?? session, view, true)
    return { occupied: result.occupied, added: result.turns.length, inProgress: result.inProgress || undefined }
  }))
  post('/chats/:id/view', (data, id) => {
    const { session, sessions } = projectSession(id)
    sessions.view(session, string(data.view), data.visible === true)
    return { ok: true }
  })
  post('/chats/:id/release', (_, id) => sessionOperation(id, async () => {
    idle(id)
    const { session, sessions } = projectSession(id)
    suggestions.forget(id)
    grants.delete(id)
    await sessions.release(session).catch(() => { throw new HttpError(409, 'RELEASE_FAILED', '释放会话失败，请重试') })
    send('refresh', { released: id })
    return { ok: true }
  }))
  ctx.server.route('GET', '/api/agent/archive', () => store.chats(true))
  post('/chats/:id/read', (data, id) => {
    if (store.markRead(chat(id).id, string(data.turn))) send('refresh')
    return { ok: true }
  })
  post('/chats/:id/pin', (data, id) => {
    if (typeof data.pinned !== 'boolean') invalid('请指定是否置顶')
    store.pin(chat(id).id, data.pinned)
    send('refresh')
    return { ok: true }
  })
  post('/chats/:id/restore', (_, id) => {
    if (!store.restore(id)) throw new HttpError(404, 'UNKNOWN_CHAT', '未找到已归档的对话')
    send('refresh')
    return { ok: true }
  })
  post('/chats/:id/edit', async (data, id) => {
    if (data.archive === true) await syncing.get(id)?.catch(() => {})
    const entry = chat(id)
    idle(entry.id)
    if (entry.channel) invalid('通讯会话由对应应用管理，不能改名或归档')
    store.edit(entry.id, data.archive === true ? null : string(data.title, 100), data.archive === true)
    if (data.archive === true) await leaveChat(entry.id)
    send('refresh')
    return { ok: true }
  })
  post('/chats/:id/mode', (data, id) => {
    const entry = chat(id)
    if (!entry.channel || !channels.has(id)) invalid('请选择已连接的通讯会话')
    const mode = chatAgent(entry, true)?.modes.find(m => m.id === data.mode)
    if (!mode) invalid('无效的权限模式')
    if (entry.mode !== data.previous) throw new HttpError(409, 'MODE_CHANGED', '权限已变化，请核对后重试')
    if (mode.confirmation && data.confirmed !== true) invalid('请在智能体页面确认权限范围')
    if (entry.mode !== mode.id) {
      store.channelMode(id, mode.id)
      grants.delete(id)
      const job = active.get(id)
      if (job) job.revokeChannelPermissions()
      else send('refresh')
    }
    return { ok: true }
  })
  post('/chats/:id/interrupt', (data, id) => {
    const job = active.get(id)
    if (job && job.turn.id === data.turn) job.controller.abort()
    return { ok: true }
  })
  post('/chats/:id/steer', async (data, id) => {
    const job = active.get(id)
    if (!job?.steer || job.turn.id !== data.turn || (data.request !== undefined && data.request !== job.question?.id)) {
      throw new HttpError(409, 'EXPIRED', '当前提问或轮次已结束，请检查最新消息')
    }
    const steer = job.steer
    if (data.answers !== undefined) {
      if (!data.request || data.text !== undefined || data.images || data.files) invalid('请单独提交提问面板的回答')
      await steer(answerMessage(job.question?.questions, data.answers))
      return { ok: true }
    }
    await attachments.submit(data.files, files => {
      const { text, images } = messageInput(data, files)
      if (images.length && !job.turn.steerImages) invalid('当前轮次不支持补充图片')
      return steer({ text, images, files })
    })
    return { ok: true }
  })
  post('/chats/:id/reply', (data, id) => {
    const question = active.get(id)?.pending.get(string(data.request))
    if (!question) throw new HttpError(409, 'EXPIRED', '请求已失效')
    const scope = data.scope
    if (scope !== undefined && (scope !== 'once' && scope !== 'session' ||
        data.accept !== true || question.request.questions)) invalid('无效的审批范围')
    if (data.accept === true && (scope === 'session' ? !question.request.sessionHint : question.request.once === false)) {
      invalid('此请求不支持该审批范围')
    }
    const answers: Record<string, string> = Object.create(null)
    if (data.accept === true) {
      for (const q of question.request.questions ?? []) {
        answers[q.id] = string((data.answers as Record<string, unknown>)?.[q.id], 8192)
      }
    }
    question.reply({ accept: data.accept === true, answers, scope })
    return { ok: true }
  })

  function run(entry: Chat, agent: AgentProvider, options: TurnOptions, input: Prompt) {
    const { origin, message, direct } = options
    const channel = channels.get(entry.id)
    const ordinaryProject = !origin && !channel && input.cwd !== store.selfCwd
    const blocked = channel?.sendBlocked?.()
    if (direct && blocked) throw new HttpError(409, 'CHANNEL_NOT_READY', blocked)
    const deliver = blocked ? undefined : channel?.send
    const context = browserContext(options.browserContext, input.text)
    const stored = { text: input.text, browserTitles: context.titles, responses: options.responses,
      images: input.images, files: options.files, to: direct ? entry.channel : undefined, localOnly: blocked ? true : undefined }
    if (direct) channel?.dialog.update()
    const dialog = deliver && !direct ? channel?.dialog : undefined
    const progress = deliver && !direct ? channelProgress(deliver) : undefined
    const autoMode = agent.modes.find(m => m.policy === 'auto' && !m.confirmation)?.id
    const job = enqueue(entry, stored, { ...options, dialog, progress, policy: input.policy, autoMode,
      recordPosition: input.projectChat && agent.projectEdits,
      clearSession: !!origin && agent.projectSessions,
      approvalChat: origin && input.policy !== 'full-access' ? options.approvalChat : undefined }, execute)
    suggestions.forget(entry.id)
    if (input.projectChat && agent.suggestPrompt) void job.done.then(() => {
      if (job.turn.status === 'completed') return suggestions.get(entry.id, job.turn.id, 'live')
    })
    return job

    async function invoke(prompt: Prompt, sink: TurnSink) {
      const { signal } = sink
      signal.throwIfAborted()
      const discovery = ctx.discovery
      if (!agent.supportsMcp && !agent.supportsTools) return agent.run(prompt, sink)
      const lifetime = new AbortController()
      const scope = AbortSignal.any([signal, lifetime.signal])
      const available = !origin && !channel && options.browserClient
        ? browser?.(options.browserClient, entry.id, input.policy, sink, scope, context.mentions, context.explicit) : undefined
      const check = available && frontendCheck(input.text, sink, available)
      const tool = check?.tool ?? available
      const runtime = ordinaryProject ? undefined : discovery?.session({
        scope: origin ? 'summary' : 'manage',
        marketplaceUI: deliver || input.policy === 'full-access' ? 'approval' : 'card',
        signal: scope,
        approval: input.policy === 'full-access' ? 'full-access'
          : agent.supportsMcp && input.policy === 'auto' ? 'provider' : 'user',
        currentChannel: channel?.binding.chat,
        present(card) {
          sink.item({ id: 'discovery/' + card.kind + '/' + card.id, type: 'card', text: card.title, card })
        },
        async approve(title, detail, request, channelDetail) {
          return (await sink.ask({ kind: 'permissions', title, detail, channelDetail }, request)).accept
        },
      })
      try {
        const session = { signal: scope, tools: [...(runtime?.tools ?? []), ...(tool ? [tool] : [])],
          instructions: [runtime?.instructions, tool && browserInstructions].filter(Boolean).join('\n') }
        if (!session.tools.length) return await agent.run(prompt, sink)
        const request = tool && context.prefix ? { ...prompt, text: context.prefix + '\n' + prompt.text } : prompt
        const receiver = check?.sink ?? sink
        if (agent.supportsMcp) await withRuntimeMcp(session, mcp => agent.run({ ...request, mcp }, receiver))
        else await agent.run({ ...request, tools: session }, receiver)
        await check?.verify()
      } finally { lifetime.abort() }
    }
    async function execute(turn: Turn, sink: TurnSink) {
      const { signal } = sink
      signal.throwIfAborted()
      async function deliverText(text: string) {
        try { await deliver?.(text, signal) }
        catch (error) {
          const hint = error instanceof HttpError ? error.message : '无法确认' + entry.channel + '是否收到消息，请先核对收件情况再重试。'
          // Keep completed model context if sending its reply was uncertain.
          if (direct) throw new Error(hint)
          turn.error = hint
        }
      }
      if (direct) return deliverText(input.text)
      if (!entry.title && !origin && !entry.channel && input.text) {
        const text = toUSVString(safeText(input.text).slice(0, 2000))
        sink.chatTitle = {
          text,
          suggest(value) {
            if (signal.aborted || providers.get(entry.provider)?.provider !== agent || typeof value !== 'string') return false
            const title = value.replace(/\s+/g, ' ').trim()
            const prefix = title.replace(/[…。.!！?？]+$/, '')
            // A native name may have clipped the original credential before redaction.
            if (!prefix || title.length > 48 || title.includes(hidden) || safeText(title) !== title ||
                /\b(?:sk-|gh[pousr]_|github_pat_)[\w-]+/.test(title) ||
                input.text.replace(/\s+/g, ' ').startsWith(prefix) || text.replace(/\s+/g, ' ').startsWith(prefix)) return false
            if (!store.suggestTitle(entry.id, turn.id, title)) return false
            if (runningChats.has(entry.id)) ctx.emit('flowx/client-invalidate', 'running-chats')
            send('refresh')
            return true
          },
        }
      }
      let text = filePrompt(input.text, options.files)
      if (message?.loadImages) {
        try {
          const images = await message.loadImages(signal)
          signal.throwIfAborted()
          checkImages(images)
          if (!images.length) throw new Error('Missing image')
          store.attachImages(turn.id, images)
          input.images = images
          if (!message.text) text = '请结合当前对话，简要说明图片内容。'
          send('refresh', { started: entry.id })
        } catch (error) {
          progress?.stop()
          signal.throwIfAborted()
          const hint = error instanceof HttpError ? error.message : '无法读取图片，请重新发送。'
          if (deliver) await deliver(hint, signal).catch(() => {})
          throw new Error(hint)
        }
      }
      // Resolve mutable context after waiting for a slot and any channel downloads.
      checkedDirectory(input.cwd)
      const current = entry.project ? project(entry.project) : undefined
      if (current && origin?.issue) checkBinding(current, origin.issue)
      const bindings = Object.entries(current?.bindings ?? {}).map(([app, p]) => ({ app, key: p.key }))
      if (agent.history === 'messages' && !input.session) {
        input.history = store.messages(entry.id, agent.messageText, input.projectChat && agent.projectEdits ? options.edit?.turn : undefined)
      }
      if (bindings.length) text = '项目绑定 ' + JSON.stringify(bindings) + '\n\n' + text
      const prompt = { ...input, text, channel: channel?.binding }
      if (!origin?.worktree) {
        // Stop progress before starting delivery of either a final reply or an error.
        try { await invoke(prompt, sink).finally(progress?.stop) }
        catch (error) {
          if (message && deliver && !signal.aborted) {
            const hint = input.images.length ? '智能体未能处理图片，请在 Flowx 检查所选模型是否支持图片。'
              : '智能体未能完成回复，请在 Flowx 检查连接和会话。'
            await deliver(hint, signal).catch(() => {})
          }
          throw error
        }
        if (!deliver) return
        signal.throwIfAborted()
        const items = turn.items
        const answer = items.findLast(i => i.type === 'message' && i.phase === 'final_answer')
          ?? items.findLast(i => i.type === 'message' && !i.phase)
        if (answer?.questions?.length) return // Sent as an interactive question by the channel.
        return deliverText(answer?.text?.trim() || '智能体本轮没有文字回复。')
      }

      const original = origin.undoOf ? taskById(origin.undoOf).workspace : undefined
      const ws = await prepare(input.cwd, original)
      function record() {
        if (turn.status !== 'running') return
        store.tasks.record(turn.id, ws)
        send('refresh')
      }
      record()
      const instruction = '请仅在当前独立 worktree 内编辑和测试。不要提交、切换分支、合并、推送或修改其他工作区。由 Flowx 审核并合并。'
      await invoke({ ...prompt, cwd: ws.path, text: instruction + '\n\n' + prompt.text }, sink)
      await review(input.cwd, ws, sink, record, !!original)
    }
  }

  function start(data: Record<string, unknown>, options: TurnOptions,
    existing = data.chat ? chat(string(data.chat)) : undefined) {
    let { origin } = options
    const { direct, message } = options
    if ((direct || message) && !existing?.channel) invalid('请选择已连接的通讯应用会话')
    if (existing) {
      idle(existing.id)
      if (syncing.has(existing.id)) throw new HttpError(409, 'SYNCING', '正在同步会话，请稍后重试')
    }
    if (existing?.channel && !channels.has(existing.id)) invalid('此会话已断开，请在「应用」重新连接')
    const value = data.project === undefined || data.project === '' ? undefined : project(string(data.project))
    const projectId = value?.id ?? ''
    if (!value && (origin?.issue || origin?.worktree)) invalid('关联事项或使用独立 worktree 需要选择本地项目')
    const { provider: agent, owner } = provider(string(data.provider))
    if (existing && (existing.project !== projectId || existing.provider !== agent.id || existing.owner !== owner)) {
      invalid('不能跨项目或插件续聊')
    }
    if (origin && existing && !canResume(existing)) {
      invalid('此会话没有可复用的独立智能体上下文，请新建会话')
    }
    if (existing?.worktreeTurn) {
      // A manual follow-up must never silently switch writes to the original checkout.
      if (!origin) origin = { ...worktreeOrigin(taskById(existing.worktreeTurn)), followup: true }
      else if (!origin.worktree) invalid('独立 worktree 会话续聊时需继续启用 worktree')
    }
    if (value && origin?.issue) checkBinding(value, origin.issue)
    if (origin?.worktree && existing && agent.history !== 'messages') invalid('此提供者不支持在新 worktree 中恢复消息')
    const { text, images } = messageInput(data, options.files)
    if (direct && (images.length || options.files?.length)) invalid('直发仅支持文本')
    // Workflow calls never inherit interactive access, even when resuming a chat.
    const defaultMode = (origin ? undefined : existing?.mode) ?? defaultChatMode(agent)
    const mode = data.mode === undefined ? defaultMode : string(data.mode)
    if (existing?.channel && mode !== existing.mode) invalid('请先在通讯会话的权限菜单中切换模式')
    const permission = agent.modes.find(m => m.id === mode)
    if (!permission) invalid('无效的权限模式，请在 Flowx 的智能体会话中重新选择权限')
    if (origin && permission.confirmation) {
      if (permission.policy !== 'full-access' || !authorized(origin, owner, agent.id, projectId, mode, data.accessGrant)) {
        invalid(needsApproval)
      }
    } else if (permission.confirmation && mode !== existing?.mode && data.confirmed !== true) {
      invalid('此权限模式需要在智能体页面手动确认')
    }
    const projectChat = !!(agent.projectSessions && value && !origin && !existing?.channel)
    const resume = (!options.edit || options.edit.session) && (projectChat || agent.history !== 'messages')
    const keepModel = direct || (projectChat && data.model === undefined)
    const keepEffort = direct || (projectChat && data.effort === undefined && data.model === undefined)
    const keepSpeed = direct || options.origin || data.serviceTier === undefined
    const entry: Chat = {
      id: existing?.id ?? randomUUID(), project: projectId, provider: agent.id, owner, channel: existing?.channel,
      title: existing?.title ?? '', updated: Date.now(), mode,
      model: keepModel ? existing?.model : data.model ? string(data.model) : undefined,
      effort: keepEffort ? existing?.effort : data.effort ? string(data.effort) : undefined,
      serviceTier: keepSpeed ? existing?.serviceTier : data.serviceTier === null ? null : string(data.serviceTier),
    }
    const cwd = value?.cwd ?? workspace(entry.id)
    if (patching.has(cwd)) throw new HttpError(409, 'BUSY', '正在更新项目文件，请稍后重试')
    if (!value) mkdirSync(cwd, { recursive: true })
    checkedDirectory(cwd)
    if (options.edit || existing?.mode !== mode) grants.delete(entry.id)
    // A workflow's reviewer or full-access grant must not elevate manual follow-ups.
    const previousMode = options.origin && existing && agent.modes.find(m => m.id === existing.mode)
    const manualMode = previousMode?.policy === 'ask' && permission.policy !== 'ask' ? previousMode.id
      : origin && permission.policy === 'full-access' ? agent.modes[0].id : undefined
    const job = run(entry, agent, { ...options, origin, manualMode }, {
      projectChat: projectChat || undefined,
      editSession: options.edit?.session,
      session: resume ? existing?.session ?? undefined : undefined,
      cwd, text, images, mode, policy: permission.policy,
      model: entry.model, effort: entry.effort,
      serviceTier: options.origin ? undefined : entry.serviceTier ?? null,
    })
    if (existing?.session && !resume && agent.sessions) {
      const prior = existing.session
      void job.done.then(() => {
        if (store.chat(entry.id, true)?.session !== prior) return agent.sessions?.release(prior)
      }).catch(() => {})
    }
    return job
  }

  function continueChat(entry: Chat, text: unknown, images: string[], options: TurnOptions) {
    return start({ ...entry, text, images }, options, entry)
  }

  post('/chats/:id/edit-message', (data, id, _signal, req) => {
    const entry = chat(id)
    idle(id)
    const agent = chatAgent(entry, true)
    if (entry.channel || agent?.history !== 'messages' || entry.worktreeTurn) {
      invalid('此对话不支持编辑消息')
    }
    if (store.latestTurn(id) !== string(data.after)) throw new HttpError(409, 'EXPIRED', '对话已有新消息，请检查后重新发送')
    const target = string(data.turn)
    const { input: original, session } = store.editInput(id, target)
    const edit = { turn: target, session: agent.projectEdits && entry.session ? session ?? undefined : undefined }
    return attachments.submit(original.files, files =>
      turnRef(continueChat(entry, data.text, original.images, { edit, files,
        browserContext: data.browserContext, browserClient: resolveBrowserClient(ctx, req, data.browserClient) })))
  })
  post('/chats/:id/branch', (data, id) => {
    const entry = chat(id)
    idle(id)
    const mode = branchMode(entry)
    if (!mode) invalid('当前对话不支持创建分支')
    project(entry.project)
    const branch = store.branch(entry, string(data.turn), mode)
    send('refresh')
    return { chat: branch, project: entry.project, provider: entry.provider }
  })

  function turnRef({ turn }: { turn: Turn }) {
    return { chat: turn.chat, turn: turn.id }
  }

  post('/turns', (data, _id, _signal, req) => {
    const browserClient = resolveBrowserClient(ctx, req, data.browserClient)
    if (data.after !== undefined && store.latestTurn(string(data.chat)) !== string(data.after)) {
      throw new HttpError(409, 'EXPIRED', '对话已有新消息，请检查最新提问')
    }
    if (data.answers !== undefined) {
      if (!data.after || data.direct || data.text !== undefined || data.images || data.files) invalid('请单独提交提问面板的回答')
      const { text, responses } = answerMessage(store.finalQuestions(string(data.after)), data.answers)
      return turnRef(start({ ...data, text }, { responses, browserClient, browserContext: data.browserContext }))
    }
    return attachments.submit(data.files, files => turnRef(start(data, { direct: data.direct === true, files, browserClient, browserContext: data.browserContext })))
  })
}
