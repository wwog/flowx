import { apiRequest, h } from '@flowx/client-modules/ui'
import { copyModal } from '@flowx/client-modules/modal'

export const storageStyles = `
.fx-storage { font-variant-numeric:tabular-nums }
.fx-storage .fx-pref-group { margin-top:10px }
.fx-storage-head { display:flex; gap:12px; align-items:center; justify-content:space-between; margin-top:26px }
.fx-storage .fx-storage-head h2 { margin:0 }
.fx-storage [role=alert]:not(:empty) { color:var(--fx-amber); margin-top:12px; font-size:13px }
.fx-storage-chart { padding-block:20px }
.fx-storage-bar { display:flex; height:16px; overflow:hidden; border-radius:6px; background:var(--fx-tint) }
.fx-storage-bar i { min-width:2px }
.fx-storage-legend { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:16px; margin-top:20px }
.fx-storage-legend div { display:grid; grid-template-columns:10px minmax(0,1fr); align-items:center; gap:3px 8px; font-size:13px }
.fx-storage-legend i { width:9px; height:9px; border-radius:50% }
.fx-storage-legend span { grid-column:2; color:var(--fx-muted) }
.fx-storage .fx-storage-note { font-size:13px; margin-top:16px; border-top:1px solid var(--fx-border); padding-top:14px }
.fx-storage .fx-btn { flex:none }
.fx-storage-actions { display:flex; gap:8px; flex:none }
.fx-storage .fx-pref-row > div { min-width:0; overflow-wrap:anywhere }
.fx-storage .fx-pref-row p { margin-top:3px }
.fx-storage details { margin-top:8px; font-size:13px }
.fx-storage summary { color:var(--fx-label); cursor:pointer; width:fit-content }
.fx-storage summary:hover { color:var(--fx-ink) }
.fx-storage .fx-scroll { max-height:240px; margin-top:8px; overflow:auto }
.fx-storage-item { display:flex; justify-content:space-between; gap:12px; align-items:center; padding:8px; width:100%;
  background:transparent; border:0; border-radius:8px; text-align:left }
.fx-storage-item span { flex:none; color:var(--fx-muted) }
.fx-storage-item small { display:block; color:var(--fx-muted); font:11px var(--fx-mono) }
button.fx-storage-item:hover { background:var(--fx-hover) }
button.fx-storage-item:focus-visible { outline-offset:-2px }
.fx-storage .fx-pref-row:has(details) { align-items:flex-start }
.fx-storage .fx-pref-row:has(details) > div { flex:1 1 auto }
.fx-storage .fx-pref-row:has(details) > button { margin-top:6px }
@container (max-width:500px) {
  .fx-storage-legend { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .fx-storage .fx-pref-group { padding-inline:14px }
  .fx-storage .fx-pref-row { flex-wrap:wrap; gap:12px }
  .fx-storage .fx-pref-row > div:first-child { width:100% }
}
`

const categories = [
  ['workflows', '工作流文件', 'accent'],
  ['plugins', '插件目录', 'green'],
  ['database', '共享数据库', 'blue'],
  ['blobs', '运行附件', 'purple'],
  ['agent', 'Agent 文件', 'edge-positive'],
  ['other', '其他', 'faint'],
]

function size(bytes) {
  if (bytes < 1024) return bytes + ' 字节'
  const unit = Math.min(Math.floor(Math.log2(bytes) / 10), 4)
  return Number((bytes / 1024 ** unit).toFixed(1)) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit]
}

function chart({ bytes, total }) {
  const bar = h('div', { class: 'fx-storage-bar', 'aria-hidden': 'true' })
  const legend = h('div', { class: 'fx-storage-legend' })
  for (const [key, label, token] of categories) {
    const background = 'var(--fx-' + token + ')'
    if (bytes[key]) bar.append(h('i', { style: { background, width: (100 * bytes[key] / total) + '%' } }))
    legend.append(h('div', {}, h('i', { style: { background } }), label, h('span', {}, size(bytes[key]))))
  }
  return h('div', { class: 'fx-pref-group fx-storage-chart' }, bar, legend,
    h('p', { class: 'fx-storage-note' }, '共享数据库包含工作流版本、运行历史、会话和插件数据。运行附件单独存放，回放时可能需要这些文件。'))
}

