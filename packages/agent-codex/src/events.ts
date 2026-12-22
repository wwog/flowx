import type { Approval, RuntimeMcp, Item, Question, TurnSink } from '@flowx/agent'
import type { Event, Payload } from './rpc.ts'

function commandAction(actions: Payload[] = []): Item['action'] {
  const first = actions[0]
  if (first && actions.every(a => a.type === 'read')) {
    return { type: 'read', target: actions.map(a => a.name || a.path).join('、'), path: actions.map(a => a.path).join('\n') }
  }
  if (actions.length === 1) {
    if (first.type === 'search') return { type: 'search', target: first.query ?? undefined, path: first.path ?? undefined }
    if (first.type === 'listFiles') return { type: 'list', path: first.path ?? undefined }
  }
  return { type: 'command' }
}

export function activity(item: Payload, mcp?: RuntimeMcp): Item | undefined {
  const { id, status } = item
  const tool = (text: string, detail?: string, action?: Item['action']): Item =>
    ({ id, type: 'activity', status, text, detail: detail?.slice(-32000), action })
  switch (item.type) {
    case 'commandExecution':
      return { ...tool(item.command, item.aggregatedOutput, commandAction(item.commandActions ?? [])),
        exitCode: item.exitCode ?? undefined }
    case 'fileChange':
      return tool(item.changes.map((c: Payload) => c.path).join('、'),
        item.changes.map((c: Payload) => c.diff).join('\n'), { type: 'edit' })
    case 'webSearch': {
      const a = item.action
      const target = a?.queries?.join('、') || a?.query || item.query || a?.url || ''
      return tool(target, a?.url && a.url !== target ? a.url : undefined, { type: 'web' })
    }
    case 'mcpToolCall':
      return tool(mcp && item.server === mcp.name && Object.hasOwn(mcp.labels, item.tool)
        ? mcp.labels[item.tool] : item.server + ' · ' + item.tool)
    case 'dynamicToolCall':
    case 'collabAgentToolCall': return tool(item.tool)
    case 'imageView': return tool(item.path, undefined, { type: 'image' })
    case 'contextCompaction': return tool('压缩上下文')
    case 'agentMessage': case 'plan':
      return { id, type: item.type === 'plan' ? 'plan' : 'message', text: item.text, phase: item.phase ?? undefined }
  }
}

export function transcript(sink: TurnSink, mcp?: RuntimeMcp) {
  const items = new Map<string, Item>()
  function put(item: Item) {
    items.set(item.id, item)
    sink.item(item)
  }
  function record({ method, params: p }: Event) {
    if (method === 'item/started' || method === 'item/completed') {
      const item = activity(p.item, mcp)
      if (!item) return
      const previous = items.get(item.id)
      if (item.type === 'activity') {
        item.status ??= method === 'item/started' ? 'inProgress' : 'completed'
        if (p.item.type === 'commandExecution') {
          if (!item.detail) item.detail = previous?.detail
          if (!p.item.commandActions?.length && previous?.action) item.action = previous.action
        }
      } else {
        item.phase ??= previous?.phase
        if (!item.text) item.text = previous?.text ?? ''
      }
      put(item)
    } else if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') {
      const previous = items.get(p.itemId)
      const text = (previous?.text ?? '') + p.delta
      put({ id: p.itemId, type: method === 'item/plan/delta' ? 'plan' : 'message', text, phase: previous?.phase })
    } else if (method === 'item/commandExecution/outputDelta') {
      const item = items.get(p.itemId)
      if (item) put({ ...item, detail: ((item.detail || '') + p.delta).slice(-32000) })
    } else if (method === 'turn/plan/updated') {
      const text = p.plan.map((step: Payload) => (step.status === 'completed' ? '✓ ' : '· ') + step.step).join('\n')
      put({ id: 'plan', type: 'plan', text })
    } else if (method === 'error' && p.willRetry) {
      put({ id: 'retry', type: 'activity', text: '正在重新连接', detail: p.error?.message })
    }
  }
  return { record, items }
}

function approval(method: string, p: Payload, item?: Item): Approval {
  const permissions = method === 'item/permissions/requestApproval'
  const edit = method === 'item/fileChange/requestApproval'
  const network = p.networkApprovalContext
  const kind = permissions ? 'permissions' : edit ? 'edit' : network ? 'network' : 'command'
  const title = permissions ? '允许 Codex 使用以下权限吗？' : edit ? '允许 Codex 修改文件吗？'
    : network ? '允许 Codex 连接到 ' + network.host + ' 吗？'
    : p.kind === 'writeStdin' ? '允许 Codex 向终端发送输入吗？' : '允许 Codex 运行此命令吗？'
  const detail = [p.command, p.cwd, p.grantRoot, edit && item?.text, edit && item?.detail,
    ...[p.permissions, p.additionalPermissions, network].filter(Boolean).map(v => JSON.stringify(v, null, 2)),
  ].filter(Boolean).join('\n')
  const request: Approval = { kind, title, detail, reason: p.reason ?? undefined }
  const decisions = p.availableDecisions
  if (decisions && !decisions.includes('accept')) request.once = false
  // Never substitute a persistent exec/network policy amendment for a conversation grant.
  if (decisions && !decisions.includes('acceptForSession')) return request
  if (!permissions && !edit && !network && (!p.command || p.kind === 'writeStdin')) return request
  const hint = permissions ? '本对话后续可使用相同权限' : edit ? '本对话后续可在相同范围内编辑文件'
    : network ? '本对话后续可连接此地址' : '本对话后续可在同一目录运行相同命令'
  const key = JSON.stringify([method, p.kind, p.environmentId, p.cwd, p.grantRoot, network,
    network ? null : p.command, p.permissions, p.additionalPermissions])
  request.session = { key, hint }
  return request
}

export async function reverse(event: Event, sink: TurnSink, signal: AbortSignal, item?: Item) {
  const { method, params: p } = event
  if (method === 'item/tool/requestUserInput') {
    const questions: Question[] = p.questions.map((q: Payload) => ({
      id: q.id, text: q.question, secret: q.isSecret, options: q.options?.map((o: Payload) => o.label),
    }))
    const result = await sink.ask({ title: '需要你的输入', detail: '', questions }, signal)
    return { answers: result.accept
      ? Object.fromEntries(questions.map(q => [q.id, { answers: [result.answers[q.id]] }])) : {} }
  }
  const permission = method === 'item/permissions/requestApproval'
  const change = method === 'item/fileChange/requestApproval'
  if (!permission && !change && method !== 'item/commandExecution/requestApproval') return
  const request = approval(method, p, item)
  const { accept, scope } = await sink.ask(request, signal)
  const session = accept && scope === 'session' && !!request.session
  if (permission) return { permissions: accept ? p.permissions : {}, scope: session ? 'session' : 'turn' }
  const decision = session ? 'acceptForSession' : accept ? 'accept' : 'decline'
  return { decision: p.availableDecisions && !p.availableDecisions.includes(decision) ? 'cancel' : decision }
}
