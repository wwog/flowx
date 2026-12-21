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
    }, icon(item.graph ? 'graph' : 'script', 16),
    h('span', { class: 'fx-workflow-name', text: title }),
    item.graph ? null : h('span', { class: 'fx-script-tag', text: 'TS' }),
    h('span', { class: 'fx-workflow-status' }))
    updateStatus(row, item, state.overview.get(item.id))
    return row
  })
  const scroll = tree.scrollTop
  tree.replaceChildren(
    h('button', {
      class: 'fx-workflow-new', 'data-action': 'new-workflow',
      disabled: state.loading || state.busy !== null,
    }, icon('plus', 16), state.busy === 'create' ? '正在添加…' : '添加工作流'),
    ...rows)
  tree.scrollTop = scroll
}
