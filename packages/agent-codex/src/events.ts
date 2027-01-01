import type { Approval, RuntimeMcp, Item, Question, TurnSink } from '@flowx/agent'
import { safeText } from '@flowx/discovery/privacy'
import type { Event, Payload } from './rpc.ts'
import { editActivity, fileChanges } from './changes.ts'
import { toolDetails } from './tool-details.ts'
import { messageText } from './message-text.ts'
import { activityLabels, publicHeadings, type GenerateLabel } from './activity-labels.ts'

function tail(text?: string) {
  if (!text || text.length <= 32000) return text
  const notice = '… 仅显示末尾内容 …\n'
  return notice + text.slice(notice.length - 32000)
}

function commandField(value: unknown) {
  return typeof value === 'string' ? safeText(value) : undefined
}

function commandStep(action: Payload) {
  const command = commandField(action.command)?.trim() ?? ''
  const path = commandField(action.path)
  const name = commandField(action.name)
  switch (action.type) {
    case 'read': return { type: 'read' as const, command, path: path || name, target: name || path }
    case 'search': return { type: 'search' as const, command, path, target: commandField(action.query) }
    case 'listFiles': return { type: 'list' as const, command, path }
    default: return { type: 'command' as const, command }
  }
}

export function commandAction(item: Payload, previous?: Item): Item['action'] {
  const cwd = commandField(item.cwd) ?? previous?.action?.cwd
  const durationMs = item.durationMs ?? previous?.action?.durationMs
  const steps = item.commandActions?.map(commandStep)
  if (!steps?.length) return { type: 'command', ...previous?.action, cwd, durationMs }
  if (steps.length === 1) {
    const { command, ...action } = steps[0]
    return { ...action, cwd, durationMs, steps: command && command !== commandField(item.command) ? steps : undefined }
  }
  return { type: 'command', cwd, durationMs, steps }
}

function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return
  const text = safeText(value).replace(/\s+/g, ' ').trim()
  return text.length > 256 ? text.slice(0, 255) + '…' : text
}

// Only put catalog identifiers and search filters in the streamed summary.
function runtimeInput(tool: string, args: Payload) {
  if (tool === 'flowx_read' || tool === 'flowx_call') return label(args.id)
  if (tool === 'flowx_search') {
    const kind = label(args.kind)
    return [label(args.query) || '全部', kind && '类型 ' + kind,
      Number.isSafeInteger(args.offset) && '偏移量 ' + args.offset].filter(Boolean).join(' · ')
  }
}

function catalogResult(tool: string, text: unknown) {
  if (!['flowx_search', 'flowx_read'].includes(tool) || typeof text !== 'string' || text.length > 128 * 1024) return
  try {
    const page = JSON.parse(text)
    if (tool === 'flowx_read') return label(page?.description)
    if (!Number.isSafeInteger(page?.total) || !Array.isArray(page.items)) return
    const ids = page.items.slice(0, 5).map((row: Payload) => label(row?.id ?? row?.name)).filter(Boolean)
    return ['共 ' + page.total + ' 项', ...ids, page.items.length > 5 && '…'].filter(Boolean).join('\n')
  } catch { return }
}

// Keep the source name when Codex resends a call without its result. Only
// the two REPLs use toolSurface. Other servers cannot supply this override.
function toolSource(item: Payload, previous?: Item['tool']) {
  if (item.type !== 'mcpToolCall') return
  const { server, appContext } = item
  const repl = server === 'cua_repl' || server === 'node_repl'
  const surface = repl && item.result?._meta?.['codex/toolSurface']
  if (surface?.kind === 'browserUse') {
    const family = surface.backend === 'chrome' ? label(surface.browserFamily) || 'chrome' : undefined
    return { surface: 'browser' as const, integration: family ? family[0].toUpperCase() + family.slice(1) : '浏览器' }
  }
  if (surface?.kind === 'computerUse') {
    const app = surface.app
    const name = app?.kind === 'displayName' ? label(app.displayName) : label(app?.appId)
    return { surface: 'computer' as const, integration: name === 'com.google.Chrome' ? 'Chrome' : name }
  }
  if (previous?.surface) return { surface: previous.surface, integration: previous.integration }
  if (server === 'computer-use') {
    const args = item.arguments
    const app = args?.app
    const name = label(app?.displayName) ?? label(app?.name) ?? label(app) ?? label(args?.appName) ?? label(args?.app_name)
    return { surface: 'computer' as const, integration: name ?? previous?.integration }
  }
  const integration = label(appContext?.appName) ?? previous?.integration ?? (!repl
    ? label(server?.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())) : undefined)
  return integration ? { integration } : undefined
}