function breakdown(items, label, open, expanded) {
  if (!items.length) return null
  const list = h('div', { class: 'fx-scroll' })
  const details = h('details', { open: expanded.has(label), 'data-breakdown': label },
    h('summary', {}, label + '占用明细'), list)
  // A restored list must have its full height before it replaces the previous one.
  function populate() {
    if (!details.open || list.childElementCount) return
    for (const item of items) {
      const clickable = open && (item.id || item.dir)
      list.append(h(clickable ? 'button' : 'div', {
        class: 'fx-storage-item', onClick: clickable && (() => open(item)),
      }, h('div', {}, item.name, item.id && item.id !== item.name && h('small', {}, item.id)),
      h('span', {}, size(item.bytes), clickable && ' ›')))
    }
  }
  details.ontoggle = populate
  populate()
  return details
}

function action(text, onClick, label) {
  return h('button', { class: 'fx-btn', 'aria-label': label, onClick }, text)
}

function row(title, hint, button, details) {
  return h('div', { class: 'fx-pref-row' }, h('div', {}, h('strong', {}, title), h('p', {}, hint), details), button)
}

export function storageSettings({ node, inner }, ctx, navigate, agent) {
  const controller = new AbortController()
  const { signal } = controller
  inner.classList.add('fx-storage')
  const heading = h('h2', { 'aria-live': 'polite' }, '正在统计存储用量…')
  const refresh = action('刷新', load, '刷新存储用量')
  const status = h('div', { role: 'alert' })
  const body = h('div')
  inner.append(h('div', { class: 'fx-storage-head' }, heading, refresh), status, body)

  function render(data) {
    const { workflows, plugins, dataDir, total } = data
    heading.textContent = 'Flowx 已使用 ' + size(total)
    const expanded = new Map(Array.from(body.querySelectorAll('details[open]'), item =>
      [item.dataset.breakdown, item.querySelector('.fx-scroll').scrollTop]))
    const main = ctx.slots.describePlugin('ui-workbench')?.views.includes('main')
    const installed = ctx.slots.describePlugin('ui-plugins')?.views.includes('plugins')
    const browse = ctx.get('browseDirectory')
    const copy = action('复制路径', async () => {
      try {
        await navigator.clipboard.writeText(dataDir)
        copy.textContent = '已复制'
        setTimeout(() => { copy.textContent = '复制路径' }, 1800)
      } catch {
        await copyModal(node, dataDir, '复制数据目录路径')
      }
    })
    const scrollTop = node.scrollTop
    body.replaceChildren(chart(data), h('h2', {}, '本机数据'),
      h('div', { class: 'fx-pref-group' },
        row('工作流', workflows.length + ' 个工作流文件，可在工作台导出、克隆或删除。',
          main && action('管理', () => navigate('main'), '管理工作流'),
          breakdown(workflows, '工作流', main && (item => navigate('main', { definitionId: item.id })), expanded)),
        row('已安装插件', plugins.length + ' 个插件目录，不含系统插件和外部目录。',
          installed && action('管理', () => navigate('plugins'), '管理插件'),
          breakdown(plugins, '插件', installed && (item => navigate('plugins', { pluginDir: item.dir })), expanded)),
        agent && row('Agent 会话', '恢复已归档的对话，或调整工作流会话的自动归档时间。',
          action('管理', () => navigate('settings', { section: 'agent' }), '管理 Agent 会话'))),
      h('h2', {}, '存储位置'),
      h('div', { class: 'fx-pref-group' }, row('数据目录', h('span', { class: 'fx-mono' }, dataDir),
        h('div', { class: 'fx-storage-actions' }, copy, browse && action('浏览', () => browse(dataDir, signal), '浏览数据目录')))))
    if (data.partial) status.textContent = '部分文件无法读取，用量仅包含已统计的文件。'
    for (const item of body.querySelectorAll('details[open]')) {
      item.querySelector('.fx-scroll').scrollTop = expanded.get(item.dataset.breakdown)
    }
    node.scrollTop = scrollTop
  }

  async function load() {
    refresh.disabled = true
    refresh.textContent = '统计中…'
    status.textContent = ''
    try {
      const data = await apiRequest('/storage/usage', { signal })
      if (!signal.aborted) render(data)
    } catch {
      if (!signal.aborted) {
        if (!body.childElementCount) heading.textContent = '存储用量'
        status.textContent = '无法更新存储用量，请稍后刷新。'
      }
    } finally {
      refresh.disabled = false
      refresh.textContent = '刷新'
    }
  }
  void load()
  return { node, dispose: () => controller.abort() }
}
