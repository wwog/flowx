import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { projectSources, type ProjectService } from '@flowx/projects'
import { HttpError, openSse, type FlowxRequest, type SseStream } from '@flowx/server'
import { agentStore, directory, type Chat, type Turn } from './store.ts'
import { commands, expandCommand, runtimeTools } from './context.ts'
import { managementTools } from './management.ts'
import { withRuntimeMcp } from './mcp.ts'
import type { AgentChannel, AgentProvider, AgentsService, Answer, Approval, ChannelBinding, ChannelMessage, Prompt, SessionQuery, TurnSink, IssueLink } from './provider.ts'
import { checkBinding, issueKey, type TaskOrigin, type Task } from './tasks.ts'
import { prepare, review } from './worktree.ts'
export type * from './provider.ts'

export const inject = ['server']

type Request = Omit<Approval, 'session'> & { id: string; sessionHint?: string }
type ChannelAction = { message: ChannelMessage } | { direct: true }
interface Active {
  project: string
  done: Promise<void>
  origin?: TaskOrigin
  launch(): void
  turn: Turn
  controller: AbortController
  pending: Map<string, { request: Request; reply(answer: Answer): void }>
  finish(error?: string): void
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
  const streams = new Set<SseStream>()
  const active = new Map<string, Active>()
  const channels = new Map<string, AgentChannel & { binding: ChannelBinding }>()
  // Providers can start a fresh process per turn. Keep grants local to this live chat.
  const grants = new Map<string, { provider: string; project: string; keys: Set<string> }>()
  const verifying = new Map<string, symbol>()
  function source(id: string) {
    const service = ctx.get<ProjectService>('projects:' + id)
    if (!service) throw new HttpError(409, 'NO_APPS', '请启用 Apps 插件')
    return service
  }
  function project(id: string) {
    const value = store.projects().find(p => p.id === id)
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
  function send(event: string, data: unknown = {}) {
    for (const stream of streams) stream.send(event, data)
  }
  function requests(job?: Active) {
    return job ? Array.from(job.pending.values(), p => p.request) : []
  }
  function archive() {
    const ids = store.tasks.archive()
    for (const id of ids) grants.delete(id)
    if (ids.length) send('refresh')
  }
  // Map insertion order is the per-project FIFO. Direct project writes need exclusive access.
  function dispatch() {
    const limit = store.tasks.settings().concurrency
    const slots = new Map<string, { count: number; blocked: boolean; issues: Set<string> }>()
    for (const job of active.values()) {
      if (!job.origin || job.controller.signal.aborted && job.turn.status === 'queued') continue
      const slot = slots.get(job.project) ?? { count: 0, blocked: false, issues: new Set<string>() }
      slots.set(job.project, slot)
      const key = job.origin.issue && issueKey(job.origin.issue)
      if (job.turn.status === 'queued') {
        if (slot.blocked || slot.count >= limit || !job.origin.worktree && slot.count || key && slot.issues.has(key)) {
          slot.blocked = true
          continue
        }
        job.launch()
      }
      slot.count++
      if (!job.origin.worktree) slot.blocked = true
      if (key) slot.issues.add(key)
    }
  }
  function sessions(query: SessionQuery) {
    project(query.project)
    const { owner, provider: agent } = provider(query.provider)
    return store.sessions(query, owner, agent.history === 'messages').map(item => ({ ...item, running: active.has(item.chat) }))
  }
  ctx.provide<AgentsService>('agents', {
    sessions,
    channelProjects: () => store.projects().map(({ id, name, cwd }) => ({ id, name, cwd })),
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
      channels.set(id, {
        binding: { name: entry.channel, chat: id, project: entry.project, space: channel.space,
          spaceOwner: channel.spaceOwner, signal },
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
          const { done } = start({ chat: id, project, provider, mode, model, effort, text }, undefined, { message })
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
      const { turn, controller, done } = start({ ...input, chat: id }, {
        runId: origin.runId, callIndex: origin.callIndex, attempt: origin.attempt,
        definitionId: origin.definitionId, workflowTitle: origin.workflowTitle,
        taskKey: input.taskKey, issue: input.issue, worktree: input.worktree,
      })
      const stop = () => controller.abort()
      signal.addEventListener('abort', stop, { once: true })
      try {
        await done
        signal.throwIfAborted()
        if (turn.status !== 'completed') throw new Error(turn.error || 'Agent 轮次已中断')
        const text = turn.items.findLast(item => item.type === 'message')?.text ?? ''
        return { chat: turn.chat, turn: turn.id, text, reused: !!id }
      } finally {
        signal.removeEventListener('abort', stop)
      }
    },
    register(value: AgentProvider) {
      const caller = ctx.kernel.currentFiber
      if (caller?.state !== 'applying' || !/^[a-z][a-z0-9_-]*$/.test(value.id) ||
          providers.has(value.id) || !value.modes.length) throw new Error('Invalid agent registration: ' + value.id)
      return caller.ctx.effect(() => {
        providers.set(value.id, { provider: value, owner: caller.name })
        send('refresh')
        return () => {
          providers.delete(value.id)
          for (const [id, grant] of grants) if (grant.provider === value.id) grants.delete(id)
          for (const [id, job] of active) {
            if (chat(id).provider === value.id) {
              job.controller.abort()
              job.finish()
            }
          }
          send('refresh')
        }
      })
    },
  })
  ctx.effect(() => {
    archive()
    const sweep = setInterval(archive, 60_000)
    const timer = setInterval(() => { for (const stream of streams) stream.comment('keepalive') }, 20000)
    return () => {
      clearInterval(sweep)
      clearInterval(timer)
      for (const stream of streams) stream.close()
      for (const job of active.values()) {
        job.controller.abort()
        job.finish()
      }
    }
  })

  ctx.server.route('GET', '/api/agent/settings', () => store.tasks.settings())
  ctx.server.route('POST', '/api/agent/settings', req => {
    const { archiveDays, concurrency } = body(req)
    if (typeof archiveDays !== 'number' || !Number.isInteger(archiveDays) || archiveDays < 0 || archiveDays > 3650 ||
        typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      invalid('归档天数须为 0 至 3650 的整数，并发数须为 1 至 8 的整数')
    }
    store.tasks.configure(archiveDays, concurrency)
    archive()
    dispatch()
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
  ctx.server.route('POST', '/api/agent/tasks/issue', req => {
    const data = body(req)
    if (data.app !== 'jira' && data.app !== 'tapd') invalid('请选择事项来源')
    const issue: IssueLink = { app: data.app, site: data.site ? string(data.site, 8192) : '',
      project: string(data.project), id: string(data.id), kind: data.kind ? string(data.kind) : '' }
    return store.tasks.forIssue(issue).map(summary)
  })
  function openTask(task: Task) {
    if (store.restore(task.chat)) send('refresh')
    return { project: task.project, chat: task.chat, turn: task.turn }
  }
  ctx.server.route('POST', '/api/agent/tasks/:id/open', req => {
    body(req)
    return openTask(taskById(req.params.id))
  })
  ctx.server.route('POST', '/api/agent/tasks/step', req => {
    const { runId, callIndex, attempt } = body(req)
    if (typeof callIndex !== 'number' || typeof attempt !== 'number' ||
        !Number.isSafeInteger(callIndex) || !Number.isSafeInteger(attempt)) invalid('无效的步骤或尝试次数')
    const task = store.tasks.step(string(runId, 1024), callIndex, attempt)
    if (!task) throw new HttpError(404, 'UNKNOWN_TASK', '本次调用没有可打开的 Agent 会话')
    return openTask(task)
  })
  ctx.server.route('POST', '/api/agent/tasks/:id/undo', req => {
    body(req)
    const task = taskById(req.params.id)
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
      effort: original.effort, text }, { runId: task.runId, callIndex: task.callIndex, definitionId: task.definitionId,
      workflowTitle: task.workflowTitle, attempt: task.attempt, issue: task.issue, undoOf: task.turn, worktree: true })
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
    providers: Array.from(providers.values(), ({ provider: { id, name, modes } }) => ({ id, name, modes })),
    sources: projectSources(ctx),
    projects: store.projects(),
    chats: store.chats(false, canResume).map(row => ({ ...row, ...activity(row.id) })),
    channels: store.channels().map(row => {
      const channel = channels.get(row.id)
      return { ...row, ...activity(row.id), connected: !!channel, space: channel?.binding.space,
        sendBlocked: channel?.sendBlocked?.(), resumable: false }
    }),
  }))
  ctx.server.route('GET', '/api/agent/events', req => {
    const stream = openSse(req)
    streams.add(stream)
    stream.onClose(() => streams.delete(stream))
    stream.send('hello', {})
  })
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
  ctx.server.route('POST', '/api/agent/projects', req => {
    const id = store.add(string(body(req).cwd, 4096))
    send('refresh')
    return { id }
  })
  ctx.server.route('POST', '/api/agent/projects/:id/hide', req => {
    body(req)
    const value = project(req.params.id)
    for (const id of channels.keys()) if (chat(id).project === value.id) invalid('请先在 Apps 断开项目中的通讯应用')
    for (const id of active.keys()) if (chat(id).project === value.id) idle(id)
    for (const key of verifying.keys()) if (key.startsWith(value.id + ':')) verifying.delete(key)
    store.hide(value.id)
    for (const [id, grant] of grants) if (grant.project === value.id) grants.delete(id)
    send('refresh')
    return { ok: true }
  })
  ctx.server.route('POST', '/api/agent/projects/:id/binding', async req => {
    const data = body(req)
    const app = string(data.app)
    if (!/^[a-z][a-z0-9_-]*$/.test(app)) invalid('无效应用')
    const id = project(req.params.id).id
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
  ctx.server.route('POST', '/api/agent/projects/:id/issue', req => {
    const data = body(req)
    const app = string(data.app)
    const bindings = project(req.params.id).bindings
    if (!Object.hasOwn(bindings, app)) invalid('请先绑定项目')
    return source(app).issue( bindings[app], string(data.id))
  })
  ctx.server.route('GET', '/api/agent/chats/:id', req => {
    const { id } = chat(req.params.id)
    const job = active.get(id)
    const tasks = new Map(store.tasks.forChat(id).map(task => [task.turn, summary(task)]))
    const turns = store.history(id).map(t => ({ ...t, ...(job && t.id === job.turn.id ? job.turn : {}), task: tasks.get(t.id) }))
    return { turns, requests: requests(job) }
  })
  ctx.server.route('GET', '/api/agent/archive', () => store.chats(true))
  ctx.server.route('POST', '/api/agent/chats/:id/restore', req => {
    body(req)
    if (!store.restore(req.params.id)) throw new HttpError(404, 'UNKNOWN_CHAT', '未找到已归档的对话')
    send('refresh')
    return { ok: true }
  })
  ctx.server.route('POST', '/api/agent/chats/:id/edit', req => {
    const data = body(req)
    const entry = chat(req.params.id)
    idle(entry.id)
    if (entry.channel) invalid('通讯会话由对应应用管理，不能改名或归档')
    store.edit(entry.id, data.archive ? entry.title : string(data.title, 100), data.archive === true)
    if (data.archive === true) grants.delete(entry.id)
    send('refresh')
    return { ok: true }
  })
  ctx.server.route('POST', '/api/agent/chats/:id/interrupt', req => {
    const data = body(req)
    const job = active.get(req.params.id)
    if (job && job.turn.id === data.turn) job.controller.abort()
    return { ok: true }
  })
  ctx.server.route('POST', '/api/agent/chats/:id/reply', req => {
    const data = body(req)
    const question = active.get(req.params.id)?.pending.get(string(data.request))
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

  function run(entry: Chat, input: Prompt, agent: AgentProvider, bindings: string, origin?: TaskOrigin, action?: ChannelAction) {
    const done = Promise.withResolvers<void>()
    const channel = channels.get(entry.id)
    const ordinaryProject = !origin && !channel && input.cwd !== store.selfCwd
    const message = action && 'message' in action ? action.message : undefined
    const direct = action && 'direct' in action
    const blocked = channel?.sendBlocked?.()
    if (direct && blocked) throw new HttpError(409, 'CHANNEL_NOT_READY', blocked)
    const deliver = !blocked && channel?.send
    const deliveryError = (error: unknown) => error instanceof HttpError ? error.message
      : '无法确认' + entry.channel + '是否收到消息，请先核对收件情况再重试。'
    const turn: Turn = { id: randomUUID(), chat: entry.id, status: origin ? 'queued' : 'running', items: [] }
    const controller = new AbortController()
    store.start(entry, turn, { text: input.text, images: input.images, to: direct ? entry.channel : undefined,
      localOnly: blocked ? true : undefined }, origin, message?.id)
    let timer: NodeJS.Timeout | undefined
    function flush() {
      clearTimeout(timer)
      timer = undefined
      store.save(turn)
      send('turn', { turn, requests: requests(job) })
    }
    const job: Active = {
      turn, controller, pending: new Map(), project: entry.project, origin, done: done.promise,
      launch() {
        if (turn.status === 'queued') {
          turn.status = 'running'
          flush()
          send('refresh')
        }
        void Promise.resolve().then(execute)
          .then(() => job.finish(), e => job.finish(e?.message || 'Agent 连接异常'))
      },
      finish(error) {
        if (turn.status !== 'running' && turn.status !== 'queued') return
        turn.status = controller.signal.aborted ? 'interrupted' : error ? 'failed' : 'completed'
        if (turn.status === 'failed') turn.error = error
        for (const q of job.pending.values()) q.reply({ accept: false, answers: {} })
        active.delete(entry.id)
        flush()
        done.resolve()
        send('refresh')
        if (origin && active.size) dispatch()
      },
    }
    controller.signal.addEventListener('abort', () => {
      if (turn.status === 'queued') job.finish()
    }, { once: true })
    active.set(entry.id, job)
    send('refresh', { started: entry.id })
    const sink: TurnSink = {
      signal: controller.signal,
      session(id) {
        if (turn.status === 'running') store.session(entry.id, id)
      },
      item(item) {
        if (turn.status !== 'running') return
        const i = turn.items.findIndex(v => v.id === item.id)
        if (i < 0) turn.items.push(item)
        else turn.items[i] = item
        timer ??= setTimeout(flush, 80)
      },
      ask({ session, ...value }, signal) {
        return new Promise(resolve => {
          const id = randomUUID()
          const grant = !channel && !value.questions && session?.key && session.hint ? session : undefined
          const decline = () => reply({ accept: false, answers: {} })
          function reply(answer: Answer) {
            signal.removeEventListener('abort', decline)
            controller.signal.removeEventListener('abort', decline)
            if (job.pending.delete(id) && turn.status === 'running') {
              if (grant && answer.accept && answer.scope === 'session') {
                const saved = grants.get(entry.id) ?? { provider: agent.id, project: entry.project, keys: new Set<string>() }
                saved.keys.add(grant.key)
                grants.set(entry.id, saved)
              }
              flush()
              send('refresh')
            }
            resolve(answer)
          }
          if (signal.aborted || controller.signal.aborted || turn.status !== 'running') return decline()
          if (grant && grants.get(entry.id)?.keys.has(grant.key)) {
            return resolve({ accept: true, scope: 'session', answers: {} })
          }
          signal.addEventListener('abort', decline)
          controller.signal.addEventListener('abort', decline)
          job.pending.set(id, { request: { ...value, id, sessionHint: grant?.hint }, reply })
          if (message && deliver) void deliver('需要你在 Flowx 的 Agent 会话中确认，请回到电脑处理。', controller.signal).catch(() => {})
          flush()
          send('refresh')
        })
      },
    }
    const invoke = async (prompt: Prompt) => {
      controller.signal.throwIfAborted()
      if (!agent.supportsMcp || ordinaryProject) return agent.run(prompt, sink)
      const tools = [
        ...runtimeTools(ctx, () => turn.status === 'running' && !controller.signal.aborted),
        ...(!origin && !channel ? managementTools(ctx, input, sink) : []),
      ]
      if (!tools.length) return agent.run(prompt, sink)
      return withRuntimeMcp(tools, controller.signal, mcp => agent.run({ ...prompt, mcp }, sink))
    }
    async function execute() {
      controller.signal.throwIfAborted()
      if (origin?.issue) checkBinding(project(entry.project), origin.issue)
      let text = channel || ordinaryProject ? input.text : expandCommand(input.text, dataDir)
      if (message?.loadImages) {
        try {
          const images = await message.loadImages(controller.signal)
          controller.signal.throwIfAborted()
          checkImages(images)
          if (!images.length) throw new Error('Missing image')
          store.attachImages(turn.id, images)
          input.images = images
          if (!message.text) text = '请结合当前对话，简要说明图片内容。'
          send('refresh', { started: entry.id })
        } catch (error) {
          controller.signal.throwIfAborted()
          const hint = error instanceof HttpError ? error.message : '无法读取图片，请重新发送。'
          if (deliver) await deliver(hint, controller.signal).catch(() => {})
          throw new Error(hint)
        }
      }
      const prompt = { ...input, text: bindings + text, channel: channel?.binding }
      if (deliver) {
        if (direct) {
          try {
            await deliver(input.text, controller.signal)
          } catch (error) {
            throw new Error(deliveryError(error))
          }
          return
        }
        try {
          await invoke(prompt)
        } catch (error) {
          if (message && !controller.signal.aborted) {
            const hint = input.images.length ? 'Agent 未能处理图片，请在 Flowx 检查所选模型是否支持图片。'
              : 'Agent 未能完成回复，请在 Flowx 检查连接和会话。'
            await deliver(hint, controller.signal).catch(() => {})
          }
          throw error
        }
        controller.signal.throwIfAborted()
        const answer = turn.items.findLast(i => i.type === 'message' && i.phase === 'final_answer')
          ?? turn.items.findLast(i => i.type === 'message' && !i.phase)
        try {
          await deliver(answer?.text?.trim() || 'Agent 本轮没有文字回复。', controller.signal)
        } catch (error) {
          // Keep the completed Agent context. An uncertain external send must not repeat the turn.
          turn.error = deliveryError(error)
        }
        return
      }
      if (!origin?.worktree) return invoke(prompt)
      const original = origin.undoOf ? taskById(origin.undoOf).workspace : undefined
      const ws = await prepare(input.cwd, original)
      function record() {
        if (turn.status !== 'running') return
        store.tasks.record(turn.id, ws)
        send('refresh')
      }
      record()
      const instruction = '请仅在当前独立 worktree 内编辑和测试。不要提交、切换分支、合并、推送或修改其他工作区。由 Flowx 审核并合并。'
      await invoke({ ...prompt, cwd: ws.path, text: instruction + '\n\n' + prompt.text })
      await review(input.cwd, ws, sink, record, !!original)
    }
    if (origin) dispatch()
    else job.launch()
    return { turn, controller, done: done.promise }
  }

  function start(data: Record<string, unknown>, origin?: TaskOrigin, action?: ChannelAction) {
    const existing = data.chat ? chat(string(data.chat)) : undefined
    if (action && !existing?.channel) invalid('请选择已连接的通讯应用会话')
    if (existing) idle(existing.id)
    if (existing?.channel && !channels.has(existing.id)) invalid('此会话已断开，请在 Apps 重新连接')
    const value = project(string(data.project))
    const { provider: agent, owner } = provider(string(data.provider))
    if (existing && (existing.project !== value.id || existing.provider !== agent.id || existing.owner !== owner)) {
      invalid('不能跨项目或插件续聊')
    }
    if (origin && existing && !canResume(existing)) {
      invalid('此会话没有可复用的独立 Agent 上下文，请新建会话')
    }
    const previous = existing && store.tasks.forChat(existing.id)[0]
    if (previous?.worktree) {
      // Opening an archived repair must never silently switch writes to the original checkout.
      if (!origin) origin = { definitionId: previous.definitionId, workflowTitle: previous.workflowTitle,
        runId: previous.runId, callIndex: previous.callIndex, attempt: previous.attempt, issue: previous.issue, worktree: true, followup: true }
      else if (!origin.worktree) invalid('独立 worktree 会话续聊时需继续启用 worktree')
    }
    if (origin?.issue) checkBinding(value, origin.issue)
    if (origin?.worktree && existing && agent.history !== 'messages') invalid('此提供者不支持在新 worktree 中恢复消息')
    const text = string(data.text, 200000)
    const images = data.images ?? []
    checkImages(images)
    const direct = action && 'direct' in action
    if (direct && images.length) invalid('直发仅支持文本')
    const mode = data.mode ? string(data.mode) : existing?.channel ? existing.mode : agent.modes[0].id
    if (existing?.channel && mode !== existing.mode) invalid('通讯应用的专属会话不允许更改权限')
    const permission = agent.modes.find(m => m.id === mode)
    if (!permission) invalid('无效的权限模式')
    if (origin && permission.confirmation) invalid('此权限模式需要在 Agent 页面手动确认')
    const entry: Chat = {
      id: existing?.id ?? randomUUID(), project: value.id, provider: agent.id, owner, channel: existing?.channel,
      title: existing?.title ?? text.split('\n')[0].slice(0, 64), updated: Date.now(), mode,
      model: direct ? existing?.model : data.model ? string(data.model) : undefined,
      effort: direct ? existing?.effort : data.effort ? string(data.effort) : undefined,
    }
    if (directory(value.cwd) !== value.cwd) invalid('项目路径已变更，请重新添加目录')
    if (existing?.mode !== mode) grants.delete(entry.id)
    const bindings = Object.entries(value.bindings).map(([app, p]) => ({ app, key: p.key }))
    const context = bindings.length ? '项目绑定 ' + JSON.stringify(bindings) + '\n\n' : ''
    return run(entry, {
      ...(agent.history === 'messages'
        ? { history: existing && !direct ? store.messages(existing.id) : [] }
        : { session: existing?.session ?? undefined }),
      cwd: value.cwd, text, images,
      mode, model: entry.model, effort: entry.effort,
    }, agent, context, origin, action)
  }

  ctx.server.route('POST', '/api/agent/turns', req => {
    const data = body(req)
    const { turn } = start(data, undefined, data.direct === true ? { direct: true } : undefined)
    return { chat: turn.chat, turn: turn.id }
  })
}