// A few Codex actions use the same method for several distinct operations.
// Resolve the variant here so the summary never needs the arguments.
function codexAction(item: Payload, previous?: Item) {
  const { tool, arguments: args } = item
  if (!args && previous?.action?.type === 'dynamic') return previous.action.target
  if (tool === 'automation_update' && ['create', 'view', 'delete', 'update', 'suggested_create'].includes(args?.mode)) {
    return 'automation_' + args.mode
  }
  if (tool === 'open_in_codex' && ['browser', 'review', 'terminal'].includes(args?.target?.type)) {
    return 'open_' + args.target.type
  }
  if (tool === 'set_thread_archived' && args?.archived === false) return 'restore_chat'
  if (tool === 'set_thread_pinned' && args?.pinned === false) return 'unpin_chat'
  return tool
}

function toolCall(item: Payload, mcp?: RuntimeMcp, previous?: Item): Item {
  const { id, status, durationMs, tool, arguments: args } = item
  const server = item.server ?? item.namespace
  const name = server ? server + ' · ' + tool : tool
  const runtime = item.type === 'mcpToolCall' && mcp && server === mcp.name && Object.hasOwn(mcp.labels, tool)
  const title = server === 'cua_repl' || server === 'node_repl' ? label(args?.title) : label(item.appContext?.actionName)
  const content = item.result?.content ?? item.contentItems
  const prior = previous?.tool?.name === name ? previous : undefined
  const input = runtime && args ? runtimeInput(tool, args) : undefined
  let result = runtime && status !== 'failed' ? catalogResult(tool, content?.[0]?.text) : undefined
  if (!result && Array.isArray(content) && content.length && status !== 'failed') {
    const images = content.filter(part => part?.type === 'image' || part?.type === 'inputImage').length
    result = '返回 ' + content.length + ' 项内容' + (images ? '，含 ' + images + ' 张图片' : '')
  }
  const failure = status === 'failed' && (item.error?.message ?? (runtime && content?.[0]?.text))
  return {
    id, type: 'activity', status: item.success === false ? 'failed' : status,
    text: (runtime && mcp.labels[tool]) || title || prior?.text || name,
    detail: typeof failure === 'string' ? safeText(failure).slice(0, 2048) : prior?.detail,
    tool: { name, ...toolSource(item, prior?.tool), input: input ?? prior?.tool?.input, result: result ?? prior?.tool?.result,
      durationMs: Number.isSafeInteger(durationMs) && durationMs >= 0 ? durationMs : prior?.tool?.durationMs },
  }
}

