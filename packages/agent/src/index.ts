import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { projectSources, type ProjectService } from '@flowx/projects'
import { HttpError, openSse, type FlowxRequest, type SseStream } from '@flowx/server'
import { agentStore, directory, type Chat, type Turn } from './store.ts'
import { commands, expandCommand, runtimeTools } from './context.ts'
import { managementTools } from './management.ts'
import { withRuntimeMcp } from './mcp.ts'
import type { AgentProvider, AgentsService, Answer, Approval, Prompt, SessionQuery, TurnSink, WorkflowOrigin } from './provider.ts'
export type * from './provider.ts'

export const inject = ['server']

type Request = Omit<Approval, 'session'> & { id: string; sessionHint?: string }
interface Active {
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
  function sessions(query: SessionQuery) {
    project(query.project)
    const { owner, provider: agent } = provider(query.provider)
    return store.sessions(query, owner, agent.history === 'messages').map(item => ({ ...item, running: active.has(item.chat) }))
  }
  ctx.provide<AgentsService>('agents', {
    sessions,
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
        runId: origin.runId, callIndex: origin.callIndex, taskKey: input.taskKey,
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
    const timer = setInterval(() => { for (const stream of streams) stream.comment('keepalive') }, 20000)
    return () => {
      clearInterval(timer)
      for (const stream of streams) stream.close()
      for (const job of active.values()) {
        job.controller.abort()
        job.finish()
      }
    }
  })

  ctx.server.route('GET', '/api/agent', () => ({
    commands,
    providers: Array.from(providers.values(), ({ provider: { id, name, modes } }) => ({ id, name, modes })),
    sources: projectSources(ctx),
    projects: store.projects(),
    chats: store.chats(false, canResume).map(row => {
      const job = active.get(String(row.id))
      return { ...row, running: !!job, waiting: !!job?.pending.size }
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
    try {
      return await entry.provider.models()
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
    const turns = store.history(id).map(t => job && t.id === job.turn.id ? { ...t, ...job.turn } : t)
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

  function run(entry: Chat, input: Prompt, agent: AgentProvider, bindings: string, origin?: WorkflowOrigin) {
    const done = Promise.withResolvers<void>()
    const turn: Turn = { id: randomUUID(), chat: entry.id, status: 'running', items: [] }
    const controller = new AbortController()
    store.start(entry, turn, { text: input.text, images: input.images }, origin)
    let timer: NodeJS.Timeout | undefined
    function flush() {
      clearTimeout(timer)
      timer = undefined
      store.save(turn)
      send('turn', { turn, requests: requests(job) })
    }
    const job: Active = {
      turn, controller, pending: new Map(),
      finish(error) {
        if (turn.status !== 'running') return
        turn.status = controller.signal.aborted ? 'interrupted' : error ? 'failed' : 'completed'
        if (turn.status === 'failed') turn.error = error
        for (const q of job.pending.values()) q.reply({ accept: false, answers: {} })
        active.delete(entry.id)
        flush()
        done.resolve()
        send('refresh')
      },
    }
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
          const grant = !value.questions && session?.key && session.hint ? session : undefined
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
          flush()
          send('refresh')
        })
      },
    }
    const execute = async () => {
      controller.signal.throwIfAborted()
      const prompt = { ...input, text: bindings + expandCommand(input.text, dataDir) }
      if (!agent.supportsMcp) return agent.run(prompt, sink)
      const tools = [
        ...runtimeTools(ctx, () => turn.status === 'running' && !controller.signal.aborted),
        ...(!origin ? managementTools(ctx, input, sink) : []),
      ]
      if (!tools.length) return agent.run(prompt, sink)
      return withRuntimeMcp(tools, controller.signal, mcp => agent.run({ ...prompt, mcp }, sink))
    }
    void Promise.resolve().then(execute)
      .then(() => job.finish(), e => job.finish(e?.message || 'Agent 连接异常'))
    return { turn, controller, done: done.promise }
  }

  function start(data: Record<string, unknown>, origin?: WorkflowOrigin) {
    const existing = data.chat ? chat(string(data.chat)) : undefined
    if (existing) idle(existing.id)
    const value = project(string(data.project))
    const { provider: agent, owner } = provider(string(data.provider))
    if (existing && (existing.project !== value.id || existing.provider !== agent.id || existing.owner !== owner)) {
      invalid('不能跨项目或插件续聊')
    }
    if (origin && existing && !canResume(existing)) {
      invalid('此会话没有可复用的独立 Agent 上下文，请新建会话')
    }
    const text = string(data.text, 200000)
    const images = data.images ?? []
    if (!Array.isArray(images) || images.length > 6 || images.some(s =>
      typeof s !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/.test(s))) invalid('图片格式不正确或超过 6 张')
    const mode = data.mode ? string(data.mode) : agent.modes[0].id
    const permission = agent.modes.find(m => m.id === mode)
    if (!permission) invalid('无效的权限模式')
    if (origin && permission.confirmation) invalid('此权限模式需要在 Agent 页面手动确认')
    const entry: Chat = {
      id: existing?.id ?? randomUUID(), project: value.id, provider: agent.id, owner,
      title: existing?.title ?? text.split('\n')[0].slice(0, 64), updated: Date.now(), mode,
      model: data.model ? string(data.model) : undefined, effort: data.effort ? string(data.effort) : undefined,
    }
    if (directory(value.cwd) !== value.cwd) invalid('项目路径已变更，请重新添加目录')
    if (existing?.mode !== mode) grants.delete(entry.id)
    const bindings = Object.entries(value.bindings).map(([app, p]) => ({ app, key: p.key }))
    const context = bindings.length ? '项目绑定 ' + JSON.stringify(bindings) + '\n\n' : ''
    return run(entry, {
      ...(agent.history === 'messages'
        ? { history: existing ? store.messages(existing.id) : [] }
        : { session: existing?.session ?? undefined }),
      cwd: value.cwd, text, images,
      mode, model: entry.model, effort: entry.effort,
    }, agent, context, origin)
  }

  ctx.server.route('POST', '/api/agent/turns', req => {
    const { turn } = start(body(req))
    return { chat: turn.chat, turn: turn.id }
  })
}
