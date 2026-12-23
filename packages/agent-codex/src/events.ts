import type { Approval, RuntimeMcp, Item, Question, TurnSink } from '@flowx/agent'
import type { Event, Payload } from './rpc.ts'

function tail(text?: string) {
  if (!text || text.length <= 32000) return text
  const notice = '… 仅显示末尾内容 …\n'
  return notice + text.slice(notice.length - 32000)
}

function commandAction(actions: Payload[]): Item['action'] {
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
    ({ id, type: 'activity', status, text, detail: tail(detail), action })
  switch (item.type) {
    case 'commandExecution':
      return { ...tool(item.command, item.aggregatedOutput, commandAction(item.commandActions ?? [])),
        exitCode: item.exitCode ?? undefined }
    case 'fileChange': {
      const paths = item.changes.map((c: Payload) => c.kind?.move_path ? c.path + ' → ' + c.kind.move_path : c.path)
      const diff = item.changes.map((c: Payload, i: number) =>
        (paths.length > 1 ? paths[i] + '\n' : '') + c.diff).join('\n')
      return tool(paths.join('、'), diff, { type: 'edit' })
    }
    case 'webSearch': {
      const a = item.action
      const target = a?.queries?.join('、') || a?.query || item.query || a?.url || ''
      return tool(target, a?.url && a.url !== target ? a.url : undefined, { type: 'web' })
    }
    case 'mcpToolCall': {
      if (!mcp || item.server !== mcp.name || !Object.hasOwn(mcp.labels, item.tool)) {
        return tool(item.server + ' · ' + item.tool)
      }
      // Codex reports transport errors separately from tools/call isError results.
      // Keep successful workflow data and raw arguments out of the transcript.
      const failure = status === 'failed' && (item.error?.message ?? item.result?.content?.[0]?.text)
      return tool(mcp.labels[item.tool], typeof failure === 'string' ? failure.slice(0, 2048) : undefined)
    }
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
    if (method === 'item/started' || method === 'item/completed' || method === 'item/fileChange/patchUpdated') {
      const source = method === 'item/fileChange/patchUpdated'
        ? { type: 'fileChange', id: p.itemId, changes: p.changes } : p.item
      const item = activity(source, mcp)
      if (!item) return
      const previous = items.get(item.id)
      if (item.type === 'activity') {
        item.status ??= method === 'item/completed' ? 'completed' : 'inProgress'
        if (source.type === 'commandExecution') {
          if (!item.detail) item.detail = previous?.detail
          if (!source.commandActions?.length && previous?.action) item.action = previous.action
        }
      } else {
        item.phase ??= previous?.phase
        if (!item.text) item.text = previous?.text ?? ''
      }
      if (item.text || item.type === 'activity') put(item)
      else items.set(item.id, item)
    } else if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') {
      const previous = items.get(p.itemId)
      const text = (previous?.text ?? '') + p.delta
      put({ id: p.itemId, type: method === 'item/plan/delta' ? 'plan' : 'message', text, phase: previous?.phase })
    } else if (method === 'item/commandExecution/outputDelta') {
      const item = items.get(p.itemId)
      if (item) put({ ...item, detail: tail((item.detail || '') + p.delta) })
    } else if (method === 'turn/plan/updated') {
      const text = p.plan.map((step: Payload) => (step.status === 'completed' ? '✓ ' : '· ') + step.step).join('\n')
      put({ id: 'plan', type: 'plan', text })
    } else if (method === 'error' && p.willRetry) {
      put({ id: 'retry', type: 'activity', text: '正在重新连接', detail: p.error?.message })
    }
  }
  return { record, items }
}

function permissionSummary(profile: Payload) {
  const lines: string[] = []
  const fs = profile.fileSystem
  if (profile.network?.enabled) lines.push('访问互联网')
  for (const path of fs?.read ?? []) lines.push('读取 ' + path)
  for (const path of fs?.write ?? []) lines.push('编辑 ' + path)
  for (const entry of fs?.entries ?? []) {
    const path = entry.path
    const target = path.type === 'path' ? path.path : path.type === 'glob_pattern' ? path.pattern : null
    if (!target || !['read', 'write', 'deny'].includes(entry.access)) return
    lines.push((entry.access === 'read' ? '读取 ' : entry.access === 'write' ? '编辑 ' : '禁止访问 ') + target)
  }
  // Keep unfamiliar profiles fully visible, including special roots and future fields.
  if (Object.keys(profile).some(k => !['network', 'fileSystem'].includes(k)) ||
      Object.keys(profile.network ?? {}).some(k => k !== 'enabled') ||
      Object.keys(fs ?? {}).some(k => !['read', 'write', 'entries'].includes(k))) return
  if (lines.length) return { text: [...new Set(lines)].join('\n'), networkOnly: lines.length === 1 && profile.network?.enabled }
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
  const request: Approval = { kind, title, detail, itemId: p.itemId, reason: p.reason ?? undefined }
  if (permissions) {
    const summary = permissionSummary(p.permissions)
    if (summary?.networkOnly) {
      request.kind = 'network'
      request.title = '允许 Codex 访问互联网吗？'
    }
    if (summary) request.summary = [summary.text, p.cwd].filter(Boolean).join('\n')
  }
  const decisions = p.availableDecisions
  if (decisions && !decisions.includes('accept')) request.once = false
  // For ordinary commands Flowx can remember an exact match even when the CLI
  // only accepts individual approvals. Never propose persistent policy changes.
  if (p.kind === 'writeStdin' || (kind === 'command' && !p.command)) return request
  const canRemember = kind === 'command' && request.once !== false && (!p.kind || p.kind === 'command')
  if (decisions && !decisions.includes('acceptForSession') && !canRemember) return request
  const hint = permissions ? '本对话后续可使用相同权限' : edit ? '本对话后续可编辑授权范围内的所有文件'
    : network ? '本对话后续可连接此地址' : '本对话后续可在同一目录运行相同命令'
  const key = JSON.stringify([method, p.kind, p.environmentId, p.cwd, p.grantRoot, network,
    p.command, p.permissions, p.additionalPermissions])
  request.session = { key, hint }
  return request
}

export async function reverse(event: Event, sink: TurnSink, signal: AbortSignal, item?: Item) {
  const { method, params: p } = event
  if (method === 'mcpServer/elicitation/request') {
    const meta = p._meta
    const schema = p.requestedSchema
    // Only a tool confirmation can be answered with an empty form. Never
    // grant persistent access or acknowledge a URL or a data-entry form.
    if (p.mode !== 'form' || meta?.codex_approval_kind !== 'mcp_tool_call' ||
        typeof p.serverName !== 'string' || !p.serverName || typeof meta.tool_name !== 'string' || !meta.tool_name ||
        schema?.type !== 'object' || !schema.properties || Object.keys(schema.properties).length || schema.required?.length) {
      return { action: 'cancel', content: null, _meta: null }
    }
    const { accept } = await sink.ask({
      kind: 'permissions', title: '允许 Codex 调用 MCP 工具吗？',
      detail: [p.serverName + ' · ' + meta.tool_name, p.environmentId, JSON.stringify(meta.tool_params, null, 2)]
        .filter(Boolean).join('\n'),
    }, signal)
    return { action: accept ? 'accept' : 'decline', content: accept ? {} : null, _meta: null }
  }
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
  const nativeSession = session && (!p.availableDecisions || p.availableDecisions.includes('acceptForSession'))
  const decision = nativeSession ? 'acceptForSession' : accept ? 'accept' : 'decline'
  return { decision: p.availableDecisions && !p.availableDecisions.includes(decision) ? 'cancel' : decision }
}
