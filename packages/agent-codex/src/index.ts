import type { Context } from '@flowx/kernel'
import type { AppsService, Connector } from '@flowx/apps'
import type { Model, Prompt, TurnSink } from '@flowx/agent'
import { connect, type Connection, type Event, type Payload } from './rpc.ts'
import { reverse, transcript } from './events.ts'
import { subscription } from './subscription.ts'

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
  const page = await rpc.call('model/list').catch(() => {
    throw new Error('无法读取 Codex 模型，请检查本机 Codex 后重试')
  })
  const available: Model[] = page.data.filter((m: Payload) => !m.hidden).map((m: Payload): Model => ({
    id: m.model, name: m.displayName || m.model, default: m.isDefault,
    efforts: m.supportedReasoningEfforts.map((e: Payload) => e.reasoningEffort),
    defaultEffort: m.defaultReasoningEffort, images: m.inputModalities?.includes('image') ?? true,
  }))
  if (!available.length) throw new Error('本机 Codex 没有可用模型，请检查账号和模型配置')
  return available
}

async function run(rpc: Connection, input: Prompt, sink: TurnSink) {
  const { signal } = sink
  const done = Promise.withResolvers<Payload>()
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
  rpc.listen(receive)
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
    const config = {
      cwd: input.cwd, model: input.model,
      approvalPolicy: policy, approvalsReviewer: reviewer, sandbox,
      config: mcp ? { ['mcp_servers.' + mcp.name]: {
        url: mcp.url, http_headers: mcp.headers, required: true, startup_timeout_sec: 10,
        // Flowx checks each action and asks before mutations. Codex sees only
        // the whole tool, so its write prompt would also block node lookups.
        tools: Object.fromEntries(Object.keys(mcp.labels).map(name => [name, { approval_mode: 'approve' }])),
        tool_timeout_sec: 600, // Allow time to review the pending Flowx action.
      } } : undefined,
    }
    const result = await rpc.call('thread/start', { ...config, ephemeral: true, allowProviderModelFallback: false })
    threadId = result.thread.id
    if (result.thread.ephemeral !== true || result.thread.path != null) {
      throw new Error('Codex 未确认临时会话，已停止发送。请检查本机 Codex 版本')
    }
    if (!threadId || result.cwd !== input.cwd ||
        (input.model && result.model !== input.model) || result.approvalPolicy !== policy ||
        result.sandbox?.type !== expected ||
        (result.approvalsReviewer ?? 'user') !== reviewer) {
      throw new Error('Codex 返回的会话、工作目录、模型或权限不匹配，已停止发送')
    }
    signal.throwIfAborted()
    if (input.history?.length) {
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
    const end = await Promise.race([done.promise, rpc.ended])
    if (end instanceof Error) throw end
    for (const item of end.items ?? []) record({ method: 'item/completed', params: { item } })
    if (end.status !== 'completed') throw new Error(String(end.error?.message || 'Codex 已中断').slice(0, 1600))
  } finally {
    clearTimeout(timeout)
    for (const request of approvals.values()) request.abort()
    signal.removeEventListener('abort', stop)
  }
}

export function apply(ctx: Context, raw: unknown) {
  const { binary } = raw as { binary?: string }
  const open = new Set<Connection>()
  function create() {
    const rpc = connect(binary)
    open.add(rpc)
    void rpc.ended.then(() => open.delete(rpc))
    return rpc
  }
  ctx.effect(() => () => { for (const rpc of open) rpc.close() })
  const connector: Connector = {
    id: appId, name: 'ChatGPT-Codex', category: 'AI 助手', view: 'codex',
    description: '沿用本机 Codex 登录。聊天和工作流使用独立的 Flowx 会话。',
    icon: { color: '#202123', path: 'M5 3h14a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm1 5 4 4-4 4 1.5 1.5L13 12 7.5 6.5zM13 15v2h5v-2z' },
    async local() {
      const rpc = create()
      try { await models(rpc) } finally { rpc.close() }
    },
    async localDetails() {
      const rpc = create()
      try {
        const account = await checkAccount(rpc)
        return { ...await rpc.ready, ...await subscription(rpc, account) }
      } finally { rpc.close() }
    },
  }
  // Keep the provider usable when Apps is absent or loaded after this plugin.
  ctx.plugin({
    name: ctx.fiber.name, inject: ['apps'],
    apply(child) { child.apps.register(connector) },
  })

  async function withCodex<T>(action: (rpc: Connection, list: Model[]) => Promise<T>, signal?: AbortSignal) {
    let rpc: Connection | undefined
    const stop = () => rpc?.close()
    async function verify() {
      signal?.throwIfAborted()
      rpc = create()
      signal?.addEventListener('abort', stop, { once: true })
      try { return await models(rpc) } finally { signal?.removeEventListener('abort', stop) }
    }
    try {
      const apps = ctx.get<AppsService>('apps')
      const list = await (apps ? apps.checkLocal(connector, verify, signal) : verify())
      return await action(rpc!, list)
    } finally {
      rpc?.close()
    }
  }
  ctx.agents.register({
    id: appId, name: 'Codex', supportsMcp: true, history: 'messages',
    modes: [
      { id: 'ask', name: '由我批准', hint: '需要额外权限时询问我' },
      { id: 'auto', name: '帮我批准', hint: '由 Codex 审核额外权限请求' },
      { id: 'read-only', name: '只读', hint: '允许读取文件，修改前需批准' },
      { id: 'full-access', name: '完全访问', hint: '不受工作区限制，无需批准',
        confirmation: 'Codex 可以在这台计算机上读写工作区以外的文件、运行命令和访问网络，无需逐次批准。此设置会在当前对话中保留，直到你切换权限。' },
    ],
    models: () => withCodex(async (_, list) => list),
    run: (input, sink) => withCodex((rpc, available) => {
      if (input.images.length) {
        const model = input.model ? available.find(m => m.id === input.model) : available.find(m => m.default)
        if (model && !model.images) throw new Error('当前模型不支持图片，请切换到支持图片的模型。')
      }
      return run(rpc, input, sink)
    }, sink.signal),
  })
}
