import type { Context } from '@flowx/kernel'
import type { AppsService, Connector } from '@flowx/apps'
import type { ChannelBinding, Model, Prompt, TurnSink } from '@flowx/agent'
import { connect, type Connection, type Event, type Payload } from './rpc.ts'
import { reverse, transcript } from './events.ts'
import { subscription } from './subscription.ts'
import { channelHome, channelModels, channelProject, type ChannelOptions } from './channel.ts'
import { privateServer } from './login.ts'

export const inject = ['agents']

const appId = 'codex'

async function checkAccount(rpc: Connection) {
  await rpc.ready
  const account = await rpc.call('account/read').catch(() => {
    throw new Error('无法检查本机 Codex 登录状态，请在 Apps 中重新检测 ChatGPT-Codex')
  })
  if (account.requiresOpenaiAuth && !account.account) {
    throw new Error('本机 Codex 尚未登录，请在 Codex 中登录后到 Apps 重新连接 ChatGPT-Codex')
  }
  return account.account
}

async function models(rpc: Connection) {
  await checkAccount(rpc)
  const catalog: Payload[] = []
  let cursor: string | undefined
  do {
    const page = await rpc.call('model/list', { cursor }).catch(() => {
      throw new Error('无法读取 Codex 模型，请检查本机 Codex 后重试')
    })
    catalog.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  const available = catalog.filter(m => !m.hidden).map((m): Model => ({
    id: m.model, name: m.displayName || m.model, default: m.isDefault,
    efforts: m.supportedReasoningEfforts.map((e: Payload) => e.reasoningEffort),
    defaultEffort: m.defaultReasoningEffort, images: m.inputModalities?.includes('image') ?? true,
  }))
  if (!available.length) throw new Error('本机 Codex 没有可用模型，请检查账号和模型配置')
  return available
}

async function run(rpc: Connection, input: Prompt, sink: TurnSink, ctx: Context, options: ChannelOptions) {
  const { signal } = sink
  const done = Promise.withResolvers<Payload | Error>()
  const approvals = new Map<string | number, AbortController>()
  const { record, items } = transcript(sink, input.mcp)
  let threadId: string | undefined
  let turnId: string | undefined
  let timeout: NodeJS.Timeout | undefined
  function stop() {
    clearTimeout(timeout)
    if (!threadId) return rpc.close()
    timeout = setTimeout(() => rpc.close(), 5000)
    if (turnId) {
      void rpc.call('turn/interrupt', { threadId, turnId }).catch(() => rpc.close())
    }
  }
  const queued: Event[] = []
  function receive(event: Event) {
    const { id, method, params: p } = event
    if (!threadId || p?.threadId !== threadId) {
      if (id != null) rpc.unsupported(id)
      return
    }
    if (!turnId) {
      queued.push(event)
      return
    }
    if (p.turnId != null && p.turnId !== turnId) {
      if (id != null) rpc.unsupported(id)
      return
    }
    if (id != null) {
      const controller = new AbortController()
      approvals.set(id, controller)
      void reverse(event, sink, controller.signal, items.get(p.itemId)).then(result => {
        if (controller.signal.aborted) return
        approvals.delete(id)
        if (result) rpc.write({ id, result })
        else rpc.unsupported(id)
      }).catch(() => rpc.close(new Error('Codex 请求格式异常')))
    } else if (method === 'serverRequest/resolved') {
      approvals.get(p.requestId)?.abort()
      approvals.delete(p.requestId)
    } else if (method === 'turn/completed' && p.turn.id === turnId) {
      done.resolve(p.turn)
    } else record(event)
  }
  const unlisten = rpc.listen(receive, done.resolve)
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const full = input.mode === 'full-access'
    const readOnly = input.mode === 'read-only'
    const reviewer = input.mode === 'auto' ? 'auto_review' : 'user'
    const sandbox = full ? 'danger-full-access' : readOnly ? 'read-only' : 'workspace-write'
    const expected = full ? 'dangerFullAccess' : readOnly ? 'readOnly' : 'workspaceWrite'
    const policy = full ? 'never' : 'on-request'
    const mcp = input.mcp
    const project = input.channel?.space
      ? await channelProject(rpc, ctx.storage, input.channel, input.cwd, options) : undefined
    signal.throwIfAborted()
    const overrides: Payload = {}
    if (project) overrides['features.memories'] = true
    if (mcp) overrides['mcp_servers.' + mcp.name] = {
      url: mcp.url, http_headers: mcp.headers, required: true, startup_timeout_sec: 10,
      // Flowx checks each action and asks before mutations. Codex sees only
      // the whole tool, so its write prompt would also block node lookups.
      tools: Object.fromEntries(Object.keys(mcp.labels).map(name => [name, { approval_mode: 'approve' }])),
      tool_timeout_sec: 600, // Allow time to review the pending Flowx action.
    }
    const config = {
      cwd: input.cwd, model: input.model, approvalPolicy: policy, approvalsReviewer: reviewer, sandbox,
      config: project || mcp ? overrides : undefined,
    }
    const result = project?.resume
      ? await rpc.call('thread/resume', { ...config, threadId: project.resume, excludeTurns: true })
      : await rpc.call('thread/start', { ...config, ephemeral: !project,
        projectId: project?.projectId, allowProviderModelFallback: false })
    threadId = result.thread.id
    if (!project && (result.thread.ephemeral !== true || result.thread.path != null)) {
      throw new Error('Codex 未确认临时会话，已停止发送。请检查本机 Codex 版本')
    }
    if (!threadId || result.cwd !== input.cwd ||
        (input.model && result.model !== input.model) || result.approvalPolicy !== policy ||
        result.sandbox?.type !== expected ||
        (result.approvalsReviewer ?? 'user') !== reviewer) {
      throw new Error('Codex 返回的会话、工作目录、模型或权限不匹配，已停止发送')
    }
    signal.throwIfAborted()
    await project?.begin(result.thread)
    signal.throwIfAborted()
    if (!project?.resume && input.history?.length) {
      const items = input.history.map(({ role, text }) => ({
        type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
      }))
      await rpc.call('thread/inject_items', { threadId, items }).catch(() => {
        throw new Error('Codex 无法恢复 Flowx 对话历史，已停止发送。请检查本机 Codex 版本')
      })
      signal.throwIfAborted()
    }
    const { turn } = await rpc.call('turn/start', {
      threadId, model: input.model, effort: input.effort,
      input: [{ type: 'text', text: input.text, text_elements: [] }, ...input.images.map(url => ({ type: 'image', url }))],
    })
    turnId = turn.id
    if (!turnId) throw new Error('Codex 未返回轮次 ID')
    if (signal.aborted) stop()
    for (const event of queued) receive(event)
    queued.length = 0
    const end = await done.promise
    if (end instanceof Error) throw end
    for (const item of end.items ?? []) record({ method: 'item/completed', params: { item } })
    if (end.status !== 'completed') throw new Error(String(end.error?.message || 'Codex 已中断').slice(0, 1600))
    signal.throwIfAborted()
    await project?.complete(threadId, turnId)
  } finally {
    unlisten()
    clearTimeout(timeout)
    for (const request of approvals.values()) request.abort()
    signal.removeEventListener('abort', stop)
  }
  if (input.channel) {
    // Release the loaded thread so resume can install the next turn's MCP credentials.
    const result = await rpc.call('thread/unsubscribe', { threadId }, 2500).catch(() => undefined)
    if (result?.status !== 'unsubscribed') rpc.close()
  }
}

