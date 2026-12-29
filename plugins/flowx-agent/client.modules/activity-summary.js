import { editFiles } from './activity-edits.js'

// Project the stored activity once for both the group header and its rows.
// The original command, approval request and individual call IDs stay intact.
const shell = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-(?:lc|c)\s+([\s\S]+)$/
function displayCommand(text) {
  const body = shell.exec(text)?.[1]
  if (!body) return text
  if (body.startsWith("'") && body.endsWith("'")) return body.slice(1, -1).replaceAll("'\\''", "'")
  if (body.startsWith('"') && body.endsWith('"')) {
    try { return JSON.parse(body) } catch { return body.slice(1, -1) }
  }
  return body
}

// A conditional chain can skip some of the reported reads. Keep it as one
// shell operation when it has alternatives or mixes && with other sequences.
function conditionalCommand(command, failed, first) {
  if (!/&&|\|\|/.test(command)) return false
  if (first && command.trim().startsWith(first) && command.trim() !== first) return false
  const operators = command.trim().replace(/'[^']*'|"(?:\\.|[^"\\])*"|\\./gu, '_').replace(/&&\s+/g, '&& ')
  return operators.includes('||') || (operators.includes('&&') && (failed || /[;\n]./s.test(operators)))
}

function elapsed(ms) {
  if (!(ms >= 1000)) return ''
  const seconds = Math.floor(ms / 1000)
  const units = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
  return units.map((n, i) => n + ['d', 'h', 'm', 's'][i]).slice(units.findIndex(Boolean)).join(' ')
}

const integrations = new Intl.ListFormat('zh-CN')
const runtime = {
  flowx_read: 'Flowx read',
  flowx_call: 'Flowx call',
  flowx_search: 'Flowx search',
}

// Codex's own named actions are summary segments, not an integration
// named "Codex App". Other namespaces may define identically named tools.
const codexActions = {
  create_side_chat: ['chat', '打开旁侧聊天'], create_thread: ['new', '创建聊天'], fork_thread: ['workflow', '创建聊天分支'],
  list_threads: ['chat', '列出聊天'], list_archived_threads: ['archive', '列出已归档聊天'], read_thread: ['chat', '读取聊天'],
  send_message_to_thread: ['chat', '发送消息'], set_thread_speed: ['chat', '调整聊天速度'], wait_threads: ['clock', '等待聊天'],
  handoff_thread: ['agents', '移交聊天'], get_handoff_status: ['agents', '检查移交状态'],
  set_thread_archived: ['archive', '归档聊天'], restore_chat: ['archive', '恢复聊天'], set_thread_title: ['rename', '修改聊天标题'],
  set_thread_pinned: ['pin', '置顶聊天'], unpin_chat: ['unpin', '取消置顶聊天'], share_thread: ['send', '分享聊天'],
  list_projects: ['folder', '列出项目'], create_project: ['folder', '创建项目'], move_thread_to_project: ['folder', '移动聊天'],
  create_worktree: ['workflow', '创建工作树'], get_worktree_creation_status: ['workflow', '检查工作树状态'],
  create_sidebar_section: ['folder', '创建分区'], rename_sidebar_section: ['rename', '重命名分区'],
  delete_sidebar_section: ['close', '删除分区'], move_thread_to_sidebar_section: ['folder', '移动聊天'],
  move_project_to_sidebar_section: ['folder', '移动项目'], reorder_section: ['menu', '调整顺序'],
  reorder_sidebar_projects: ['menu', '调整项目顺序'], reorder_sidebar_sections: ['menu', '调整分区顺序'],
  automation_create: ['clock', '创建自动化'], automation_update: ['clock', '更新自动化'], automation_view: ['clock', '查看自动化'],
  automation_delete: ['clock', '删除自动化'], automation_suggested_create: ['clock', '建议创建自动化'],
  navigate_to_codex_page: ['chat', '打开页面'], open_in_codex: ['document', '打开文件'], open_browser: ['web', '打开浏览器'],
  open_terminal: ['terminal', '打开终端'], open_review: ['changes', '打开审查'], read_thread_terminal: ['terminal', '读取终端'],
  list_attachments: ['document', '列出附件'], remove_attachment: ['clip', '移除附件'], create_attachment: ['clip', '添加附件'],
  attach_pull_request: ['clip', '附加拉取请求'], attach_worktree: ['clip', '附加工作树'],
  read_settings: ['settings', '读取设置'], write_settings: ['settings', '更新设置'], get_usage_limits: ['clock', '检查用量限制'],
  uninstall_plugin: ['integration', '卸载插件'], capture_screen_context: ['desktop', '获取屏幕内容'],
  list_hosts: ['desktop', '列出主机'], request_option_picker: ['menu', '请求选择'], load_workspace_dependencies: ['tool', '加载工作区依赖'],
}