export function activity(item: Payload, mcp?: RuntimeMcp, previous?: Item): Item | undefined {
  const { id, status } = item
  const tool = (text: string, detail?: string, action?: Item['action']): Item =>
    ({ id, type: 'activity', status, text, detail: tail(detail), action })
  switch (item.type) {
    case 'commandExecution':
      return { ...tool(commandField(item.command) ?? previous?.text ?? '', commandField(item.aggregatedOutput), commandAction(item, previous)),
        exitCode: item.exitCode ?? undefined }
    case 'fileChange': return { id, type: 'activity', status, ...editActivity(item.changes) }
    case 'webSearch': {
      const a = item.action
      const target = a?.type === 'findInPage' && a.pattern ? "'" + a.pattern + "'" + (a.url ? ' in ' + a.url : '')
        : a?.url || a?.query || a?.queries?.find((q: string) => q.trim()) || item.query || previous?.text || ''
      const queries = a?.queries?.length > 1 ? a.queries.join('\n') : undefined
      return tool(target, queries || previous?.detail, { type: 'web' })
    }
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      const entry = toolCall(item, mcp, previous)
      const server = item.server ?? item.namespace
      if (server === 'codex_app' || (server == null && item.type === 'dynamicToolCall')) {
        entry.action = { type: 'dynamic', target: codexAction(item, previous) }
      } else if (item.type === 'dynamicToolCall') entry.action = { type: 'dynamic' }
      return entry
    }
    case 'collabAgentToolCall': return { ...toolCall(item, mcp, previous),
      action: { type: 'agent', target: item.tool, count: item.receiverThreadIds?.length || undefined } }
    case 'subAgentActivity': return tool(label(item.agentPath) || '子智能体', undefined, { type: 'agent', target: item.kind })
    case 'imageView': return tool(item.path, undefined, { type: 'image' })
    case 'imageGeneration': return { ...tool('生成图像', undefined, { type: 'generate' }),
      status: item.failure ? 'failed' : status === 'in_progress' ? 'inProgress'
        : status === 'cancelled' || status === 'canceled' ? 'interrupted' : status }
    case 'contextCompaction': return tool('压缩上下文', undefined, { type: 'compact' })
    // The requested sleep can end early on user input. It isn't elapsed time.
    case 'sleep': return tool('等待', undefined, { type: 'wait', durationMs: item.durationMs })
    case 'agentMessage': case 'plan': {
      const message: Item = { id, type: item.type === 'plan' ? 'plan' : 'message', text: item.text, phase: item.phase ?? undefined }
      if (item.type === 'agentMessage' && Array.isArray(item.questions) && item.questions.length) {
        const questions: Question[] = item.questions.map((q: Payload, i: number) => ({
          id: String(i), text: q.title, options: q.options ?? undefined,
        }))
        message.questions = questions
        message.text ||= questions.map(q => q.text).join('\n')
      }
      return message
    }
  }
}

