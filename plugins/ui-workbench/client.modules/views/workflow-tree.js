import { t } from '../locale.js'
import { h, titleDetails } from '@flowx/client-modules/ui'
import { hasAutomaticTrigger, isPendingEnable } from '../model/workflow.js'
import { hasCanvasAutomation, issueText, scheduleProblem } from '../model/diagnostics.js'
import { icon } from '../ui/icons.js'
import { interruptionButton, updateInterruption } from './interrupted.js'

function nextRunText(iso) {
  const date = new Date(iso)
  const today = date.toDateString() === new Date().toDateString()
  const time = date.toLocaleTimeString(t.tag, { hour12: false })
  return t('下次 {date}{time} 运行', { date: today ? '' : `${date.getMonth() + 1}/${date.getDate()} `, time })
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
  const kind = item.triggers?.some(trigger => trigger.type === 'schedule') ? t('定时') : t('自动')
  const disabled = Boolean(row.disabled || item.edit?.confirmStop || pending || (!enabled && problem))
  const signature = [enabled, disabled, !!item.savingTriggers, kind, item.title, problem, pending].join('|')
  if (toggle.dataset.status === signature) return
  toggle.dataset.status = signature
  toggle.setAttribute('aria-label', t('「{title}」自动触发', { title: item.title }))
  toggle.setAttribute('aria-checked', String(enabled))
  toggle.classList.toggle('has-errors', !!problem)
  toggle.disabled = disabled
  toggle.setAttribute('aria-disabled', String(disabled || !!item.savingTriggers))
  toggle.dataset.tooltip = problem ? `${enabled ? kind + t('触发暂停') : t('无法开启') + kind + t('触发')}：${problem}` :
    pending ? t('请等待画布保存并检查通过') : enabled ? t('关闭自动触发') : t('开启自动触发')
}