interface ChannelServer {
  rpc: Connection
  login?(): Promise<void>
  checking?: Promise<Model[]>
  catalog?: Model[]
}

export function apply(ctx: Context, raw: unknown) {
  const options = raw as ChannelOptions & { binary?: string; dataDir: string }
  const { binary, dataDir } = options
  const open = new Set<Connection>()
  const channelServers = new Map<ChannelBinding, ChannelServer>()
  function create() {
    const rpc = connect(binary)
    open.add(rpc)
    void rpc.ended.then(() => open.delete(rpc))
    return rpc
  }
  function channelServer(binding: ChannelBinding): ChannelServer {
    binding.signal.throwIfAborted()
    const home = binding.space ? channelHome(dataDir, binding) : undefined
    const existing = channelServers.get(binding)
    if (existing) return existing
    const server = home ? privateServer(binary, home) : { rpc: connect(binary) }
    const { rpc } = server
    open.add(rpc)
    const stop = () => rpc.close()
    channelServers.set(binding, server)
    binding.signal.addEventListener('abort', stop, { once: true })
    void rpc.ended.then(() => {
      open.delete(rpc)
      binding.signal.removeEventListener('abort', stop)
      channelServers.delete(binding)
    })
    return server
  }
  ctx.effect(() => () => { for (const rpc of open) rpc.close() })
  const connector: Connector = {
    id: appId, name: 'ChatGPT-Codex', category: 'AI 助手', view: 'codex',
    description: '沿用本机 Codex 登录。聊天和工作流使用独立的 Flowx 会话。',
    icon: new URL('./icon.png', import.meta.url),
    onReset() {
      for (const { rpc } of channelServers.values()) rpc.close()
    },
    async local() {
      const rpc = create()
      try { await models(rpc) } finally { rpc.close() }
    },
    async aiSubscription(signal) {
      signal.throwIfAborted()
      const rpc = create()
      const stop = () => rpc.close()
      signal.addEventListener('abort', stop, { once: true })
      try {
        const account = await checkAccount(rpc)
        const details = { ...await rpc.ready, ...await subscription(rpc, account) }
        const { windows, plan, balance } = details
        return { details, quota: account?.type === 'chatgpt' ? { windows, plan, balance } : undefined }
      } finally {
        signal.removeEventListener('abort', stop)
        rpc.close()
      }
    },
  }
  // Keep the provider usable when Apps is absent or loaded after this plugin.
  ctx.plugin({
    name: ctx.fiber.name, inject: ['apps'],
    apply(child) { child.apps.register(connector) },
  })

  async function withCodex<T>(action: (rpc: Connection, list: Model[]) => Promise<T>, signal?: AbortSignal, channel?: ChannelBinding) {
    let rpc: Connection | undefined
    let reusable = false
    const stop = () => rpc?.close()
    async function verify() {
      signal?.throwIfAborted()
      const server = channel && channelServer(channel)
      rpc = server?.rpc ?? create()
      signal?.addEventListener('abort', stop, { once: true })
      try {
        if (!server) return await models(rpc)
        // Opening the model picker must not switch credentials mid-turn.
        if (!signal && server.catalog) return server.catalog
        server.checking ??= (async () => {
          await server.login?.()
          server.catalog = await models(server.rpc)
          return server.catalog
        })().finally(() => { server.checking = undefined })
        return await server.checking
      } finally { signal?.removeEventListener('abort', stop) }
    }
    try {
      const apps = ctx.get<AppsService>('apps')
      const list = await (apps ? apps.checkLocal(connector, verify, signal) : verify())
      const result = await action(rpc!, list)
      reusable = !!channel && !signal?.aborted
      return result
    } finally {
      if (!reusable) rpc?.close()
    }
  }
  ctx.agents.register({
    id: appId, name: 'Codex', supportsMcp: true, history: 'messages',
    get requiresApp() { return ctx.apps ? appId : undefined },
    modes: [
      { id: 'ask', name: '由我批准', hint: '需要额外权限时询问我' },
      { id: 'auto', name: '帮我批准', hint: '由 Codex 审核额外权限请求' },
      { id: 'read-only', name: '只读', hint: '允许读取文件，修改前需批准' },
      { id: 'full-access', name: '完全访问', hint: '不受工作区限制，无需批准',
        confirmation: 'Codex 可以在这台计算机上读写工作区以外的文件、运行命令和访问网络，无需逐次批准。此设置会在当前对话中保留，直到你切换权限。' },
    ],
    models: channel => withCodex(async (_, list) => channel?.space ? channelModels(list) : list,
      undefined, channel?.space ? channel : undefined),
    run: (input, sink) => withCodex((rpc, available) => {
      const list = input.channel?.space ? channelModels(available) : available
      const model = input.model ? list.find(m => m.id === input.model) : list.find(m => m.default)
      if (input.images.length && model && !model.images) throw new Error('当前模型不支持图片，请切换到支持图片的模型。')
      if (input.channel?.space && model) {
        input = { ...input, model: model.id,
          effort: input.effort && model.efforts.includes(input.effort) ? input.effort : model.defaultEffort }
      }
      return run(rpc, input, sink, ctx, options)
    }, sink.signal, input.channel),
  })
}
