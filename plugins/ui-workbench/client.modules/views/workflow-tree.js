import { hasAutomaticTrigger } from '../model/workflow.js'
import { h } from '../ui/dom.js'
import { icon } from '../ui/icons.js'

function nextRunText(iso) {
  const date = new Date(iso)
  const today = date.toDateString() === new Date().toDateString()
  const time = date.toLocaleTimeString('zh-CN', { hour12: false })
  return `下次 ${today ? '' : `${date.getMonth() + 1}/${date.getDate()} `}${time} 运行`
}

function updateStatus(row, item, info) {
  const automatic = hasAutomaticTrigger(item)
  const enabled = item.triggersEnabled !== false
  const mode = !automatic ? '手动' : enabled ? '已启用' : '已停用'
  const active = info?.status === 'running' ? '运行中' : info?.status === 'waiting' ? '等待中' : ''
  const next = automatic && enabled && info?.nextRunAt ? nextRunText(info.nextRunAt) : ''
  const signature = [mode, active, next].join('|')
  if (row.dataset.status === signature) return
  row.dataset.status = signature
  row.querySelector('.fx-workflow-status').replaceChildren(
    h('span', { class: automatic && enabled ? 'is-enabled' : '', text: mode }),
    ...(active ? [h('span', { class: `is-${info.status}`, text: active })] : []),
    ...(next ? [h('time', { datetime: info.nextRunAt, text: next, title: next })] : []),
  )
}

// Polls only touch the status line, preserving scroll position and keyboard focus.
export function updateWorkflowStatuses(app) {
  const { state, tree } = app
  if (!tree) return
  const items = new Map(state.workflows.map((item) => [item.id, item]))
  for (const row of tree.querySelectorAll('[data-workflow-id]')) {
    const item = items.get(row.dataset.workflowId)
    if (item) updateStatus(row, item, state.overview.get(item.id))
  }
}

export function closeWorkflowMenu(app, restoreFocus = false) {
  const menu = app.tree?.querySelector('.fx-workflow-menu')
  if (!menu) return false
  const button = menu.previousElementSibling
  menu.remove()
  button.setAttribute('aria-expanded', 'false')
  if (restoreFocus) button.focus({ preventScroll: true })
  return true
}

export function toggleWorkflowMenu(app, button) {
  const open = button.getAttribute('aria-expanded') === 'true'
  closeWorkflowMenu(app)
  if (open || app.state.busy) return
  const action = (name, glyph, label) => h('button', {
    'data-action': name, 'data-id': button.dataset.id,
  }, icon(glyph), label)
  const menu = h('div', { class: 'fx-workflow-menu', role: 'group', 'aria-label': '工作流操作' },
    action('copy-workflow-id', 'copy', '复制工作流 ID'),
    action('clone-workflow', 'clone', '克隆工作流'),
    action('export-workflow', 'download', '导出工作流'),
    action('delete-workflow', 'trash', '删除工作流'))
  button.setAttribute('aria-expanded', 'true')
  button.after(menu)
  // Keep the menu outside the scrolling list's clipping area.
  const rect = button.getBoundingClientRect()
  const top = rect.bottom + 4
  menu.style.left = `${Math.max(8, rect.right - menu.offsetWidth)}px`
  menu.style.top = `${top + menu.offsetHeight < window.innerHeight - 8 ? top : Math.max(8, rect.top - menu.offsetHeight - 4)}px`
  menu.firstElementChild.focus({ preventScroll: true })
}

export function renderWorkflowTree(app) {
  const { state, tree } = app
  if (!tree) return
  const rows = state.workflows.map((item) => {
    const title = item.title || item.id
    const active = item.id === state.selectedWorkflowId
    const row = h('button', {
      class: 'fx-workflow-row', 'data-action': 'select-workflow', 'data-workflow-id': item.id,
      'aria-current': active ? 'page' : null, title: `${title} · ${item.id}`,
      disabled: state.busy !== null,
    }, icon('graph', 16),
    h('span', { class: 'fx-workflow-name', text: title }),
    h('span', { class: 'fx-workflow-status' }))
    updateStatus(row, item, state.overview.get(item.id))
    const more = h('button', {
      class: 'fx-workflow-more', 'data-action': 'workflow-menu', 'data-id': item.id,
      'aria-label': `工作流操作 · ${item.id}`, 'aria-expanded': 'false', title: '工作流操作',
      disabled: state.busy !== null,
    }, icon('more', 20))
    return h('div', { class: 'fx-workflow-item' }, row, more)
  })
  const scroll = tree.scrollTop
  const disabled = state.loading || state.busy !== null
  tree.replaceChildren(
    h('div', { class: 'fx-workflow-actions' },
      h('button', {
        class: 'fx-workflow-new', 'data-action': 'new-workflow', disabled,
      }, icon('plus'), state.busy === 'create' ? '正在添加…' : '添加工作流'),
      h('button', {
        class: 'fx-workflow-new', 'data-action': 'import-workflow', disabled,
        'aria-label': '导入工作流', title: '从 .flowx.json 文件导入工作流',
      }, icon('upload'), state.busy === 'import' ? '导入中…' : '导入')),
    ...rows)
  tree.scrollTop = scroll
}