function dynamicSummary(item, active, status) {
  const { target } = item.action
  if (Object.hasOwn(codexActions, target)) {
    const [glyph, verb] = codexActions[target]
    const prefix = active ? '正在' : status === '已停止' ? '已停止' : status === '失败' ? '未能' : '已'
    return { glyph, label: prefix + verb }
  }
  return { glyph: 'tool', label: humanize(item.tool.name.split(' · ').at(-1)) }
}

function humanize(name) {
  return name.replace(/[_-]+/g, ' ').replace(/^./, c => c.toUpperCase())
}

function toolSummary({ tool, text }) {
  const name = tool?.name ?? text
  const [server, method] = name.split(' · ')
  const { surface, integration } = tool ?? {}
  if (surface || ['cua_repl', 'computer-use', 'node_repl'].includes(server)) {
    const glyph = surface === 'browser' ? 'browser' : surface || server !== 'node_repl' ? 'desktop' : 'terminal'
    const fallback = glyph === 'terminal' ? '运行 JavaScript' : glyph === 'browser' ? '操作浏览器'
      : method === 'js_reset' ? '重置电脑操作环境' : '操作电脑'
    return { glyph, label: text === name ? fallback : text, source: integration, category: tool ? 'command' : 'tool' }
  }
  if (server === 'flowx_runtime' && Object.hasOwn(runtime, method)) {
    return { glyph: 'integration', label: runtime[method], source: integration || 'Flowx Runtime' }
  }
  if (integration) return { glyph: 'integration', label: name === text ? humanize(method || name) : text, source: integration }
  return { glyph: text.startsWith('搜索 ') ? 'search' : 'tool', label: text, target: tool?.input && ' · ' + tool.input }
}

function webCommand(command) {
  if (!/^\s*curl\s/.test(command) || /\s(?:-X\s*|--request(?:=|\s+))(POST|PUT|PATCH|DELETE)\b/i.test(command) ||
      /\s(?:--data(?:-[^\s=]+)?|--json|--form|--upload-file|-[dFT])(?:=|\s|$)/.test(command)) return false
  return command.match(/\bhttps?:\/\/[^\s'"<>]+/gi)?.some(value => {
    try {
      const { hostname } = new URL(value)
      return hostname !== 'localhost' && !hostname.startsWith('127.')
    } catch { return false }
  })
}

function webQuery(text) {
  const sites = new Set()
  const rest = text.replace(/\bsite:([^\s]+)/giu, (match, site) => {
    try { sites.add(new URL('https://' + site).hostname.replace(/^www\./, '')) } catch { return match }
    return ''
  }).replace(/\bOR\b/g, ' ').replace(/\s+/g, ' ').trim()
  return sites.size && rest ? rest + ' | ' + [...sites].join(' · ') : text
}