export function transcript(sink: TurnSink, mcp?: RuntimeMcp, generate?: GenerateLabel) {
  const items = new Map<string, Item>()
  // Keep a bounded raw tail only while streaming. Redacting each fragment
  // separately would expose the second half of a split credential.
  const commandOutput = new Map<string, string>()
  // Deltas and textless completions refer to the original message. Never
  // concatenate new tokens onto a filtered prefix or a formatted review.
  const messages = new Map<string, Item>()
  const edits = new Map<string, Payload[]>()
  const readHeading = publicHeadings(sink)
  const labels = generate && activityLabels(generate, sink.signal, (id, activityLabel) => {
    // Merge with the latest output, even if execution finished during generation.
    const item = items.get(id)
    if (item?.type === 'activity') put({ ...item, activityLabel })
  })
  let diff: string | undefined
  function put(item: Item, source?: Payload) {
    const previous = items.get(item.id)
    if (previous?.activityLabel) item.activityLabel = previous.activityLabel
    labels?.observe(item, previous)
    items.set(item.id, item)
    if (item.action?.type === 'generate') {
      // The terminal turn can repeat the same item without its image. Never
      // include the prompt, file path or encoded result in a transcript item.
      const result = item.status === 'completed' && source?.result
      sink.item(item, typeof result === 'string' && result ? { images: [result] } : undefined)
    } else sink.item(item, item.tool && source ? toolDetails(source) : undefined)
  }
  function message(item: Item, complete: boolean) {
    messages.set(item.id, item)
    const text = item.questions?.length ? item.text : messageText(item.text, item.phase, !complete)
    if (!text) return
    if (!complete && items.get(item.id)?.text === text) return
    put({ ...item, text })
  }
  function record(event: Event) {
    const { method, params: p } = event
    readHeading(event)
    if (method === 'hook/completed' && p.run?.eventName === 'preToolUse' &&
        p.run.source === 'sessionFlags' && p.run.status === 'blocked') {
      // Never forward hook input or tool arguments to the transcript.
      put({ id: 'hook/' + p.run.id, type: 'activity', status: 'failed', text: '执行前检查已阻止操作' })
    } else if (method === 'turn/diff/updated') {
      if (typeof p.diff !== 'string') return
      diff = p.diff
      edits.clear()
    } else if (method === 'item/started' || method === 'item/completed' || method === 'item/fileChange/patchUpdated') {
      const source = method === 'item/fileChange/patchUpdated'
        ? { type: 'fileChange', id: p.itemId, changes: p.changes } : p.item
      const previous = messages.get(source.id) ?? items.get(source.id)
      // The host reports browser activity for every provider. Never persist raw page content or form fields.
      if (mcp && source.type === 'mcpToolCall' && source.server === mcp.name && source.tool === 'flowx_browser' && mcp.labels.flowx_browser) return
      const item = activity(source, mcp, previous)
      if (!item) return
      if (item.type === 'activity') {
        item.status ??= method === 'item/completed' ? 'completed' : 'inProgress'
        if (item.action?.type === 'generate') {
          item.action.startedAt = previous?.action?.startedAt ?? (Number.isSafeInteger(p.startedAtMs) ? p.startedAtMs : Date.now())
        }
        if (source.type === 'fileChange' && diff === undefined) {
          if (item.status === 'completed' && source.changes.length) edits.set(item.id, source.changes)
          else if (item.status !== 'completed') edits.delete(item.id)
        }
        if (source.type === 'commandExecution') {
          if (!item.detail) item.detail = previous?.detail
          if (method === 'item/completed') commandOutput.delete(item.id)
          else if (source.aggregatedOutput) commandOutput.set(item.id, source.aggregatedOutput.slice(-32000))
        }
      } else {
        item.phase ??= previous?.phase
        item.questions ??= previous?.questions
        if (!item.text) item.text = previous?.text ?? ''
        if (item.phase === 'commentary' && method === 'item/completed') item.status = 'completed'
        if (item.type === 'message') return message(item, method === 'item/completed')
      }
      if (item.text || item.type === 'activity') put(item, source)
      else items.set(item.id, item)
    } else if (method === 'item/agentMessage/delta') {
      const previous = messages.get(p.itemId)
      message({ id: p.itemId, type: 'message', text: (previous?.text ?? '') + p.delta,
        phase: previous?.phase, questions: previous?.questions }, false)
    } else if (method === 'item/plan/delta') {
      put({ id: p.itemId, type: 'plan', text: (items.get(p.itemId)?.text ?? '') + p.delta })
    } else if (method === 'item/commandExecution/outputDelta') {
      const item = items.get(p.itemId)
      if (item?.status === 'inProgress') {
        const raw = (commandOutput.get(item.id) ?? '') + p.delta
        commandOutput.set(item.id, raw.slice(-32000))
        put({ ...item, detail: tail(safeText(raw)) })
      }
    } else if (method === 'turn/plan/updated') {
      const text = p.plan.map((step: Payload) => (step.status === 'completed' ? '✓ ' : '· ') + step.step).join('\n')
      put({ id: 'plan', type: 'plan', text })
    } else if (method === 'error' && p.willRetry) {
      put({ id: 'retry', type: 'activity', text: '正在重新连接', detail: p.error?.message, action: { type: 'retry' } })
    }
  }
  return { record, items, labels, changes: (cwd: string) => fileChanges(cwd, diff, edits.values()) }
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
  if (p.kind === 'writeStdin') request.kind = 'permissions'
  if (typeof p.command === 'string') request.command = p.command
  if (kind === 'command' && (!p.kind || p.kind === 'command') && typeof p.cwd === 'string' &&
      !p.environmentId && !p.permissions && !p.additionalPermissions && !p.grantRoot) request.commandCwd = p.cwd
  if (edit) request.channelDetail = [p.cwd, p.grantRoot, item?.text, '请在 Flowx 中核对文件差异。'].filter(Boolean).join('\n')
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
    const tool = p.serverName + ' · ' + meta.tool_name
    const { accept } = await sink.ask({
      kind: 'permissions', title: '允许 Codex 调用 MCP 工具吗？',
      toolInput: meta.tool_params,
      channelDetail: tool + '\n请在 Flowx 中核对调用参数。',
      detail: [tool, p.environmentId, JSON.stringify(meta.tool_params, null, 2)]
        .filter(Boolean).join('\n'),
    }, signal)
    return { action: accept ? 'accept' : 'decline', content: accept ? {} : null, _meta: null }
  }
  if (method === 'item/tool/requestUserInput') {
    const questions: Question[] = p.questions.map((q: Payload) => ({
      id: q.id, text: q.question, secret: q.isSecret, options: q.options?.map((o: Payload) => o.label),
      descriptions: q.options?.map((o: Payload) => o.description),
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
