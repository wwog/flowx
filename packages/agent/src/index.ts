import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@flowx/kernel'
import { projectSources, type ProjectService } from '@flowx/projects'
import { HttpError, eventStream, type FlowxRequest } from '@flowx/server'
import { agentStore, directory, inputTitle, type Chat, type Turn } from './store.ts'
import { commands, expandCommand, runtimeTools } from './context.ts'
import { managementTools } from './management.ts'
import { withRuntimeMcp } from './mcp.ts'
import type { AgentChannel, AgentProvider, AgentsService, ChannelBinding, Prompt, SessionQuery, TurnSink, IssueLink } from './provider.ts'
import { requests, turnQueue, type TurnOptions } from './turns.ts'
import { checkBinding, type Task } from './tasks.ts'
import { prepare, review } from './worktree.ts'
export type * from './provider.ts'

export const inject = ['server']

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
}

function body(req: FlowxRequest) {
  if (req.headers['x-flowx-agent'] !== '1') throw new HttpError(403, 'AGENT_HEADER', '请从 Agent 页面操作')
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) invalid('缺少请求参数')
  return req.body as Record<string, unknown>
}

export function apply(ctx: Context, raw: unknown) {
  const { dataDir, defaultProjectDir } = raw as { dataDir: string; defaultProjectDir?: string }
  const store = agentStore(dataDir, defaultProjectDir)
  const providers = new Map<string, { provider: AgentProvider; owner: string }>()
  const send = eventStream(ctx, '/api/agent/events', () => ({}))
  const { active, enqueue, dispatchQueued, stopTurns, grants } = turnQueue(store, send)
  const channels = new Map<string, AgentChannel & { binding: ChannelBinding }>()
  const verifying = new Map<string, symbol>()
  function source(id: string) {
    const service = ctx.get<ProjectService>('projects:' + id)
    if (!service) throw new HttpError(409, 'NO_APPS', '请启用 Apps 插件')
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
    if (!entry) throw new HttpError(409, 'NO_AGENT', '请启用对应的 Agent 插件')
    return entry
  }
  function canResume(entry: Chat) {
    if (entry.channel) return false
    const current = providers.get(entry.provider)
    if (current?.owner !== entry.owner) return false
    if (current.provider.history === 'messages') return !!entry.completed
    return !!entry.session && current.provider.canResume?.(entry.session) !== false
  }
  function idle(id: string) {
    if (active.has(id)) throw new HttpError(409, 'BUSY', '此对话正在运行')
  }
  function archive() {
    const ids = store.tasks.archive()
    for (const id of ids) grants.delete(id)
    if (ids.length) send('refresh')
  }
  function sessions(query: SessionQuery) {
    if (query.project) project(query.project)
    const { owner, provider: agent } = provider(query.provider)
    return store.sessions(query, owner, agent.history === 'messages').map(item => ({ ...item, running: active.has(item.chat) }))
  }
  ctx.provide<AgentsService>('agents', {
    sessions,
    requiredApp: id => providers.get(id)?.provider.requiresApp,
    checkWorkflow(config, dynamic) {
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
      if (!agent && !dynamic.has('provider')) return '本机找不到指定的 Agent，请启用对应插件或重新选择'
      if (agent && !dynamic.has('mode')) {
        const mode = field('mode')
        const permission = mode ? agent.provider.modes.find(m => m.id === mode) : agent.provider.modes[0]
        if (!permission || permission.confirmation) return '该 Agent 不支持此工作流权限模式，请重新选择'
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
        return '指定会话与项目或 Agent 不匹配，请重新选择'
      }
    },
    channelProjects: () => store.projects().map(({ id, name, cwd, self }) => ({ id, name, cwd, self })),
    prepareChannel({ name, title, project: id, provider: agent, mode }) {
      const { owner, provider: current } = provider(agent)
      if (!current.modes.some(m => m.id === mode && !m.confirmation)) invalid('此 Agent 不支持指定的会话权限')
      const check = () => {
        const value = project(id)
        if (directory(value.cwd) !== value.cwd || provider(agent).provider !== current) invalid('项目或 Agent 已变化，请重新连接')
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
      channels.set(id, {
        binding: { name: entry.channel, chat: id, project: entry.project, space: channel.space,
          spaceOwner: channel.spaceOwner, memoryScope, signal },
        sendBlocked: () => channel.sendBlocked?.(),
        send: (text, turn) => channel.send(text, AbortSignal.any([signal, turn])),
      })
      send('refresh')
      signal.addEventListener('abort', () => {
        channels.delete(id)
        active.get(id)?.controller.abort()
        send('refresh')
      }, { once: true })
      return {
        received: messageId => store.received(id, messageId),
        refresh: () => send('refresh'),
        async receive(message) {
          // Wait for a local turn (including any pending approvals), then reserve synchronously.
          while (active.has(id)) {
            signal.throwIfAborted()
            await active.get(id)!.done
          }
          signal.throwIfAborted()
          if (!message.id || store.received(id, message.id)) return
          message.onAccept?.()
          const { project, provider, model, effort, mode } = chat(id)
          const text = !message.text && message.loadImages ? '[图片]' : message.text
          const { done } = start({ chat: id, project, provider, mode, model, effort, text }, { message })
          await done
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
      const { turn, done } = start({ ...input, chat: id }, {
        signal, origin: {
          runId: origin.runId, callIndex: origin.callIndex, attempt: origin.attempt,
          definitionId: origin.definitionId, workflowTitle: origin.workflowTitle,
          taskKey: input.taskKey, issue: input.issue, worktree: input.worktree,
        },
      })
      await done
      signal.throwIfAborted()
      if (turn.status !== 'completed') throw new Error(turn.error || 'Agent 轮次已中断')
      const text = turn.items.findLast(item => item.type === 'message')?.text ?? ''
      return { chat: turn.chat, turn: turn.id, text, reused: !!id }
    },
    register(value: AgentProvider) {
      const caller = ctx.kernel.applyingFiber('ctx.agents.register')
      if (!/^[a-z][a-z0-9_-]*$/.test(value.id) ||
          providers.has(value.id) || !value.modes.length ||
          (value.defaultChatMode !== undefined && !value.modes.some(m => m.id === value.defaultChatMode && !m.confirmation))) {
        throw new Error('Invalid agent registration: ' + value.id)
      }
      return caller.ctx.effect(() => {
        providers.set(value.id, { provider: value, owner: caller.name })
        send('refresh')
        return () => {
          providers.delete(value.id)
          stopTurns(value.id)
          send('refresh')
        }
      })
    },
  })
  ctx.effect(() => {
    archive()
    const sweep = setInterval(archive, 60_000)
    return () => {
      clearInterval(sweep)
      stopTurns()
    }
  })

  function post(path: string, handler: (data: Record<string, unknown>, id: string) => unknown) {
    ctx.server.route('POST', '/api/agent' + path, req => handler(body(req), req.params.id))
  }
  ctx.server.route('GET', '/api/agent/settings', () => store.tasks.settings())
  post('/settings', data => {
    const { archiveDays, concurrency } = data
    if (typeof archiveDays !== 'number' || !Number.isInteger(archiveDays) || archiveDays < 0 || archiveDays > 3650 ||
        typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      invalid('归档天数须为 0 至 3650 的整数，并发数须为 1 至 8 的整数')
    }
    store.tasks.configure(archiveDays, concurrency)
    archive()
    dispatchQueued(concurrency)
    send('refresh')
    return store.tasks.settings()
  })
  function summary(task: Task) {
    const job = active.get(task.chat)
    const waiting = job?.turn.id === task.turn && !!job.pending.size
    const canUndo = !!task.workspace?.merged && !task.undoOf && task.status === 'completed' &&
      (!task.undoStatus || task.undoStatus === 'failed' || task.undoStatus === 'interrupted')
    return { ...task, waiting, canUndo }
  }
  function taskById(id: string) {
    const task = store.tasks.get(id)
    if (!task) throw new HttpError(404, 'UNKNOWN_TASK', '找不到 Agent 任务')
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
    if (!task) throw new HttpError(404, 'UNKNOWN_TASK', '本次调用没有可打开的 Agent 会话')
    return openTask(task)
  })
  post('/tasks/:id/undo', (_, id) => {
    const task = taskById(id)
    const ws = task.workspace
    if (!summary(task).canUndo || !ws?.before || !ws.merged) {
      throw new HttpError(409, 'CANNOT_UNDO', '仅可撤回尚未撤回的已合并修复')
    }
    const original = store.chat(task.chat, true)!
    if (provider(original.provider).owner !== original.owner) invalid('Agent 插件已变化')
    const text = [
      '撤回修复 ' + (task.issue?.id || task.title),
      '只撤销这次修复的代码语义，保留之后的提交和其他功能。请检查原始差异和当前实现，运行相关测试并报告结果。',
      '原始差异请查看 git diff ' + ws.before + ' ' + ws.merged + '。',
    ].join('\n')
    const { turn } = start({ project: task.project, provider: original.provider, model: original.model,
      effort: original.effort, text }, { origin: { runId: task.runId, callIndex: task.callIndex, definitionId: task.definitionId,
      workflowTitle: task.workflowTitle, attempt: task.attempt, issue: task.issue, undoOf: task.turn, worktree: true } })
    return { chat: turn.chat, turn: turn.id, project: task.project }
  })
  function activity(id: string) {
    const job = active.get(id)
    return { running: !!job, queued: job?.turn.status === 'queued', waiting: !!job?.pending.size }
  }
  ctx.server.route('GET', '/api/agent', () => ({
    tasks: store.tasks.queue().map(summary),
    settings: store.tasks.settings(),
    commands,
    providers: Array.from(providers.values(), ({ provider: { id, name, modes, defaultChatMode } }) => ({ id, name, modes, defaultChatMode })),
    sources: projectSources(ctx),
    projects: store.projects(),
    chats: store.chats(false, canResume).map(row => ({ ...row, ...activity(row.id) })),
    channels: store.channels().map(row => {
      const channel = channels.get(row.id)
      return { ...row, ...activity(row.id), connected: !!channel, space: channel?.binding.space,
        sendBlocked: channel?.sendBlocked?.(), resumable: false }
    }),
  }))
  ctx.server.route('GET', '/api/agent/models/:provider', async req => {
    const entry = provider(req.params.provider)
    const id = req.query.get('channel')
    const binding = id && channels.get(id)?.binding
    if (id !== null && (!binding || chat(id).provider !== entry.provider.id)) invalid('请选择已连接的通讯会话')
    try {
      return await entry.provider.models(binding || undefined)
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
  post('/projects/:id/hide', (_, id) => {
    const value = project(id)
    for (const { binding } of channels.values()) if (binding.project === value.id) invalid('请先在 Apps 断开项目中的通讯应用')
    for (const { entry } of active.values()) if (entry.project === value.id) idle(entry.id)
    for (const key of verifying.keys()) if (key.startsWith(value.id + ':')) verifying.delete(key)
    store.hide(value.id)
    for (const [chat, grant] of grants) if (grant.project === value.id) grants.delete(chat)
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
  ctx.server.route('GET', '/api/agent/chats/:id/summary', req => store.chatSummary(chat(req.params.id).id))
  ctx.server.route('GET', '/api/agent/chats/:id', req => {
    const { id } = chat(req.params.id)
    const job = active.get(id)
    const tasks = new Map(store.tasks.forChat(id).map(task => [task.turn, summary(task)]))
    const turns = store.history(id).map(t => ({ ...t, ...(job && t.id === job.turn.id ? job.turn : {}), task: tasks.get(t.id) }))
    return { turns, requests: requests(job) }
  })
  ctx.server.route('GET', '/api/agent/archive', () => store.chats(true))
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
  post('/chats/:id/edit', (data, id) => {
    const entry = chat(id)
    idle(entry.id)
    if (entry.channel) invalid('通讯会话由对应应用管理，不能改名或归档')
    store.edit(entry.id, data.archive ? entry.title : string(data.title, 100), data.archive === true)
    if (data.archive === true) grants.delete(entry.id)
    send('refresh')
    return { ok: true }
  })
  post('/chats/:id/interrupt', (data, id) => {
    const job = active.get(id)
    if (job && job.turn.id === data.turn) job.controller.abort()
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
    const stored = { text: input.text, images: input.images, to: direct ? entry.channel : undefined,
      localOnly: blocked ? true : undefined }
    return enqueue(entry, stored, { ...options, notify: deliver }, execute)

    async function invoke(prompt: Prompt, sink: TurnSink, turn: Turn) {
      const { signal } = sink
      signal.throwIfAborted()
      if (!agent.supportsMcp || ordinaryProject) return agent.run(prompt, sink)
      const tools = [
        ...runtimeTools(ctx, () => turn.status === 'running' && !signal.aborted),
        ...(!origin && !channel ? managementTools(ctx, input, sink, agent.reviewsMcpTool) : []),
      ]
      if (!tools.length) return agent.run(prompt, sink)
      return withRuntimeMcp(tools, signal, mcp => agent.run({ ...prompt, mcp }, sink))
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
      // Resolve mutable context when the job gets its slot, not when it queues.
      const current = entry.project ? project(entry.project) : undefined
      if (current && origin?.issue) checkBinding(current, origin.issue)
      const bindings = Object.entries(current?.bindings ?? {}).map(([app, p]) => ({ app, key: p.key }))
      if (agent.history === 'messages') input.history = store.messages(entry.id)
      let text = channel || ordinaryProject ? input.text : expandCommand(input.text, dataDir)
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
          signal.throwIfAborted()
          const hint = error instanceof HttpError ? error.message : '无法读取图片，请重新发送。'
          if (deliver) await deliver(hint, signal).catch(() => {})
          throw new Error(hint)
        }
      }
      if (bindings.length) text = '项目绑定 ' + JSON.stringify(bindings) + '\n\n' + text
      const prompt = { ...input, text, channel: channel?.binding }
      if (!origin?.worktree) {
        try { await invoke(prompt, sink, turn) }
        catch (error) {
          if (message && deliver && !signal.aborted) {
            const hint = input.images.length ? 'Agent 未能处理图片，请在 Flowx 检查所选模型是否支持图片。'
              : 'Agent 未能完成回复，请在 Flowx 检查连接和会话。'
            await deliver(hint, signal).catch(() => {})
          }
          throw error
        }
        if (!deliver) return
        signal.throwIfAborted()
        const items = turn.items
        const answer = items.findLast(i => i.type === 'message' && i.phase === 'final_answer')
          ?? items.findLast(i => i.type === 'message' && !i.phase)
        return deliverText(answer?.text?.trim() || 'Agent 本轮没有文字回复。')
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
      await invoke({ ...prompt, cwd: ws.path, text: instruction + '\n\n' + prompt.text }, sink, turn)
      await review(input.cwd, ws, sink, record, !!original)
    }
  }

  function start(data: Record<string, unknown>, options: TurnOptions = {}) {
    let { origin } = options
    const { direct, message } = options
    const existing = data.chat ? chat(string(data.chat)) : undefined
    if ((direct || message) && !existing?.channel) invalid('请选择已连接的通讯应用会话')
    if (existing) idle(existing.id)
    if (existing?.channel && !channels.has(existing.id)) invalid('此会话已断开，请在 Apps 重新连接')
    const unbound = (origin || existing?.project === '') && (data.project === undefined || data.project === '')
    const value = unbound ? undefined : project(string(data.project))
    const projectId = value?.id ?? ''
    if (!value && (origin?.issue || origin?.worktree)) invalid('关联事项或使用独立 worktree 需要选择本地项目')
    const { provider: agent, owner } = provider(string(data.provider))
    if (existing && (existing.project !== projectId || existing.provider !== agent.id || existing.owner !== owner)) {
      invalid('不能跨项目或插件续聊')
    }
    if (origin && existing && !canResume(existing)) {
      invalid('此会话没有可复用的独立 Agent 上下文，请新建会话')
    }
    const previous = existing && !existing.channel ? store.tasks.latest(existing.id) : undefined
    if (previous?.worktree) {
      // Opening an archived repair must never silently switch writes to the original checkout.
      if (!origin) origin = { definitionId: previous.definitionId, workflowTitle: previous.workflowTitle,
        runId: previous.runId, callIndex: previous.callIndex, attempt: previous.attempt, issue: previous.issue, worktree: true, followup: true }
      else if (!origin.worktree) invalid('独立 worktree 会话续聊时需继续启用 worktree')
    }
    if (value && origin?.issue) checkBinding(value, origin.issue)
    if (origin?.worktree && existing && agent.history !== 'messages') invalid('此提供者不支持在新 worktree 中恢复消息')
    const text = string(data.text, 200000)
    const images = data.images ?? []
    checkImages(images)
    if (direct && images.length) invalid('直发仅支持文本')
    const defaultMode = origin ? agent.modes[0].id : agent.defaultChatMode ?? agent.modes[0].id
    const mode = data.mode ? string(data.mode) : existing?.channel ? existing.mode : defaultMode
    if (existing?.channel && mode !== existing.mode) invalid('通讯应用的专属会话不允许更改权限')
    const permission = agent.modes.find(m => m.id === mode)
    if (!permission) invalid('无效的权限模式')
    if (origin && permission.confirmation) invalid('此权限模式需要在 Agent 页面手动确认')
    const entry: Chat = {
      id: existing?.id ?? randomUUID(), project: projectId, provider: agent.id, owner, channel: existing?.channel,
      title: existing?.title ?? inputTitle(text), updated: Date.now(), mode,
      model: direct ? existing?.model : data.model ? string(data.model) : undefined,
      effort: direct ? existing?.effort : data.effort ? string(data.effort) : undefined,
    }
    const cwd = value?.cwd ?? join(directory(dataDir), 'agent-workspaces', entry.id)
    if (!value) mkdirSync(cwd, { recursive: true })
    if (directory(cwd) !== cwd) invalid('项目路径已变更，请重新添加目录')
    if (existing?.mode !== mode) grants.delete(entry.id)
    return run(entry, agent, { ...options, origin }, {
      session: agent.history === 'messages' ? undefined : existing?.session ?? undefined,
      cwd, text, images, mode, model: entry.model, effort: entry.effort,
    })
  }

  post('/turns', data => {
    const { turn } = start(data, { direct: data.direct === true })
    return { chat: turn.chat, turn: turn.id }
  })
}