// A command may run in a subdirectory of the project. Resolve its reads
// before classifying skills, counting files and opening the selected path.
function readPath(path, cwd) {
  if (!cwd || path.startsWith('/')) return path
  const rooted = cwd.startsWith('/')
  const parts = []
  for (const segment of (cwd + '/' + path).split('/')) {
    if (!segment || segment === '.') continue
    if (segment !== '..') parts.push(segment)
    else if (parts.length && parts.at(-1) !== '..') parts.pop()
    else if (!rooted) parts.push('..')
  }
  return (rooted ? '/' : '') + parts.join('/')
}

function skillName(path) {
  if (!/\/skill\.md$/i.test(path)) return
  const match = /(?:^|\/)(?:\.codex|\.agents)\/skills\/(?:[^/]+\/)*([^/]+)\/skill\.md$/i.exec(path)
    ?? /(?:^|\/)plugins\/(?:cache\/[^/]+\/[^/]+\/[^/]+\/)?(?:.*\/skills\/)?([^/]+)\/skill\.md$/i.exec(path)
    ?? /(?:^|\/)plugins\/cache\/[^/]+\/([^/]+)\/[^/]+\/skill\.md$/i.exec(path)
  return match && humanize(match[1]).replace(/\b[a-z]/g, c => c.toUpperCase())
}

const agentVerbs = {
  spawnAgent: '启动', sendInput: '发送输入给', resumeAgent: '恢复', wait: '等待', closeAgent: '关闭',
  sendMessage: '发送消息给', followupTask: '分配后续任务给', interruptAgent: '中断', listAgents: '列出',
}

function agentSummary({ action, tool, text }, active, status) {
  if (!tool) {
    const result = { started: '已启动', interacted: '已交互', interrupted: '已中断', completed: '已完成' }
    return { glyph: 'agents', label: text + ' ' + (result[action.target] || '活动') }
  }
  const verb = agentVerbs[action.target] || '调用'
  const agents = (action.count ? ' ' + action.count + ' 个' : '') + '子智能体'
  const label = status === '已停止' ? '已中断' : status === '失败' ? verb + agents + '失败'
    : active ? '正在' + verb + agents : action.target === 'wait' ? '已结束等待' + agents : '已' + verb + agents
  return { glyph: 'agents', label }
}