function updateStatus(row, item, state) {
  const info = state.overview.get(item.id)
  updateInterruption(row.parentElement.querySelector('.fx-interrupted'), item, state)
  const current = item === state.workflow
  const automatic = hasAutomaticTrigger(item) || hasCanvasAutomation(current ? state.draft : item.edit?.draft)
  const enabled = item.triggersEnabled !== false
  const issue = item.check?.issues?.[0]
  const warning = issue ? `「${issue.nodeId}」${issueText(issue)}` : item.check?.incompleteReason ? t('请添加执行步骤') : ''
  const problem = current ? scheduleProblem(state) : item.triggers?.some(trigger => trigger.type !== 'manual') && warning
  updateTriggerSwitch(row, item, automatic, problem)
  const pending = isPendingEnable(item)
  const mode = !automatic ? t('手动') : pending ? t('待手动开启') : !enabled ? t('已停用') : problem ? t('已暂停') : t('已启用')
  const active = { running: t('运行中'), waiting: t('等待中'), retry_wait: t('等待重试') }[info?.status] || ''
  const next = automatic && enabled && !warning && !problem && info?.nextRunAt ? nextRunText(info.nextRunAt) : ''
  const signature = [mode, active, next, warning].join('|')
  if (row.dataset.status === signature) return
  row.dataset.status = signature
  titleDetails.set(row, () => [
    [t('工作流 ID'), item.id],
    warning && [t('编译错误'), warning],
    pending && [t('依赖已恢复'), t('右键选择「开启」或「保持停用」')],
  ].filter(Boolean))
  row.querySelector('.fx-workflow-status').replaceChildren(
    pending
      ? h('span', { class: 'is-pending-enable' }, icon('pause', 13), mode)
      : h('span', { class: automatic && enabled && !problem ? 'is-enabled' : '', text: mode }),
    ...(warning ? [h('span', { class: 'fx-workflow-warning', 'aria-label': t('编译错误，{warning}', { warning }) },
      icon('warning', 14), t('编译错误'))] : []),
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
  if (badge && state.workflow) updateInterruption(badge, state.workflow, state)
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
  const menu = h('div', { class: 'fx-workflow-menu', role: 'menu', 'aria-label': t('工作流操作') },
    ...(isPendingEnable(workflow) ? [
      action('enable-workflow', 'play', t('开启')),
      action('keep-disabled', 'pause', t('保持停用')),
    ] : []),
    action('rename-workflow', 'edit', t('重命名')),
    action('copy-workflow-id', 'copy', t('复制工作流 ID')),
    action('clone-workflow', 'clone', t('克隆工作流')),
    action('export-workflow', 'download', t('导出工作流')),
    action('delete-workflow', 'trash', t('删除工作流')))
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

// Only the static markup is cloned. Events are delegated to the tree.
function rowTemplate() {
  const row = h('button', {
    class: 'fx-workflow-row', 'data-action': 'select-workflow',
    'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-keyshortcuts': 'Shift+F10',
  }, icon('graph', 16),
  h('span', { class: 'fx-workflow-name', 'data-scroll-title': '' }, h('bdi')),
  h('span', { class: 'fx-workflow-status' }))
  return h('div', { class: 'fx-workflow-item' }, row, interruptionButton())
}

export function renderWorkflowTree(app) {
  const { state, tree } = app
  if (!tree) return
  const scroll = tree.scrollTop
  if (!tree.firstElementChild) {
    tree.append(h('div', { class: 'fx-workflow-actions' },
      h('button', { class: 'fx-workflow-new', 'data-action': 'new-workflow' }, icon('plus'), h('span')),
      h('button', { class: 'fx-workflow-new', 'data-action': 'import-workflow' }, icon('upload'), h('span'))))
  }
  const actions = tree.firstElementChild
  const upload = actions.lastElementChild
  if (upload.dataset.locale !== t.language) {
    upload.dataset.locale = t.language
    upload.setAttribute('aria-label', t('导入工作流或插件'))
    upload.dataset.tooltip = t('选择工作流或插件文件，可多选。也可将文件和插件目录一起拖入窗口')
    upload.lastElementChild.textContent = t('导入')
  }
  actions.querySelector('span').textContent = state.busy === 'create' ? t('正在添加…') : t('添加工作流')
  for (const button of actions.children) button.disabled = state.loading || state.busy !== null

  const open = app.get?.('agent.workflows')
  let builtin = tree.querySelector('[data-personal-workflows]')
  if (open) {
    if (!builtin) {
      builtin = h('button', { class: 'fx-workflow-new', type: 'button', 'data-personal-workflows': '' }, icon('graph', 16), h('span'))
      actions.after(builtin)
    }
    builtin.onclick = open
    builtin.lastElementChild.textContent = t('PA 内置工作流')
    builtin.disabled = state.busy !== null
  } else builtin?.remove()

  // Insert discoveries around existing rows without detaching a focused rename field.
  const existing = new Map([...tree.querySelectorAll('[data-workflow-id]')].map(row => [row.dataset.workflowId, row.parentElement]))
  let template
  const rows = state.workflows.map(item => {
    let container = existing.get(item.id)
    if (!container) {
      template ??= rowTemplate()
      container = template.cloneNode(true)
      container.firstElementChild.dataset.workflowId = item.id
    }
    existing.delete(item.id)
    const row = container.firstElementChild
    if (item.id === state.workflow?.id) {
      if (!row.hasAttribute('aria-current')) row.setAttribute('aria-current', 'page')
    } else if (row.hasAttribute('aria-current')) row.removeAttribute('aria-current')
    if (row.disabled !== (state.busy !== null)) row.disabled = state.busy !== null
    const name = row.querySelector('bdi')
    const title = item.title || item.id
    if (name.textContent !== title) name.textContent = title
    updateStatus(row, item, state)
    return container
  })
  for (const container of existing.values()) container.remove()
  let next = (open ? builtin : actions).nextElementSibling
  for (const container of rows) {
    if (container !== next) tree.insertBefore(container, next)
    else next = next.nextElementSibling
  }
  if (scroll) tree.scrollTop = scroll
}
