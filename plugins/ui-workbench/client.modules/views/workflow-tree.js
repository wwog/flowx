import { h, titleDetails } from '@flowx/client-modules/ui'
import { hasAutomaticTrigger, isPendingEnable } from '../model/workflow.js'
import { hasCanvasAutomation, scheduleProblem } from '../model/diagnostics.js'
import { icon } from '../ui/icons.js'
import { interruptionButton, updateInterruption } from './interrupted.js'

function nextRunText(iso) {
  const date = new Date(iso)
  const today = date.toDateString() === new Date().toDateString()
  const time = date.toLocaleTimeString('zh-CN', { hour12: false })
  return `下次 ${today ? '' : `${date.getMonth() + 1}/${date.getDate()} `}${time} 运行`
}

function updateTriggerSwitch(row, item, automatic, problem) {
  const container = row.parentElement
  let toggle = container.querySelector('.fx-trigger-switch')
  if (!automatic) return toggle?.remove()
  if (!toggle) {
    toggle = h('button', {
      class: 'fx-trigger-switch', 'data-action': 'toggle-triggers', 'data-id': item.id, role: 'switch',
    }, h('span', { class: 'fx-switch-track' }))
    container.append(toggle)
  }
  const enabled = item.triggersEnabled !== false
  const pending = !enabled && hasCanvasAutomation(item.edit?.draft)
  const kind = item.triggers?.some(trigger => trigger.type === 'schedule') ? '定时' : '自动'
  const disabled = Boolean(row.disabled || item.edit?.confirmStop || pending || (!enabled && problem))
  const signature = [enabled, disabled, !!item.savingTriggers, kind, item.title, problem, pending].join('|')
  if (toggle.dataset.status === signature) return
  toggle.dataset.status = signature
  toggle.setAttribute('aria-label', `「${item.title}」自动触发`)
  toggle.setAttribute('aria-checked', String(enabled))
  toggle.classList.toggle('has-errors', !!problem)
  toggle.disabled = disabled
  toggle.setAttribute('aria-disabled', String(disabled || !!item.savingTriggers))
  toggle.dataset.tooltip = problem ? `${enabled ? kind + '触发暂停' : '无法开启' + kind + '触发'}：${problem}` :
    pending ? '请等待画布保存并检查通过' : enabled ? '关闭自动触发' : '开启自动触发'
}

function updateStatus(row, item, state) {
  const info = state.overview.get(item.id)
  const interrupted = row.parentElement.querySelector('.fx-interrupted')
  interrupted.disabled = row.disabled
  updateInterruption(interrupted, item, info)
  const current = item === state.workflow
  const automatic = hasAutomaticTrigger(item) || hasCanvasAutomation(current ? state.draft : item.edit?.draft)
  const enabled = item.triggersEnabled !== false
  const issue = item.check?.issues?.[0]
  const warning = issue ? `「${issue.nodeId}」${issue.message}` : item.check?.incompleteReason ? '请添加执行步骤' : ''
  const problem = current ? scheduleProblem(state) : item.triggers?.some(trigger => trigger.type !== 'manual') && warning
  updateTriggerSwitch(row, item, automatic, problem)
  const pending = isPendingEnable(item)
  const mode = !automatic ? '手动' : pending ? '待手动开启' : !enabled ? '已停用' : problem ? '已暂停' : '已启用'
  const active = { running: '运行中', waiting: '等待中', retry_wait: '等待重试' }[info?.status] || ''
  const next = automatic && enabled && !warning && !problem && info?.nextRunAt ? nextRunText(info.nextRunAt) : ''
  const signature = [mode, active, next, warning].join('|')
  if (row.dataset.status === signature) return
  row.dataset.status = signature
  titleDetails.set(row, () => [
    ['工作流 ID', item.id],
    warning && ['编译错误', warning],
    pending && ['依赖已恢复', '右键选择「开启」或「保持停用」'],
  ].filter(Boolean))
  row.querySelector('.fx-workflow-status').replaceChildren(
    pending
      ? h('span', { class: 'is-pending-enable' }, icon('pause', 13), mode)
      : h('span', { class: automatic && enabled && !problem ? 'is-enabled' : '', text: mode }),
    ...(warning ? [h('span', { class: 'fx-workflow-warning', 'aria-label': `编译错误，${warning}` },
      icon('warning', 14), '编译错误')] : []),
    ...(active ? [h('span', { class: `is-${info.status}`, text: active })] : []),
    ...(next ? [h('time', { datetime: info.nextRunAt, text: next })] : []),
  )
}