function summary(item, type, active, status, command, paths) {
  const { text, action } = item
  const { path, target, change } = action ?? {}
  const folder = path && path !== '.' ? path.replace(/\/+$/, '').split('/').at(-1) : ''
  const stopped = status === '已停止'
  switch (type) {
    case 'read': {
      const skill = paths.length === 1 && skillName(paths[0])
      if (skill) {
        const internal = /\/\.system\/internal-knowledge\/SKILL\.md$/i.test(paths[0])
        return { glyph: internal ? 'knowledge' : 'tool', category: 'skill', label: active ? '正在读取' : '已读取',
          target: internal ? '内部知识' : skill + ' 技能', imageSkill: skill === 'Imagegen' }
      }
      return { glyph: 'book', label: active ? '正在读取 ' : '已读取 ', target: (target || path)?.split('/').at(-1), file: true }
    }
    case 'list': return { glyph: 'folder', heading: folder ? '正在列出 ' + folder + ' 文件夹中的文件' : '正在列出文件',
      label: (active ? '正在列出' : '已列出') + (folder ? ' ' + path + ' 中的文件' : '文件') }
    case 'search': {
      const heading = folder ? '正在搜索 ' + folder + ' 文件夹中的文件' : target ? '正在搜索 ' + target : '正在搜索文件'
      const query = target ? '“' + target + '”' : '文件'
      const label = folder ? (active ? '正在' : '已在') + ' ' + path + ' 中搜索' + query
        : active ? '正在搜索' + query : target ? '已对' + query + '进行搜索' : '已搜索文件'
      return { glyph: 'search', label, heading }
    }
    case 'command': {
      if (stopped) return { glyph: 'stop', label: '已停止 ' + text, inlineStatus: true }
      if (item.status === 'declined') return { glyph: 'terminal', label: '已拒绝执行 ' + text, inlineStatus: true }
      if (item.status === 'failed' || item.exitCode) {
        return { glyph: 'terminal', label: '命令执行失败（' + text + '）', inlineStatus: true }
      }
      const web = (active || item.exitCode === 0) && webCommand(command)
      const time = elapsed(action?.durationMs)
      return { glyph: web ? 'web' : 'terminal', category: web ? 'web' : 'command',
        heading: web ? '正在搜索网页' : '正在运行命令',
        label: status === '等待批准' ? '' : active ? '正在运行 ' : time ? '已在 ' + time + ' 内运行 ' : '已运行 ', target: command }
    }
    case 'web': return { glyph: 'search', label: active ? '正在搜索网页' : '已搜索网页',
      target: text && '：' + webQuery(text) + (item.detail?.includes('\n') ? ' ...' : '') }
    case 'edit': {
      const verb = change === 'add' ? '创建' : change === 'delete' ? '删除' : '编辑'
      const cancelled = stopped || item.status === 'declined'
      const prefix = cancelled ? '已停止' : active ? '正在' : status === '成功' ? '已' : ''
      return { glyph: 'rename', heading: '正在编辑文件', label: prefix + verb + ' ', file: true,
        category: cancelled && change === 'add' ? 'stoppedCreate' : 'edit',
        target: paths.length === 1 && folder ? folder : text || '文件' }
    }
    case 'image': return { glyph: 'image', label: active ? '正在查看图片 ' : '已查看图片 ', target: text }
    case 'generate': return { glyph: 'image', label: active ? '正在生成图像' : stopped ? '图像生成已中断'
      : item.status === 'completed' ? '已生成图像' : '图像生成失败' }
    case 'compact': return { glyph: 'compact', label: active ? '正在压缩上下文' : stopped ? '压缩已中断'
      : status === '失败' ? '上下文压缩失败' : '上下文已压缩' }
    case 'wait': return { glyph: 'clock', label: stopped ? '已停止等待' : (active ? '正在等待 ' : '已等待 ') + target }
    case 'retry': return { glyph: 'signal', label: text }
    case 'agent': return agentSummary(item, active, status)
    case 'dynamic': return dynamicSummary(item, active, status)
    default: return toolSummary(item)
  }
}

export function describeActivity(item, running, waiting, step) {
  const active = running && !waiting && item.status === 'inProgress'
  const status = waiting ? '等待批准' : active ? '正在运行' : item.status === 'declined' ? '已拒绝'
    : ['stopped', 'interrupted', 'inProgress'].includes(item.status) ? '已停止'
    : item.exitCode ? '退出代码 ' + item.exitCode : item.status === 'failed' ? '失败' : '成功'
  const failed = !active && !waiting && status !== '成功'
  const action = step ?? item.action
  let type = action?.type ?? (!item.tool && shell.test(item.text) ? 'command' : 'tool')
  let command
  if (['read', 'list', 'search', 'command'].includes(type)) {
    command = displayCommand(step?.command || item.text)
    const conditional = !step && (type !== 'command' || action?.steps) && conditionalCommand(command, failed)
    if (waiting || (!step && failed) || conditional) {
      type = 'command'
      command = item.text
    }
  }
  const paths = type === 'read' || type === 'edit'
    ? (action.path || action.target || item.id).split('\n').map(p => readPath(p, item.action.cwd)) : []
  return { item, type, category: type, command, paths, active, status, failed, waiting,
    ...summary(step ? { ...item, action: step } : item, type, active, status, command, paths) }
}

