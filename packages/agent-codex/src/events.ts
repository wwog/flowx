import type { RuntimeMcp, Item, Question, TurnSink } from '@flowx/agent'
import type { Event, Payload } from './rpc.ts'

export function activity(item: Payload, mcp?: RuntimeMcp): Item | undefined {
  const { id, status } = item
  const tool = (text: string, detail?: string): Item => ({ id, type: 'activity', status, text, detail: detail?.slice(-32000) })
  switch (item.type) {
    case 'commandExecution': return tool(item.command, item.aggregatedOutput)
    case 'fileChange': return tool('编辑 ' + item.changes.map((c: Payload) => c.path).join('、'),
      item.changes.map((c: Payload) => c.diff).join('\n'))
    case 'webSearch': return tool('搜索 ' + item.query)
    case 'mcpToolCall':
      return tool(mcp && item.server === mcp.name && Object.hasOwn(mcp.labels, item.tool)
        ? mcp.labels[item.tool] : item.server + ' · ' + item.tool)
    case 'dynamicToolCall':
    case 'collabAgentToolCall': return tool(item.tool)
    case 'imageView': return tool('查看图片 ' + item.path)
    case 'contextCompaction': return tool('压缩上下文')
    case 'agentMessage': case 'plan':
      return { id, type: item.type === 'plan' ? 'plan' : 'message', text: item.text }
  }
}

export function transcript(sink: TurnSink, mcp?: RuntimeMcp) {
  const items = new Map<string, Item>()
  function put(item: Item) {
    items.set(item.id, item)
    sink.item(item)
  }
  return ({ method, params: p }: Event) => {
    if (method === 'item/started' || method === 'item/completed') {
      const item = activity(p.item, mcp)
      if (item && (item.text || item.type === 'activity')) put(item)
    } else if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') {
      const text = (items.get(p.itemId)?.text ?? '') + p.delta
      put({ id: p.itemId, type: method === 'item/plan/delta' ? 'plan' : 'message', text })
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
}

export async function reverse(event: Event, sink: TurnSink, signal: AbortSignal) {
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
  const title = permission ? '允许本轮使用以下权限？' : change ? '允许修改文件？' : '允许运行命令？'
  const detail = [p.reason, p.command, p.cwd, p.grantRoot,
    ...[p.permissions, p.additionalPermissions, p.networkApprovalContext].filter(Boolean).map(v => JSON.stringify(v, null, 2)),
  ].filter(Boolean).join('\n')
  const { accept } = await sink.ask({ title, detail }, signal)
  if (permission) return { permissions: accept ? p.permissions : {}, scope: 'turn' }
  const decision = accept ? 'accept' : 'decline'
  return { decision: p.availableDecisions && !p.availableDecisions.includes(decision) ? 'cancel' : decision }
}