export function updateSelectedWorkflowStatus({ state, tree }) {
  const row = tree?.querySelector('.fx-workflow-row[aria-current]')
  if (row && row.dataset.workflowId === state.workflow?.id) updateStatus(row, state.workflow, state)
}

// Keep the row and switch mounted across polls and saves to preserve scroll and focus.
export function updateWorkflowStatuses(app) {
  const { state, tree } = app
  const badge = app.rootEl?.querySelector('.fx-interrupted')
  if (badge && state.workflow) updateInterruption(badge, state.workflow, state.overview.get(state.workflow.id))
  if (!tree) return
  const items = new Map(state.workflows.map((item) => [item.id, item]))
  for (const row of tree.querySelectorAll('[data-workflow-id]')) {
    const item = items.get(row.dataset.workflowId)
    if (item) updateStatus(row, item, state)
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
    action('rename-workflow', 'edit', '重命名'),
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

function workflowRow(state, item) {
  const row = h('button', {
    class: 'fx-workflow-row', 'data-action': 'select-workflow', 'data-workflow-id': item.id,
    'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-keyshortcuts': 'Shift+F10',
  }, icon('graph', 16),
  h('span', { class: 'fx-workflow-name', 'data-scroll-title': '' }, h('bdi')),
  h('span', { class: 'fx-workflow-status' }))
  return h('div', { class: 'fx-workflow-item' }, row, interruptionButton(state, item))
}

export function renderWorkflowTree(app) {
  const { state, tree } = app
  if (!tree) return
  const scroll = tree.scrollTop
  if (!tree.firstElementChild) {
    tree.append(h('div', { class: 'fx-workflow-actions' },
      h('button', { class: 'fx-workflow-new', 'data-action': 'new-workflow' }, icon('plus'), h('span')),
      h('button', {
        class: 'fx-workflow-new', 'data-action': 'import-workflow',
        'aria-label': '导入工作流或插件', 'data-tooltip': '选择工作流或插件文件，可多选。也可将文件和插件目录一起拖入窗口',
      }, icon('upload'), '导入')))
  }
  const actions = tree.firstElementChild
  actions.querySelector('span').textContent = state.busy === 'create' ? '正在添加…' : '添加工作流'
  for (const button of actions.children) button.disabled = state.loading || state.busy !== null

  // Insert discoveries around existing rows without detaching a focused rename field.
  const existing = new Map([...tree.querySelectorAll('[data-workflow-id]')].map(row => [row.dataset.workflowId, row.parentElement]))
  const rows = state.workflows.map(item => {
    const container = existing.get(item.id) || workflowRow(state, item)
    existing.delete(item.id)
    const row = container.firstElementChild
    if (item.id === state.workflow?.id) row.setAttribute('aria-current', 'page')
    else row.removeAttribute('aria-current')
    row.disabled = state.busy !== null
    const name = row.querySelector('bdi')
    const title = item.title || item.id
    if (name.textContent !== title) name.textContent = title
    updateStatus(row, item, state)
    return container
  })
  for (const container of existing.values()) container.remove()
  let next = actions.nextElementSibling
  for (const container of rows) {
    if (container !== next) tree.insertBefore(container, next)
    else next = next.nextElementSibling
  }
  tree.scrollTop = scroll
}
