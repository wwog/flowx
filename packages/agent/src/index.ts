import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { toUSVString } from 'node:util'
import type { Context } from '@flowx/kernel'
import { FlowxError } from '@flowx/sdk'
import { projectSources, type ProjectService } from '@flowx/projects'
import { objectBody, HttpError, HttpResult, eventStream, type FlowxRequest } from '@flowx/server'
import { agentStore, directory, previewTitle, type Chat, type Turn } from './store.ts'
import { personalActions } from './personal.ts'
import { hidden, safeText } from '@flowx/discovery/privacy'
import { browserClient as resolveBrowserClient, desktopBrowser, browserInstructions, browserContext, frontendCheck } from './browser.ts'
import { withRuntimeMcp } from './mcp.ts'
import { deliverNotices } from './notices.ts'
import { agentPolicies } from './provider.ts'
import type { AgentChannel, AgentProvider, AgentsService, ChannelBinding, ChannelMessage, Prompt, SessionQuery, TurnSink, IssueLink } from './provider.ts'
import { channelDialog, sendWithDeadline, type ChannelPrompt } from './channel-dialog.ts'
import { answerMessage } from './answers.ts'
import { goalNotice, goalPrompt, goalTarget, visibleGoal, type Goal } from './goals.ts'
import { memoryCandidate } from './wiki.ts'
import { personalWorkflows } from './automations.ts'
import { scheduleClock, type DeadlineClock, type Schedule } from './organizer.ts'
import { digest, dispatchLabel, dispatchNotice, type DispatchReport, type DispatchSource, type Delegation } from './dispatches.ts'
import { channelProgress } from './channel-progress.ts'
import { decodeImage, rasterType, viewedImage } from './tool-images.ts'
import { attachmentStore, filePrompt, type Attachment } from './attachments.ts'
import { requests, turnQueue, type TurnOptions, waitingFor } from './turns.ts'
import { promptSuggestions } from './suggestions.ts'
import { checkBinding, type Task } from './tasks.ts'
import { prepare, review } from './worktree.ts'
import { applyFilePatch } from './file-patch.ts'
import { scheduling } from './workflow-queue.ts'
import { registerNodes } from './nodes.ts'
export type * from './provider.ts'
export { normalizeAgentUsage } from './provider.ts'

export const inject = ['server']

