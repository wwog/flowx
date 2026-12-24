import { h } from '@flowx/client-modules/ui'
import { hasAutomaticTrigger, isPendingEnable } from '../model/workflow.js'
import { icon } from '../ui/icons.js'
import { interruptionButton, updateInterruption } from './interrupted.js'

function nextRunText(iso) {
  const date = new Date(iso)
  const today = date.toDateString() === new Date().toDateString()
  const time = date.toLocaleTimeString('zh-CN', { hour12: false })
  return `下次 ${today ? '' : `${date.getMonth() + 1}/${date.getDate()} `}${time} 运行`
}

function updateStatus(row, item, info) {
  const automatic = hasAutomaticTrigger(item)
  const enabled = item.triggersEnabled !== false
  const issue = item.check?.issues?.[0]
  const warning = issue ? `「${issue.nodeId}」${issue.message}` : item.check?.incompleteReason ? '请添加执行步骤' : ''
  const paused = warning && item.triggers?.some(trigger => trigger.type === 'schedule')
  const pending = isPendingEnable(item)
  const mode = !automatic ? '手动' : pending ? '待手动开启' : !enabled ? '已停用' : paused ? '已暂停' : '已启用'
  const active = { running: '运行中', waiting: '等待中', retry_wait: '等待重试' }[info?.status] || ''
  const next = automatic && enabled && !warning && info?.nextRunAt ? nextRunText(info.nextRunAt) : ''
  const signature = [mode, active, next, warning].join('|')
  if (row.dataset.status === signature) return
  row.dataset.status = signature
  row.querySelector('.fx-workflow-status').replaceChildren(
    pending
      ? h('span', { class: 'is-pending-enable', title: '依赖已恢复，右键选择「开启」或「保持停用」' }, icon('pause', 13), mode)
      : h('span', { class: automatic && enabled && !paused ? 'is-enabled' : '', text: mode }),
    ...(warning ? [h('span', { class: 'fx-workflow-warning', title: warning, 'aria-label': `编译错误，${warning}` },
      icon('warning', 14), '编译错误')] : []),
    ...(active ? [h('span', { class: `is-${info.status}`, text: active })] : []),
    ...(next ? [h('time', { datetime: info.nextRunAt, text: next, title: next })] : []),
  )
}

// Polls only touch the status line, preserving scroll position and keyboard focus.
export function updateWorkflowStatuses(app) {
  const { state, tree } = app
  const top = app.rootEl?.querySelector('.fx-interrupted')
  if (top && state.workflow) updateInterruption(top, state.workflow, state.overview.get(state.workflow.id))
  if (!tree) return
  const items = new Map(state.workflows.map((item) => [item.id, item]))
  for (const row of tree.querySelectorAll('[data-workflow-id]')) {
    const item = items.get(row.dataset.workflowId)
    if (!item) continue
    const info = state.overview.get(item.id)
    updateStatus(row, item, info)
    updateInterruption(row.parentElement.querySelector('.fx-interrupted'), item, info)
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

export function openWorkflowMenu(app, event) {
  const row = event.target.closest?.('.fx-workflow-row')
  if (!row || row.disabled || app.state.busy) return
  event.preventDefault()
  closeWorkflowMenu(app)
  const workflow = app.state.workflows.find(item => item.id === row.dataset.workflowId)
  const action = (name, glyph, label) => h('button', {
    role: 'menuitem', tabindex: -1, 'data-action': name, 'data-id': row.dataset.workflowId,
  }, icon(glyph), label)
  const menu = h('div', { class: 'fx-workflow-menu', role: 'menu', 'aria-label': '工作流操作' },
    ...(isPendingEnable(workflow) ? [
      action('enable-workflow', 'play', '开启'),
      action('keep-disabled', 'pause', '保持停用'),
    ] : []),
    action('copy-workflow-id', 'copy', '复制工作流 ID'),
    action('clone-workflow', 'clone', '克隆工作流'),
    action('export-workflow', 'download', '导出工作流'),
    action('delete-workflow', 'trash', '删除工作流'))
  row.setAttribute('aria-expanded', 'true')
  row.after(menu)
  const rect = row.getBoundingClientRect()
  const x = event.clientX ?? rect.left + 24
  const y = event.clientY ?? rect.bottom
  const left = x + menu.offsetWidth + 8 > window.innerWidth
  const above = y + menu.offsetHeight + 8 > window.innerHeight
  menu.style.left = `${Math.max(8, left ? x - menu.offsetWidth : x)}px`
  menu.style.top = `${Math.max(8, above ? y - menu.offsetHeight : y)}px`
  menu.style.transformOrigin = `${left ? 'right' : 'left'} ${above ? 'bottom' : 'top'}`
  menu.firstElementChild.focus({ preventScroll: true })
}

export function onWorkflowMenuKey(app, event) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    return openWorkflowMenu(app, event)
  }
  const menu = event.target.closest?.('.fx-workflow-menu')
  if (!menu) return
  const item = event.target
  const next = {
    ArrowDown: item.nextElementSibling || menu.firstElementChild,
    ArrowUp: item.previousElementSibling || menu.lastElementChild,
    Home: menu.firstElementChild,
    End: menu.lastElementChild,
  }[event.key]
  if (next) {
    event.preventDefault()
    next.focus()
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
      'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-keyshortcuts': 'Shift+F10',
      'aria-current': active ? 'page' : null, title: `${title} · ${item.id}`,
      disabled: state.busy !== null,
    }, icon('graph', 16),
    h('span', { class: 'fx-workflow-name', text: title }),
    h('span', { class: 'fx-workflow-status' }))
    updateStatus(row, item, state.overview.get(item.id))
    return h('div', { class: 'fx-workflow-item' }, row, interruptionButton(state, item))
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
        'aria-label': '导入工作流或插件', title: '选择工作流或插件文件，可多选。也可将文件和插件目录一起拖入窗口',
      }, icon('upload'), '导入')),
    ...rows)
  tree.scrollTop = scroll
}
