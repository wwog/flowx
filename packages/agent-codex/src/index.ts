import type { Context } from '@flowx/kernel'
import type { Model, Prompt, TurnSink } from '@flowx/agent'
import { connect, type Connection, type Event, type Payload } from './rpc.ts'
import { reverse, transcript } from './events.ts'

export const inject = ['agents']

const sessionPrefix = 'flowx:'

function localThread(session?: string) {
  return session?.startsWith(sessionPrefix) ? session.slice(sessionPrefix.length) : undefined
}

async function checkAccount(rpc: Connection) {
  await rpc.ready
  const account = await rpc.call('account/read')
  if (account.requiresOpenaiAuth && !account.account) throw new Error('请在 host 上将 CODEX_HOME 设为 ' + rpc.home + '，运行 codex login 后重试')
}

async function models(rpc: Connection) {
  await checkAccount(rpc)
  const page = await rpc.call('model/list')
  return page.data.filter((m: Payload) => !m.hidden).map((m: Payload): Model => ({
    id: m.model, name: m.displayName || m.model, default: m.isDefault,
    efforts: m.supportedReasoningEfforts.map((e: Payload) => e.reasoningEffort),
    defaultEffort: m.defaultReasoningEffort, images: m.inputModalities?.includes('image') ?? true,
  }))
}

async function run(rpc: Connection, input: Prompt, sink: TurnSink) {
  const { signal } = sink
  const done = Promise.withResolvers<Payload>()
  const approvals = new Map<string | number, AbortController>()
  const record = transcript(sink, input.mcp)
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
      void reverse(event, sink, controller.signal).then(result => {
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
    await checkAccount(rpc)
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
      } } : undefined,
    }
    // Unprefixed handles belong to the former shared Codex home.
    const session = localThread(input.session)
    if (input.session && !session) {
      sink.item({ id: 'flowx-isolation', type: 'activity', text: '已切换到独立会话，旧消息仅供查看。' })
    }
    const result = session
      ? await rpc.call('thread/resume', { ...config, threadId: session, excludeTurns: true })
      : await rpc.call('thread/start', { ...config, allowProviderModelFallback: false })
    threadId = result.thread.id
    if (!threadId || (session && session !== threadId) || result.cwd !== input.cwd ||
        (input.model && result.model !== input.model) || result.approvalPolicy !== policy ||
        result.sandbox?.type !== expected ||
        (result.approvalsReviewer ?? 'user') !== reviewer) {
      throw new Error('Codex 返回的会话、工作目录、模型或权限不匹配，已停止发送')
    }
    signal.throwIfAborted()
    const { turn } = await rpc.call('turn/start', {
      threadId, model: input.model, effort: input.effort,
      input: [{ type: 'text', text: input.text, text_elements: [] }, ...input.images.map(url => ({ type: 'image', url }))],
    })
    turnId = turn.id
    if (!turnId) throw new Error('Codex 未返回轮次 ID')
    sink.session(sessionPrefix + threadId)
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
  const { binary, dataDir } = raw as { binary?: string; dataDir: string }
  const open = new Set<Connection>()
  function create() {
    const rpc = connect(dataDir, binary)
    open.add(rpc)
    void rpc.ended.then(() => open.delete(rpc))
    return rpc
  }
  ctx.effect(() => () => { for (const rpc of open) rpc.close() })
  ctx.agents.register({
    id: 'codex', name: 'Codex', supportsMcp: true,
    canResume: session => !!localThread(session),
    modes: [
      { id: 'ask', name: '由我批准', hint: '需要额外权限时询问我' },
      { id: 'auto', name: '帮我批准', hint: '由 Codex 审核额外权限请求' },
      { id: 'read-only', name: '只读', hint: '允许读取文件，修改前需批准' },
      { id: 'full-access', name: '完全访问', hint: '不受工作区限制，无需批准',
        confirmation: 'Codex 可以在这台计算机上读写工作区以外的文件、运行命令和访问网络，无需逐次批准。此设置会在当前对话中保留，直到你切换权限。' },
    ],
    async models() {
      const rpc = create()
      try { return await models(rpc) } finally { rpc.close() }
    },
    async run(input, sink) {
      // One stdio peer per turn isolates cancellation and reverse requests.
      // The durable Codex thread carries context across turns and host restarts.
      const rpc = create()
      try { await run(rpc, input, sink) } finally { rpc.close() }
    },
  })
}