const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function personalName(value: unknown) {
  if (typeof value !== 'string') return
  const name = value.trim()
  if (!name || name.length > 256 || /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(name)) return
  let count = 0
  for (const { index } of characters.segment(name)) {
    if (count++ === 15) return name.slice(0, index).trimEnd()
  }
  return name
}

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
  const syncReplies = () => ctx.storage.get('syncReplies') === true
  const archiveDays = () => Number(ctx.storage.get('archiveDays') ?? 3)
  const settings = () => ({
    syncReplies: syncReplies(),
    archiveDays: archiveDays(), promptSuggestions: suggestionsEnabled(), scrollDate: ctx.storage.get('scrollDate') !== false,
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
  const { active, enqueue, admitWorkflow, stopTurns, grants, runningChats, workerCapacity } = turnQueue(
    store, send, () => ctx.blobs, () => ctx.emit('flowx/agent-activity-changed'), routeApproval)
  // The host owns the personal session lifetime. Each connector owns only its route and pending replies.
  const personal = new Map<string, ChannelBinding>()
  const lifetime = new AbortController()
  const automations = personalWorkflows(ctx, lifetime.signal)
  function ensurePersonal(agent: AgentProvider, owner: string, project: string) {
    const name = 'Personal Agent'
    const id = store.personalChat({ id: randomUUID(), title: name, provider: agent.id, owner,
      project, mode: defaultChatMode(agent), updated: Date.now() })
    activatePersonal(chat(id))
    return id
  }
  function activatePersonal({ id, project, provider, owner, title }: Chat) {
    if (personal.has(id)) return
    const memoryScope = createHash('sha256').update(JSON.stringify([owner, provider, project, id])).digest('hex')
    personal.set(id, { name: title, chat: id, project, space: 'personal', memoryScope, signal: lifetime.signal })
  }
  function homeProject(owner: string) {
    const saved = store.personalProject(owner, 'codex')
    return store.projects().find(p => saved ? p.id === saved : p.self)
  }
  const channels = new Map<string, AgentChannel & {
    id: string; name: string; title: string; chat: string; signal: AbortSignal; dialog: ReturnType<typeof channelDialog>
  }>()
  type PendingDispatch = { report: DispatchReport; source: DispatchSource; ready: boolean }
  const delegated = new Map<string, PendingDispatch>()
  // Blocking requests live only as long as their provider. Completed questions
  // can resume from the immutable transcript, without starting a new process.
  function finalRequest(current: string) {
    const questions = store.finalQuestions(current)
    if (questions?.length) return { id: current, title: '需要你的回答', detail: '', async: true, questions }
  }
  for (const { report, origin } of store.dispatches.waiting()) {
    const target = store.chat(report.target)
    report.request = finalRequest(report.current)
    if (report.watch && !store.watches.has(report.watch)) {
      store.dispatches.detach(report.current)
      continue
    }
    if (!report.request || !target || target.project && !store.projects(target.project).length ||
        store.latestTurn(report.target) !== report.current) {
      store.dispatches.dismiss(report.current)
      continue
    }
    delegated.set(report.target, { report, source: origin, ready: true })
  }
  const clientModules = () => ctx.get<{ locale?(): string; readPreference?(owner: Context, key: string): unknown }>('clientModules')
  const english = () => clientModules()?.locale?.() === 'en'
  const flushNotices = deliverNotices(store.notices, lifetime.signal, {
    channel: id => channels.get(id), english,
    valid: item => (!item.id.startsWith('stall:') || liveStall(item.id.slice(6))) &&
      (!item.local || syncReplies()) && (!item.watch || store.watches.has(item.watch)) &&
      (!item.goal || item.id === 'goal:' + store.goals.get(item.goal)?.revision),
    changed(turns) {
      for (const turn of turns) {
        const report = store.dispatches.get(turn)
        if (report) send('dispatch', report)
      }
      send('refresh')
    },
  })
  function notify(id: string, source: Pick<DispatchSource, 'chat' | 'local' | 'routes' | 'watch'>,
    text: string, turns: string[] = [], goal?: string) {
    if (!source.routes.length || source.local && !syncReplies() || lifetime.signal.aborted) return
    store.notices.enqueue(id, source, text, turns, goal)
    flushNotices()
  }
  function liveStall(turn: string) {
    const report = store.dispatches.get(turn)
    const job = report && active.get(report.target)
    return job?.turn.id === turn && job.stalled === true
  }
  const routes = (chat: string) => [...channels.values()].filter(route => route.chat === chat)
  function channelChat(id: string) {
    const route = channels.get(id)
    if (route) return { chat: route.chat, project: chat(route.chat).project }
  }
  function routeApproval(chat: string, turn: string, prompt?: ChannelPrompt) {
    const linked = channels.get(chat)
    if (!linked) return
    if (prompt && linked.sendBlocked?.()) prompt = undefined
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
    return { available: !!chatAgent(entry),
      ...linked && { canSync: true, canRelease: linked.sessions.held(linked.session) } }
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
    dismissDispatch(id)
    for (const watch of store.watches.list()) if (watch.scope === 'chat' && watch.target === id) store.watches.remove(watch)
    grants.delete(id)
    suggestions.forget(id)
    const entry = store.chat(id, true)
    const linked = entry && linkedSession(entry)
    // A sync already in progress can still acquire the writer after the chat
    // disappears from the sidebar. Queue its release behind that sync.
    if (linked) return sessionOperation(id, () => linked.sessions.release(linked.session)).catch(() => {})
  }
  function archive() {
    const ids = store.tasks.archive(archiveDays())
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
    runningCount(scope) {
      if (scope !== 'personal') return runningChats.size
      let count = 0
      for (const id of personal.keys()) if (runningChats.has(id)) count++
      return count
    },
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
        } else if (config.issue) {
          return '关联事项需要选择本地项目'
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
      if (dynamic.has('approvalChat') || (field('approvalChat') && !store.binding(field('approvalChat')))) {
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
    channelChat,
    channelProjects() {
      const codex = providers.get('codex')
      const home = codex && homeProject(codex.owner)
      return store.projects().map(({ id, name, cwd, self }) => ({ id, name, cwd, self: home ? id === home.id : self }))
    },
    boundChannels: current => Array.from(channels.values(), target => ({
      name: target.name, current: target.id === current, signal: target.signal,
      sendBlocked: target.sendBlocked, send: target.send,
    })),
    prepareChannel({ name, title, project: id, provider: agent }) {
      const { owner, provider: current } = provider(agent)
      // Connectors identify the chat. Only the provider and the owner choose permissions.
      const mode = defaultChatMode(current)
      if (!current.modes.some(m => m.id === mode && !m.confirmation)) invalid('此智能体不支持指定的会话权限')
      const check = () => {
        const value = project(id)
        if (agent === 'codex' && id !== homeProject(owner)?.id) invalid('Personal Agent 使用默认 Flowx 项目')
        if (directory(value.cwd) !== value.cwd || provider(agent).provider !== current) invalid('项目或智能体已变化，请重新连接')
      }
      check()
      return () => {
        check()
        return store.createBinding(ensurePersonal(current, owner, id), name, title)
      }
    },
    attachChannel(route, signal, channel) {
      signal.throwIfAborted()
      const saved = store.binding(route)
      if (!saved || channels.has(route)) invalid('无法关联此对话')
      const { chat: id, name, title } = saved
      const entry = chat(id)
      project(entry.project)
      const identity = createHash('sha256').update(JSON.stringify([channel.space, channel.spaceOwner])).digest('hex')
      if (!store.bindChannelScope(route, identity)) invalid('通讯会话与当前账号不匹配')
      activatePersonal(entry)
      // The same upstream message ID may be valid on both transports, or after rebinding.
      const key = (message: string) => route + ':' + message
      const received = (message: string) => store.received(id, key(message))
      function launch(message: ChannelMessage, responses?: TurnOptions['responses']) {
        signal.throwIfAborted()
        const text = !message.text && message.loadImages ? '[图片]' : message.text
        return continueChat(chat(id), text, [], { route, message: { ...message, id: key(message.id) }, responses })
      }
      const dialog = channelDialog(channel.send.bind(channel), signal,
        (message, turn, request) => store.recordReply(id, key(message), turn, request), launch, english)
      function respond(message: ChannelMessage, options?: { queued?: boolean; approvalOnly?: boolean }) {
        signal.throwIfAborted()
        if (!message.id || received(message.id)) return true
        return dialog.respond(message, options)
      }
      channels.set(route, {
        id: route, chat: id, name, title, dialog, signal,
        // Connector errors must not escape through a host snapshot or interrupt
        // completion of an unrelated PA task. A failed probe closes only this route.
        sendBlocked() {
          try { return channel.sendBlocked?.() }
          catch { return '暂时无法确认私聊状态，请在「应用」检查连接' }
        },
        async send(text, turn) {
          const sending = AbortSignal.any([signal, turn])
          sending.throwIfAborted()
          return channel.send(text, sending)
        },
      })
      function refresh() {
        if (signal.aborted) return
        for (const job of active.values()) if (job.approvalChat === route) job.syncDialog()
        refreshDispatches(route)
        flushNotices(route)
        send('refresh')
      }
      refresh()
      signal.addEventListener('abort', () => {
        channels.delete(route)
        grants.delete(id)
        send('refresh')
      }, { once: true })
      return {
        chat: id, received, refresh,
        recordWorkflowMessage(input) {
          if (signal.aborted) return
          try {
            const message = store.workflowMessages.record(id, name, { ...input, id: key(input.id) }, ctx.blobs)
            if (message) send('workflow-message', message)
          } catch {
            console.warn('[flowx] 未能同步工作流消息到通讯会话', input.runId)
          }
        },
        respond,
        async receive(message, options) {
          if (respond(message, options)) return
          // All routes wait on the same reservation. Never reinterpret a backlog as an answer.
          while (active.has(id)) {
            signal.throwIfAborted()
            await active.get(id)!.done
          }
          signal.throwIfAborted()
          if (received(message.id)) return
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
      const schedule = input.schedule === undefined ? undefined : scheduling.parse(input.schedule)
      // Lookup and reservation are synchronous on this single host.
      const job = start({ ...input, chat: id }, {
        signal, approvalChat: input.approvalChat,
        origin: {
          nodeId: origin.nodeId, runId: origin.runId, callIndex: origin.callIndex, attempt: origin.attempt,
          definitionId: origin.definitionId, workflowTitle: origin.workflowTitle,
          taskKey: input.taskKey, issue: input.issue, schedule, worktree: schedule?.worktree,
        },
      })
      await job.done
      signal.throwIfAborted()
      // Only an explicit user stop cancels the run. An unloaded provider or
      // crashed host must not masquerade as a user decision.
      const reason = job.controller.signal.reason
      if (reason instanceof FlowxError && reason.kind === 'cancelled') throw reason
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
        const home = value.id === 'codex' && homeProject(caller.name)
        if (home) ensurePersonal(value, caller.name, home.id)
        if (ctx.get<{ ready: boolean }>('hostLifecycle')?.ready) {
          for (const id of store.goals.ready()) queueMicrotask(() => advanceGoal(id))
        }
        providers.set(value.id, { provider: value, owner: caller.name })
        refreshDispatches()
        send('refresh')
        return () => {
          providers.delete(value.id)
          suggestions.clear(value)
          stopTurns(value.id)
          refreshDispatches()
          send('refresh')
        }
      })
    },
  })
  function automatedTarget(home: Chat, id: string, projectId: string, modeId: string) {
    const entry = chat(id)
    const mode = chatAgent(entry)?.modes.find(m => m.id === entry.mode)
    if (entry.owner !== home.owner || entry.provider !== home.provider || entry.project !== projectId ||
        entry.mode !== modeId || !mode || mode.confirmation || mode.policy === 'full-access') {
      return { error: '目标或权限已变化' }
    }
    const target = store.chats(false, undefined, undefined, home, entry.id)[0]
    if (!target || target.workflowRun || entry.worktreeTurn || !store.ordinary(entry.id)) return { error: '目标会话不可用' }
    if (active.has(entry.id) || syncing.has(entry.id) || store.questionChats().has(entry.id)) return { error: '目标会话忙或等待回答' }
    return { entry, title: safeText(target.title), project: entry.project ? safeText(project(entry.project).name) : '未绑定项目' }
  }

  function announceGoal(goal: Goal) {
    const text = goalNotice(goal)
    send('workflow-message', store.workflowMessages.digest(goal.chat, 'goal:' + goal.revision, text, '持续目标'))
    notify('goal:' + goal.revision, goal, text, [], goal.id)
  }
  const pendingGoals = new Set<string>()
  const deferredGoals = new Set<string>()
  function wakeGoals() {
    if (lifetime.signal.aborted) return
    for (const id of deferredGoals) {
      if (!workerCapacity(pendingGoals.size)) break
      deferredGoals.delete(id)
      advanceGoal(id)
    }
  }
  function advanceGoal(id: string) {
    if (lifetime.signal.aborted || !automations.enabled('goal')) return
    const goal = store.goals.get(id)
    if (goal?.state !== 'ready' || pendingGoals.has(goal.revision)) return
    if (!workerCapacity(pendingGoals.size)) {
      deferredGoals.add(id)
      return
    }
    const step = goalTarget(goal)
    const busy = active.get(step.chat)
    if (busy) {
      void busy.done.then(() => advanceGoal(id))
      return
    }
    if (!personal.has(goal.chat) || !chatAgent(chat(goal.chat))) return
    pendingGoals.add(goal.revision)
    void automations.run('goal', () => {
      if (store.goals.get(id)?.revision === goal.revision) launchStep(goal)
      return '已检查目标'
    }).catch(() => {
      if (!lifetime.signal.aborted && store.goals.get(id)?.revision === goal.revision) {
        announceGoal(store.goals.block(goal, '内置工作流未完成，请检查后重试'))
        send('refresh')
      }
    }).finally(() => {
      pendingGoals.delete(goal.revision)
      if (deferredGoals.size) queueMicrotask(wakeGoals)
    })
  }
  function launchStep(goal: Goal) {
    const { id } = goal
    if (!workerCapacity()) {
      deferredGoals.add(id)
      return
    }
    if (goal.phase === 'finalize' || goal.phase === 'repair') {
      const stale = store.goals.invalidateReview(goal)
      if (stale) {
        announceGoal(stale)
        send('refresh')
        return
      }
    }
    const step = goalTarget(goal)
    let reason = '来源或目标会话不可用'
    try {
      const home = chat(goal.chat)
      const agent = chatAgent(home)
      if (!personal.has(home.id) || !agent) throw new Error()
      const target = step.chat ? automatedTarget(home, step.chat, step.project, step.mode) : undefined
      const mode = agent.modes.find(m => m.id === step.mode)
      if (target && !target.entry) reason = target.error
      else if (!mode || mode.confirmation || mode.policy === 'full-access') reason = '执行权限已变化'
      else {
        const verify = goal.phase === 'verify'
        const delegation = trackDispatch({ goal: id, goalRevision: goal.revision, stage: goal.phase,
          chat: home.id, source: null, title: verify ? '验收 · ' + goal.title : target?.title ?? step.name!,
          project: target?.project ?? safeText(project(step.project).name), routes: goal.routes, local: goal.local })
        const text = goalPrompt(goal)
        if (target?.entry && !verify) continueChat(target.entry, text, [], { delegation })
        else start({ project: step.project, mode: step.mode, provider: home.provider, model: goal.model,
          effort: goal.effort, text }, { delegation })
        return
      }
    } catch { /* do not expose provider errors */ }
    const current = store.goals.get(id)
    if (current?.revision === goal.revision) {
      announceGoal(store.goals.block(goal, reason))
      send('refresh')
    }
  }
  function goalChanged(goal: Goal) {
    send('refresh')
    if (goal.state === 'completed') return announceGoal(goal)
    if (goal.state !== 'ready') return
    // The launch reply precedes mobile approvals and results, even for a fast target.
    const parent = active.get(goal.chat)
    if (parent) void parent.done.then(() => advanceGoal(goal.id))
    else queueMicrotask(() => advanceGoal(goal.id))
  }
  function settleGoal(report: DispatchReport) {
    if (!report.finished) return
    const goal = store.goals.settle(report)
    if (!goal) return
    if (goal.state === 'ready') queueMicrotask(() => advanceGoal(goal.id))
    else if (goal.state !== 'cancelled') announceGoal(goal)
    return goal
  }
  function dismissReceipt(turn: string) {
    const report = store.dispatches.dismiss(turn)
    send('dispatch', report)
    settleGoal(report)
  }
  ctx.on('flowx/host-ready', () => {
    for (const { report, origin } of store.dispatches.unreported()) {
      if (origin.watch && !store.watches.has(origin.watch)) store.dispatches.delivery(report.current, 'skipped')
      else if (!store.dispatches.get(report.current).delivery) notifyBatch(origin, report)
    }
    for (const turn of store.goals.unsettled()) {
      const goal = store.goals.settle(store.dispatches.get(turn))
      if (goal && goal.state !== 'ready' && goal.state !== 'cancelled') announceGoal(goal)
    }
    for (const id of store.goals.ready()) queueMicrotask(() => advanceGoal(id))
  })

  function executeSchedule(row: Schedule) {
    const { plan } = row
    const home = chat(row.chat)
    const actions = localActions(home.id)
    if (plan.kind === 'summary' || plan.kind === 'briefing') {
      const brief = plan.kind === 'briefing'
      let text: string
      if (brief) {
        const sessions = actions.list().filter(s => s.turn).map(s => ({ id: s.chat,
          stamp: s.turn + '/' + s.status, title: s.title, status: s.status, project: s.project }))
        const goals = store.goals.list(home.id).map(g => ({ id: 'goal:' + g.id, stamp: g.revision,
          title: g.title, status: g.state, project: '持续目标' }))
        const changes = store.organizer.changes(row.id, [...goals, ...sessions])
        if (!changes.length) return '没有新变化，未发送'
        text = '进展简报 · 仅列出变化\n' + digest(changes, true).text
      } else text = actions.summary('sessions').text
      send('workflow-message', store.workflowMessages.digest(home.id, row.id + ':' + row.next, text, brief ? '主动简报' : '定时汇总'))
      notify('schedule:' + row.id + ':' + row.next, row, text)
      return text
    }
    const target = automatedTarget(home, plan.target!, plan.project!, plan.mode!)
    if (!target.entry) return '已跳过，' + target.error
    const delegation = trackDispatch({ chat: home.id, source: null, title: target.title,
      project: target.project, routes: row.routes, local: row.local })
    const job = continueChat(target.entry, plan.text!, [], { delegation })
    return '已调度 · ' + job.turn.id.slice(0, 8)
  }
  const armSchedules = scheduleClock(store.organizer, lifetime.signal,
    row => automations.run(row.plan.kind === 'dispatch' ? 'delegate' : 'briefing', () => executeSchedule(row), row.id),
    () => send('refresh'), automations.enabled, () => ctx.get<DeadlineClock>('schedule'))
  ctx.on('flowx/host-ready', armSchedules)

  if (ctx.nodes) registerNodes(ctx)
  ctx.effect(() => {
    archive()
    attachments.recover()
    const sweep = setInterval(() => {
      archive()
      attachments.sweep()
      const now = Date.now()
      for (const job of active.values()) job.checkProgress(now)
      for (const channel of channels.values()) channel.dialog.retry(now)
      flushNotices()
    }, 60_000)
    return () => {
      lifetime.abort()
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
  ctx.server.route('GET', '/api/agent/automations', () => automations.list())
  post('/automations', data => {
    const key = automations.toggle(data.id, data.enabled)
    if (key === 'goal' && data.enabled) {
      for (const id of store.goals.ready()) queueMicrotask(() => advanceGoal(id))
    }
    if (key === 'briefing' || key === 'delegate') {
      if (data.enabled) store.organizer.skipPaused(key, Date.now())
      armSchedules()
    }
    ctx.emit('flowx/client-invalidate', 'agent-automations')
    send('refresh')
    return automations.list()
  })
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
    const { archiveDays, promptSuggestions, scrollDate } = data
    if (typeof archiveDays !== 'number' || !Number.isInteger(archiveDays) || archiveDays < 0 || archiveDays > 3650) {
      invalid('归档天数须为 0 至 3650 的整数')
    }
    if (typeof promptSuggestions !== 'boolean') invalid('请选择是否开启提示词建议')
    if (typeof scrollDate !== 'boolean') invalid('请选择是否在滚动时显示日期')
    if (typeof data.syncReplies !== 'boolean') invalid('请选择是否同步本地回复')
    ctx.storage.set('syncReplies', data.syncReplies)
    if (!data.syncReplies) flushNotices.disableCopies()
    refreshDispatches()
    ctx.storage.set('promptSuggestions', promptSuggestions)
    ctx.storage.set('scrollDate', scrollDate)
    if (!promptSuggestions) suggestions.clear()
    ctx.storage.set('archiveDays', archiveDays)
    archive()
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
  function worktreeOrigin({ runId, callIndex, attempt, definitionId, workflowTitle, nodeId, issue, schedule }: Task) {
    // These actions create another worktree for the original task. Keep its
    // dispatch constraints, never its access grant or approval channel.
    return { runId, callIndex, attempt, definitionId, workflowTitle, nodeId, issue, schedule, worktree: true }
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
  ctx.server.route('GET', '/api/agent/tasks/workflows', () => ({
    cursor: cursor(), tasks: store.tasks.workflowTasks().map(summary),
    projects: store.projects().map(({ id, name }) => ({ id, name })),
  }))
  ctx.server.route('GET', '/api/agent/tasks/center', () => {
    const homes = store.channels().map(c => c.id)
    const reports = homes.flatMap(id => store.dispatches.recent(id).map(liveReport))
    const goals = homes.flatMap(id => store.goals.recent(id).map(goal => ({
      ...visibleGoal(goal), approved: store.dispatches.goalApprovals(goal.id), notification: store.notices.state('goal:' + goal.revision),
    })))
    const questions = store.questionChats()
    const ids = new Set([...active.keys(), ...questions, ...reports.map(r => r.target)])
    for (const goal of goals) for (const step of goal.steps) if (step.chat) ids.add(step.chat)
    const chats = store.taskChats(ids).map(row => {
      const { id } = row
      const job = active.get(id)
      const waiting = waitingFor(job) ?? (questions.has(id) ? 'asyncInput' : null)
      return { id, title: row.title, project: row.project, projectName: row.projectName, personal: !!row.channel,
        available: providers.get(row.provider)?.owner === row.owner,
        running: !!job, steerable: !!job?.steer, waiting, updated: row.updated, lastTurn: row.lastTurn,
        status: waiting ?? (job?.stalled ? 'stalled' : job?.turn.status ?? row.lastStatus),
        recent: row.recent || !!job || !!waiting }
    })
    const visible = new Set(chats.map(c => c.id))
    return { cursor: cursor(), chats, goals, dispatches: reports.map(r => ({
      chat: r.chat, target: r.target, goal: r.goal, stage: r.stage, turn: r.turn, current: r.current, title: r.title, project: r.project,
      updated: r.updated, summary: r.summary, status: r.status, delivery: r.delivery, approved: r.approved, watch: !!r.watch,
      request: visible.has(r.target) ? r.request : undefined,
    })) }
  })
  ctx.server.route('GET', '/api/agent', () => {
    const questions = store.questionChats()
    const inbox = new Map<string, string>()
    for (const { report } of delegated.values()) if (!inbox.has(report.chat)) inbox.set(report.chat, report.status)
    function activity(id: string) {
      const job = active.get(id)
      const waiting = waitingFor(job) ?? (questions.has(id) ? 'asyncInput' : inbox.get(id) ?? null)
      return { running: !!job, stalled: job?.stalled || undefined, steerable: !!job?.steer, runningMode: job?.entry.mode, queued: job?.turn.status === 'queued', waiting }
    }
    return {
      cursor: cursor(),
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
        const targets = routes(row.id).map(({ id, name, title, sendBlocked }) => ({ id, name, title, sendBlocked: sendBlocked?.() }))
        const watches = store.watches.list(row.id).map(({ scope, target, title }) => ({ scope, target, title }))
        return { ...row, ...activity(row.id), watches, connected: personal.has(row.id) && !!chatAgent(chat(row.id)), targets, resumable: false }
      }),
    }
  })
  ctx.server.route('GET', '/api/agent/models/:provider', async req => {
    const entry = provider(req.params.provider)
    const id = req.query.get('channel')
    const projectId = req.query.get('project')
    const binding = id && personal.get(id)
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
    const codex = providers.get('codex')
    if (codex && homeProject(codex.owner)?.id === id) ensurePersonal(codex.provider, codex.owner, id)
    send('refresh')
    return { id }
  })
  post('/projects/:id/hide', async (_, id) => {
    const value = project(id)
    for (const route of channels.values()) if (chat(route.chat).project === value.id) invalid('请先在「应用」断开项目中的通讯应用')
    for (const { entry } of active.values()) if (entry.project === value.id) idle(entry.id)
    for (const key of verifying.keys()) if (key.startsWith(value.id + ':')) verifying.delete(key)
    const sessions = store.hide(value.id)
    for (const target of delegated.keys()) if (store.chat(target)?.project === id) dismissDispatch(target)
    for (const watch of store.watches.list()) {
      if ((watch.scope === 'project' ? watch.target : store.chat(watch.target)?.project) === id) store.watches.remove(watch)
    }
    for (const [key, binding] of personal) if (binding.project === id) personal.delete(key)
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
  // Unbound sessions each have a private directory. Only the read-only
  // verification turn and its answers may use the final worker's directory.
  function reviewWorkspace(goalId?: string | null) {
    const step = goalId && store.goals.get(goalId)?.steps.at(-1)
    if (!step || !step.chat || step.project) invalid('找不到验收工作目录')
    return workspace(step.chat)
  }
  ctx.server.route('GET', '/api/agent/chats/:id', req => {
    const entry = chat(req.params.id)
    const { id, channel } = entry
    const job = active.get(id)
    const records = store.tasks.forChat(id)
    const tasks = new Map(records.map(task => [task.turn, summary(task)]))
    // PA is a long-lived inbox. Expand its window explicitly, keeping the
    // live tail, unresolved requests and child index independent of scrollback.
    const page = Number(req.query.get('page') || 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) invalid('页码无效')
    const limit = 40 * page
    const history = store.history(id, chatAgent(entry)?.messageText, channel ? limit + 1 : -1)
    const messages = channel ? store.workflowMessages.list(id, limit + 1) : []
    const reports = channel ? store.dispatches.recent(id, limit + 1).reverse() : []
    const moreTurns = history.length > limit && !!channel
    const more = moreTurns || messages.length > limit || reports.length > limit
    if (moreTurns) history.shift()
    if (messages.length > limit) messages.shift()
    const anchors = new Set(history.map(t => t.id))
    const turns = history
      .map(t => ({ ...t, ...(job && t.id === job.turn.id ? job.turn : {}), task: tasks.get(t.id) }))
    if (job?.replacing) {
      const index = turns.findIndex(turn => turn.id === job.replacing)
      if (index >= 0) turns.splice(index, turns.length - index - 1)
    }
    const last = turns.at(-1)
    const report = !entry.project && last ? store.dispatches.get(last.id) : undefined
    return { cursor: cursor(), turns, requests: requests(job), canBranch: !!branchMode(entry),
      workspace: entry.project ? undefined : report?.stage === 'verify' ? reviewWorkspace(report.goal) : workspace(id),
      more: more || undefined, children: more ? store.dispatches.children(id) : undefined,
      dispatches: channel ? reports.filter((r, i) => !r.finished || i >= reports.length - limit).map(liveReport) : undefined,
      workflowMessages: channel ? messages.filter(m => !moreTurns || anchors.has(String(m.afterTurn))) : undefined }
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
      dismissDispatch(id)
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
    if (!entry.channel || !personal.has(id)) invalid('请选择已连接的通讯会话')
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
    if (job && job.turn.id === data.turn) {
      job.controller.abort(job.origin ? new FlowxError('AGENT_CANCELLED',
        job.turn.status === 'queued' ? '用户取消了智能体排队' : '用户停止了智能体任务',
        { kind: 'cancelled', name: 'AbortError' }) : undefined)
    }
    return { ok: true }
  })
  post('/chats/:id/steer', async (data, id) => {
    const job = active.get(id)
    if (!job?.steer || job.turn.id !== data.turn || (data.request !== undefined && data.request !== job.question?.id)) {
      throw new HttpError(409, 'EXPIRED', '当前提问或轮次已结束，请检查最新消息')
    }
    const steer = job.steer
    if (job.entry.channel && data.answers === undefined) invalid('请等待 Personal Agent 完成本轮，再发送新消息')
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
  post('/chats/:id/reply', replyRequest)
  function replyRequest(data: { request?: unknown; accept?: unknown; scope?: unknown; answers?: unknown }, id: string) {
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
  }

  function liveReport(report: DispatchReport) {
    const pending = delegated.get(report.target)
    if (pending?.report.current === report.current) return pending.report
    const job = active.get(report.target)
    if (job?.turn.id !== report.current) return report
    return job.stalled || job.turn.status === 'queued' ? { ...report, status: job.stalled ? 'stalled' : 'queued' } : report
  }

  function syncDispatch({ report, source, ready }: PendingDispatch, route?: string) {
    const { current, turn, target, request } = report
    if (!source.routes.length) return
    const entry = store.chat(target)
    const enabled = ready && entry && chatAgent(entry) && (!source.local || syncReplies())
    for (const id of source.routes) {
      if ((route && route !== id) || channels.get(id)?.chat !== source.chat) continue
      routeApproval(id, 'dispatch:' + turn, enabled && request ? {
        turn: current, request, dispatch: dispatchLabel(report, english()),
        reply: data => respondDispatch(report, data),
      } : undefined)
    }
  }

  function refreshDispatches(route?: string) {
    for (const item of delegated.values()) if (!route || item.source.routes.includes(route)) syncDispatch(item, route)
  }

  function clearDispatch(target: string) {
    const item = delegated.get(target)
    if (!item) return
    delegated.delete(target)
    for (const id of item.source.routes) routeApproval(id, 'dispatch:' + item.report.turn)
  }

  function dismissDispatch(target: string) {
    const item = delegated.get(target)
    if (!item) return
    clearDispatch(target)
    dismissReceipt(item.report.current)
  }

  post('/chats/:id/dispatch-reply', async (data, id) => {
    const report = delegated.get(string(data.target))?.report
    if (!report || report.chat !== id || report.turn !== data.turn || report.current !== data.current ||
        report.request?.id !== data.request) throw new HttpError(409, 'EXPIRED', '调度请求已失效，请检查最新消息')
    await respondDispatch(report, data)
    return { ok: true }
  })

  async function respondDispatch(report: DispatchReport, data: { accept?: unknown; scope?: unknown; answers?: unknown }) {
    const { target, current, request } = report
    const entry = store.chat(target)
    const job = active.get(target)
    if (!request || delegated.get(target)?.report !== report || !entry || !chatAgent(entry) ||
        store.latestTurn(target) !== current || (job && (job.turn.id !== current || requests(job)[0]?.id !== request.id))) {
      throw new HttpError(409, 'EXPIRED', '调度请求已失效，请检查最新消息')
    }
    if (!request.async) {
      replyRequest({ ...data, request: request.id }, target)
      return
    }
    if (data.accept !== true || data.scope !== undefined) invalid('请提交提问面板的回答')
    const answer = answerMessage(request.questions, data.answers)
    if (job) {
      if (!job.steer) throw new HttpError(409, 'BUSY', '请等待本轮结束再回复')
      return job.steer(answer)
    }
    continueChat(entry, answer.text, [], { responses: answer.responses })
  }

  function notifyBatch(source: DispatchSource, report: DispatchReport) {
    // A parent turn can launch multiple chats. Flush together when the last
    // one settles, or when the remaining work pauses for user intervention.
    const batch = source.source && !source.watch
      ? store.dispatches.batch(source.chat, source.source).map(liveReport) : [report]
    if (batch.some(r => !r.finished && !r.request && r.status !== 'stalled')) return
    const ready = batch.filter(r => r.finished && !r.delivery)
    if (!ready.length) return
    const text = ready.length === 1 ? dispatchNotice(ready[0], english()) : digest(ready).text
    if (text && (!source.local || syncReplies())) {
      notify('dispatch:' + ready[0].current, source, text, ready.map(r => r.current))
      for (const row of ready) send('dispatch', store.dispatches.get(row.current))
    } else for (const row of ready) send('dispatch', store.dispatches.delivery(row.current, 'skipped'))
  }

  function trackDispatch(source: DispatchSource): Delegation {
    // The target can finish before the launch acknowledgement. Only mobile
    // delivery waits for it. The local panel and the target remain independent.
    const parent = active.get(source.chat)
    const ack = source.routes.length && parent?.turn.id === source.source ? parent.done : undefined
    let latest: DispatchReport
    return { source, change(report) {
      latest = report
      if (report.status === 'asyncInput' && !report.request && !active.has(report.target)) {
        report.request = finalRequest(report.current)
      }
      if (report.request) {
        const item = { report, source, ready: !ack }
        delegated.set(report.target, item)
        if (ack) void ack.then(() => {
          if (delegated.get(report.target) !== item || lifetime.signal.aborted) return
          item.ready = true
          syncDispatch(item)
        })
        else syncDispatch(item)
      } else clearDispatch(report.target)
      send('dispatch', report)
      if (settleGoal(report)) return
      const notice = dispatchNotice(report, english())
      if (!source.routes.length || !notice && !report.request) return
      void (ack ?? Promise.resolve()).then(() => {
        if (lifetime.signal.aborted || latest !== report || source.watch && !store.watches.has(source.watch)) return
        if (!report.finished && notice) notify('stall:' + report.current, source, notice)
        notifyBatch(source, report)
      }).catch(() => {
        if (report.finished && !lifetime.signal.aborted) send('dispatch', store.dispatches.delivery(report.current, 'uncertain'))
      })
    } }
  }

  function watchSource(entry: Chat, input?: string): DispatchSource | undefined {
    const watch = store.watches.match(entry)
    if (!watch || !store.ordinary(entry.id)) return
    const { chat, source, routes, local, id } = watch
    const title = store.watchTitle(entry.id) || previewTitle(input ?? '') || '新聊天'
    return { chat, source, routes, local, watch: id, title,
      project: entry.project ? safeText(project(entry.project).name) : '未绑定项目' }
  }

  // Match only live jobs and indexed open questions when a user changes a
  // subscription. Explicit delegations always keep their original destination.
  function reconcileWatches(home: Chat) {
    const targets = new Set([...active.keys(), ...store.questionChats()])
    for (const target of targets) {
      const job = active.get(target)
      const entry = job?.entry ?? store.chat(target)
      if (!entry || entry.channel || entry.owner !== home.owner || entry.provider !== home.provider || job?.origin ||
          entry.project && !store.projects(entry.project).length) continue
      const pending = delegated.get(target)
      const previous = job?.delegation?.source ?? pending?.source
      if (previous && !previous.watch) continue
      const source = watchSource(entry)
      if (previous?.watch === source?.watch) continue
      if (previous) {
        const current = job?.turn.id ?? pending!.report.current
        job?.follow(undefined)
        clearDispatch(target)
        const removed = store.dispatches.detach(current)
        if (removed) send('dispatch', { chat: removed.chat, turn: removed.turn, removed: true })
      }
      if (!source) continue
      const delegation = trackDispatch(source)
      if (job) job.follow(delegation)
      else {
        const current = store.latestTurn(target)
        if (typeof current !== 'string' || store.dispatches.get(current)) continue
        const request = finalRequest(current)
        if (!request) continue
        store.dispatches.start(source, current, Date.now(), 'asyncInput')
        delegation.change({ ...store.dispatches.get(current), request })
      }
    }
    send('refresh')
  }

  function actionsFor(entry: Chat, policy: Prompt['policy'], source: string | null, targets: ReturnType<typeof routes>,
    local: boolean, message?: string, memoryAttempt?: () => void, ask?: TurnSink['ask']) {
    const agent = chatAgent(entry, true)
    if (!entry.channel || !personal.has(entry.id) || !agent) invalid('请选择当前 Personal Agent')
    return personalActions(entry, policy, { chat: entry.id, source, routes: targets.map(t => t.id), local }, {
      store, active, syncing, agent, liveReport, message, ask, goalChanged, changed: reconcileWatches, memoryAttempt,
      pausedWorkflows: automations.pausedIds(),
      memoryMode: !automations.enabled('memory') ? 'manual' : memoryAttempt ? 'local' : 'auto',
      updated(schedule) {
        if (!schedule) ctx.emit('flowx/client-invalidate', 'agent-wiki')
        if (schedule) armSchedules()
        send('refresh')
      },
      track: (job, origin) => job.follow(trackDispatch(origin)),
      create(project, mode, text, origin) {
        if (chatAgent(entry, true) !== agent || !personal.has(entry.id)) invalid('智能体插件已变化')
        const job = start({ project, mode, text, provider: agent.id, model: entry.model, effort: entry.effort },
          { delegation: trackDispatch(origin) })
        return { ...turnRef(job), status: 'started', created: true }
      },
      launch: (target, input, origin) => attachments.submit(input.files, files => {
        const delegation = trackDispatch(origin)
        return { ...turnRef(continueChat(target, input.text, input.images, { delegation, files, responses: input.responses })),
          status: 'started' }
      }),
    })
  }

  function localActions(id: string) {
    const home = chat(id)
    const mode = chatAgent(home)?.modes.find(m => m.id === home.mode)
    if (!mode) invalid('请先在 Personal Agent 选择权限')
    return actionsFor(home, mode.policy, null, syncReplies() ? routes(id).filter(t => !t.sendBlocked?.()) : [], true)
  }

  ctx.server.route('GET', '/api/agent/chats/:id/wiki', req => {
    const entry = chat(req.params.id)
    if (!entry.channel) invalid('请选择 Personal Agent')
    return store.wiki.documents(entry.id)
  })
  ctx.server.route('GET', '/api/agent/chats/:id/organizer', req => {
    const id = req.params.id
    const actions = localActions(id)
    return { paused: automations.pausedIds(),
      goals: store.goals.list(id).map(visibleGoal), summary: actions.summary('tasks'), memories: store.wiki.wiki(id).entries, schedules: store.organizer.schedules(id) }
  })
  post('/chats/:id/organizer', (data, id, signal) => {
    return localActions(id).organize(string(data.operation), data, async () => {}, signal)
  })
  post('/chats/:id/watch', (data, id, signal) => {
    if (data.scope !== 'chat' && data.scope !== 'project' || typeof data.enabled !== 'boolean') invalid('请选择关注范围')
    return localActions(id).watch(data.scope, string(data.target), data.enabled, async () => {}, signal)
  })
  post('/chats/:id/control', (data, id, signal) => {
    return localActions(id).control(string(data.target), string(data.turn), string(data.action),
      data.text === undefined ? undefined : string(data.text, 200000), async () => {}, signal)
  })

  function run(entry: Chat, agent: AgentProvider, options: TurnOptions, input: Prompt) {
    const { origin, message, direct } = options
    const binding = personal.get(entry.id)
    const channel = options.route ? channels.get(options.route) : undefined
    if ((direct || message) && (!channel || channel.chat !== entry.id)) invalid('请选择此会话已连接的发送渠道')
    const ordinaryProject = !origin && !binding && input.cwd !== store.selfCwd
    const blocked = channel?.sendBlocked?.()
    if (direct && blocked) throw new HttpError(409, 'CHANNEL_NOT_READY', blocked)
    const deliver = blocked ? undefined : channel?.send
    const targets = binding ? routes(entry.id) : []
    const copies = binding && !channel && syncReplies() ? targets.filter(target => !target.sendBlocked?.()) : []
    const context = browserContext(options.browserContext, input.text)
    const stored = { text: input.text, browserTitles: context.titles, responses: options.responses,
      images: input.images, files: options.files, source: message ? channel?.name : undefined,
      to: direct ? channel?.name : undefined, localOnly: targets.length && !deliver && !copies.length ? true : undefined }
    const dialog = deliver && !direct ? channel?.dialog : undefined
    const progress = deliver && !direct ? channelProgress(deliver) : undefined
    const autoMode = agent.modes.find(m => m.policy === 'auto' && !m.confirmation)?.id
    const previous = delegated.get(entry.id)
    // Only a submitted answer continues a finished question. An edit, a workflow
    // or an unrelated new message must never forward its result to the old peer.
    if (previous && options.responses && !origin && !options.edit && !options.delegation) {
      options = { ...options, delegation: trackDispatch({ ...previous.source, previous: previous.report.current }) }
    }
    if (!origin && !binding && !options.delegation) {
      const source = watchSource(entry, input.text)
      if (source) options = { ...options, delegation: trackDispatch(source) }
    }
    const candidate = binding && !direct && !origin && !options.responses && !options.edit && automations.enabled('memory')
      ? memoryCandidate(input.text) : undefined
    const worker = options.delegation && !options.delegation.source.watch && !origin && !binding
    // Use the host's one-shot reviewer for delegated approvals. The next direct
    // turn still uses the user's selected mode and their own session grants.
    if (worker) input.policy = 'ask'
    const job = enqueue(entry, stored, { ...options, signal: channel?.signal ?? options.signal,
      delegatedCwd: worker ? input.cwd : undefined,
      dialog, progress, policy: input.policy, autoMode,
      recordPosition: input.projectChat && agent.projectEdits,
      clearSession: !!origin && agent.projectSessions,
      approvalChat: origin && input.policy !== 'full-access' ? options.approvalChat : undefined }, execute)
    if (worker) void job.done.then(wakeGoals)
    const maintenance = candidate && store.wiki.prepareMaintenance(entry.id, candidate, job.turn.id)
    if (maintenance) void job.done.then(() => {
      // Never convert a declined tool request, incomplete question or direct send into an automatic write.
      if (!maintenance.current() || job.turn.status !== 'completed' || lifetime.signal.aborted || store.finalQuestions(job.turn.id)?.length) return
      return automations.run('memory', () => {
        if (maintenance.apply()) {
          ctx.emit('flowx/client-invalidate', 'agent-wiki')
          send('refresh')
        }
        return '已检查记忆'
      })
    }).catch(() => { /* best effort, never repeat a user turn */ }).finally(maintenance.cancel)
    if (previous && !options.delegation?.source.previous) {
      clearDispatch(entry.id)
      dismissReceipt(previous.report.current)
    }
    // A new turn supersedes a completed question on any other route.
    for (const target of targets) if (target.dialog !== dialog) target.dialog.update()
    suggestions.forget(entry.id)
    if (input.projectChat && agent.suggestPrompt && !options.delegation) void job.done.then(() => {
      if (job.turn.status === 'completed') return suggestions.get(entry.id, job.turn.id, 'live')
    })
    return job

    async function invoke(prompt: Prompt, sink: TurnSink) {
      const { signal } = sink
      signal.throwIfAborted()
      const discovery = ctx.discovery
      if (prompt.verification || !agent.supportsMcp && !agent.supportsTools) return agent.run(prompt, sink)
      const lifetime = new AbortController()
      const scope = AbortSignal.any([signal, lifetime.signal])
      const available = !origin && !binding && options.browserClient
        ? browser?.(options.browserClient, entry.id, input.policy, sink, scope, context.mentions, context.explicit) : undefined
      const check = available && frontendCheck(input.text, sink, available)
      const tool = check?.tool ?? available
      const runtime = ordinaryProject ? undefined : discovery?.session({
        scope: origin ? 'summary' : 'manage',
        marketplaceUI: deliver || input.policy === 'full-access' ? 'approval' : 'card',
        signal: scope,
        approval: input.policy === 'full-access' ? 'full-access'
          : agent.supportsMcp && input.policy === 'auto' ? 'provider' : 'user',
        currentChannel: channel?.id,
        personal: binding ? actionsFor(entry, input.policy, job.turn.id, channel && deliver ? [channel] : copies, !channel, input.text, maintenance?.cancel, sink.ask) : undefined,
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
      async function deliverText(text: string, target = channel) {
        if (!target) return
        try { await sendWithDeadline(target.send.bind(target), text, signal) }
        catch (error) {
          const hint = error instanceof HttpError ? error.message : '无法确认' + target.name + '是否收到消息，请先核对收件情况再重试。'
          // Keep completed model context if sending its reply was uncertain.
          if (direct) throw new Error(hint)
          turn.error = (turn.error ?? '') + hint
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
      if (binding) text = store.wiki.wiki(entry.id).recall(text)
      const prompt = { ...input, text, channel: binding,
        personalName: binding && personalName(clientModules()?.readPreference?.(ctx, 'personalName')) }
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
        if (!deliver && !copies.length) return
        signal.throwIfAborted()
        const items = turn.items
        const answer = items.findLast(i => i.type === 'message' && i.phase === 'final_answer')
          ?? items.findLast(i => i.type === 'message' && !i.phase)
        if (answer?.questions?.length) return // Sent as an interactive question by the channel.
        const reply = answer?.text?.trim() || '智能体本轮没有文字回复。'
        if (deliver) return deliverText(reply)
        // Revoke a pending copy if the user opted out or the peer went away.
        // A fresh attachment, even for the same route ID, must not inherit it.
        if (!syncReplies()) return
        await Promise.all(copies.filter(target => channels.get(target.id) === target &&
          !target.signal.aborted && !target.sendBlocked?.()).map(target => deliverText(reply, target)))
        return
      }

      const original = origin.undoOf ? taskById(origin.undoOf).workspace : undefined
      const ws = await prepare(input.cwd, original)
      function record() {
        if (turn.status !== 'running') return
        store.tasks.record(turn.id, ws)
        send('refresh', { taskChat: turn.chat })
      }
      record()
      const instruction = '请仅在当前独立 worktree 内编辑和测试。不要提交、切换分支、合并、推送或修改其他工作区。由 Flowx 审核并合并。'
      await invoke({ ...prompt, cwd: ws.path, text: instruction + '\n\n' + prompt.text }, sink)
      await review(input.cwd, ws, sink, record, { undo: !!original, automatic: input.policy === 'full-access' })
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
    if (existing?.channel && !personal.has(existing.id)) invalid('此会话已断开，请在「应用」重新连接')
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
    const source = options.delegation?.source ?? (existing && options.responses ? delegated.get(existing.id)?.report : undefined)
    const verification = source?.stage === 'verify'
    const projectChat = !verification && !!(agent.projectSessions && value && !origin && !existing?.channel)
    const resume = !verification && (!options.edit || options.edit.session) && (projectChat || agent.history !== 'messages')
    const keepModel = direct || (projectChat && data.model === undefined)
    const keepEffort = direct || (projectChat && data.effort === undefined && data.model === undefined)
    const keepSpeed = direct || options.origin || data.serviceTier === undefined
    const entry: Chat = {
      id: existing?.id ?? randomUUID(), project: projectId, provider: agent.id, owner, channel: existing?.channel,
      title: existing?.title ?? options.delegation?.source.title ?? '', updated: Date.now(), mode,
      model: keepModel ? existing?.model : data.model ? string(data.model) : undefined,
      effort: keepEffort ? existing?.effort : data.effort ? string(data.effort) : undefined,
      serviceTier: keepSpeed ? existing?.serviceTier : data.serviceTier === null ? null : string(data.serviceTier),
    }
    const cwd = value?.cwd ?? (verification ? reviewWorkspace(source.goal) : workspace(entry.id))
    if (patching.has(cwd)) throw new HttpError(409, 'BUSY', '正在更新项目文件，请稍后重试')
    // Reject overflow before creating a private directory or changing a resumed chat's grants.
    const schedule = origin?.schedule && admitWorkflow(projectId, origin)
    if (!value && !verification) mkdirSync(cwd, { recursive: true })
    checkedDirectory(cwd)
    if (options.edit || existing?.mode !== mode) grants.delete(entry.id)
    // A workflow's reviewer or full-access grant must not elevate manual follow-ups.
    const previousMode = options.origin && existing && agent.modes.find(m => m.id === existing.mode)
    const manualMode = previousMode?.policy === 'ask' && permission.policy !== 'ask' ? previousMode.id
      : origin && permission.policy === 'full-access' ? agent.modes[0].id : undefined
    const job = run(entry, agent, { ...options, origin, schedule, manualMode }, {
      verification: verification || undefined, projectChat: projectChat || undefined,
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
    const route = data.direct === undefined ? undefined : string(data.direct)
    return attachments.submit(data.files, files => turnRef(start(data, { direct: !!route, route, files, browserClient, browserContext: data.browserContext })))
  })
}