export function activityRows(item, running, waiting) {
  if (item.action?.type === 'edit' && item.action.path) {
    return editFiles(item).map((edit, index) => {
      const row = describeActivity(item, running, waiting, { type: 'edit', path: edit.path, change: edit.change })
      return { ...row, edit, key: JSON.stringify([item.id, index]) }
    })
  }
  const steps = item.action?.steps
  const failed = item.exitCode || ['failed', 'interrupted', 'stopped'].includes(item.status)
  if (!steps?.length || waiting || item.status === 'declined' ||
      (steps[0].type !== 'command' && conditionalCommand(displayCommand(item.text), failed,
        steps.length === 1 && steps[0].command))) {
    return [describeActivity(item, running, waiting)]
  }
  return steps.map((step, index) => ({
    ...describeActivity(item, running, waiting, { ...step, durationMs: item.action.durationMs }),
    key: steps.length > 1 ? JSON.stringify([item.id, index]) : item.id, original: item.text,
  }))
}

// The header uses the first segment's icon, independent of arrival order.
// For example a later integration takes priority over an earlier file read.
const counts = {
  skill: n => '已加载' + (n === 1 ? '一个' : n + ' 个') + '工具',
  tool: n => n === 1 ? '已调用一个工具' : '已进行 ' + n + ' 次工具调用',
  edit: n => '已编辑' + (n === 1 ? '一个' : n + ' 个') + '文件',
  stoppedCreate: n => '已停止创建' + (n === 1 ? '一个' : n + ' 个') + '文件',
  read: n => '已读取' + (n === 1 ? '一个' : n + ' 个') + '文件',
  search: n => '已搜索文件 ' + n + ' 次',
  list: n => '已列出文件 ' + n + ' 次',
  command: n => '已运行' + (n === 1 ? '一条' : n + ' 条') + '命令',
  web: n => n === 1 ? '已搜索网页' : '已搜索网页 ' + n + ' 次',
  image: n => '已查看 ' + n + ' 张图片',
}

export function groupSummary(rows) {
  const sources = new Map()
  const totals = new Map()
  const actions = new Map()
  const failed = new Set()
  for (const row of rows) {
    const { category, source } = row
    if (row.failed) failed.add(row.item)
    if (source) {
      if (!sources.has(source)) sources.set(source, row.glyph)
    } else if (Object.hasOwn(counts, category)) {
      if (!totals.has(category)) totals.set(category, { count: 0, files: new Set(), glyph: row.glyph })
      const total = totals.get(category)
      for (const path of row.paths) total.files.add(path)
      total.count++
    } else actions.set(JSON.stringify([row.item.tool?.name || row.item.id, row.label]), row)
  }
  const parts = []
  let glyph
  if (sources.size) {
    glyph = sources.values().next().value
    parts.push('已使用 ' + integrations.format(sources.keys()) + (sources.get('浏览器') === 'browser' ? '' : ' 集成'))
  }
  for (const [type, format] of Object.entries(counts)) {
    const total = totals.get(type)
    if (!total) continue
    glyph ??= total.glyph
    parts.push(format(total.files.size || total.count))
  }
  for (const row of actions.values()) {
    glyph ??= row.glyph
    parts.push(row.label)
  }
  return { glyph, text: parts.join(''), failed: failed.size }
}

// A call being inspected must keep its panel mounted. Compare original
// commands (including the shell) and cwd, never their shortened labels.
function repeatKey({ item, failed, waiting, type, glyph, source, label }) {
  if (item.status !== 'completed' || failed || waiting || item.action?.steps?.length > 1) return
  if (type === 'command' && item.action?.type === 'command' && item.exitCode === 0) {
    return JSON.stringify(['command', item.action.cwd, item.text])
  }
  if (source && glyph === 'integration') return JSON.stringify(['tool', item.tool.name, source, label])
}

export function activityRuns(rows, separate) {
  const runs = []
  for (const row of rows) {
    const last = runs.at(-1)
    const key = !separate.has(row.item.id) && repeatKey(row)
    if (key && last?.key === key) last.rows.push(row)
    else runs.push({ key, rows: [row] })
  }
  return runs
}
