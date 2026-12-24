import { h } from '@flowx/client-modules/ui'
import { hasAutomaticTrigger } from '../model/workflow.js'
import { scheduleProblem } from '../model/diagnostics.js'
import { icon } from '../ui/icons.js'
import { activeRun } from '../model/history.js'
import { renderCancelRun, renderRunPanel } from './run-panel.js'
import { interruptionButton } from './interrupted.js'

function setSaveStatus(status, edit) {
  const error = edit?.error
  status.classList.toggle('error', Boolean(error))
  status.title = error?.message || ''
  if (error?.conflict) {
    status.replaceChildren('版本冲突，', h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'save-draft-copy', text: '另存为副本',
    }))
    return
  }
  status.textContent = error ? '自动保存失败' : edit ? '正在保存…' : ''
}

export function updateSaveStatus(app) {
  const status = app.rootEl?.querySelector('.fx-save-status')
  if (status) setSaveStatus(status, app.state.workflow?.edit)
}

export function showTriggerSwitch(state) {
  return hasAutomaticTrigger(state.workflow) ||
    state.draft?.nodes.some((node) => node.type.startsWith('trigger.') && node.type !== 'trigger.manual')
}

export function renderTriggerSwitch(state) {
  if (!showTriggerSwitch(state)) return null
  const enabled = state.workflow.triggersEnabled
  const problem = scheduleProblem(state)
  const pending = !enabled && state.workflow.edit && state.draft?.nodes.some(node => node.type === 'trigger.schedule')
  const blocked = !enabled && !!problem
  return h('button', {
    class: 'fx-trigger-switch' + (problem ? ' has-errors' : ''), 'data-action': 'toggle-triggers', role: 'switch',
    'aria-checked': String(enabled), 'aria-label': '自动触发',
    disabled: state.busy !== null || Boolean(state.workflow.edit?.confirmStop || pending || blocked),
    title: problem ? `${enabled ? '定时触发暂停' : '无法开启定时触发'}：${problem}` :
      pending ? '请等待画布保存并检查通过' : enabled ? '关闭自动触发' : '开启自动触发',
  }, h('span', { class: 'fx-switch-track' }), problem ? (enabled ? '已暂停' : '需修复') : enabled ? '已开启' : '已关闭')
}

function renderActiveRun(state) {
  const run = activeRun(state.runs, state.pendingRun?.runId)
  return h('div', { class: 'fx-active-run', 'data-active-run': '' }, run && [
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'open-history',
      'data-run-id': run.runId, text: '查看运行',
    }),
    renderCancelRun(run),
  ])
}

export function updateActiveRun(app) {
  app.rootEl.querySelector('[data-active-run]')?.replaceWith(renderActiveRun(app.state))
}

function runButton(state) {
  const running = state.busy === 'run' || !!state.pendingRun
  return h('button', {
    class: 'fx-btn fx-btn-primary', 'data-action': 'run',
    disabled: !state.workflow || state.busy !== null || running,
    title: '手动执行当前工作流（跳过触发器）',
  }, icon('play', 14), running ? '运行中…' : '手动运行')
}

// Keep the mounted canvas, form fields and viewport intact for short runs.
export function updateRunControls(app) {
  const { rootEl, state } = app
  if (!rootEl || state.history.open) return
  rootEl.querySelector('[data-action="run"]')?.replaceWith(runButton(state))
  const menu = rootEl.querySelector('[data-action="run-menu"]')
  if (menu) menu.disabled = !!state.busy || !!state.pendingRun
}

export function renderTopbar(state) {
  const status = h('span', { class: 'fx-save-status', role: 'status' })
  setSaveStatus(status, state.workflow?.edit)
  return h('header', { class: 'fx-topbar fx-editor-actions' },
    state.workflow && h('label', { class: 'fx-workflow-title', title: '点击修改工作流名称' },
      h('input', {
        'data-workflow-title': state.workflow.id, 'aria-label': '工作流名称',
        value: state.workflow.title, disabled: state.busy !== null, autocomplete: 'off',
        onfocus: (event) => event.target.select(),
        onkeydown: (event) => {
          if (event.isComposing || !['Escape', 'Enter'].includes(event.key)) return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') event.target.value = state.workflow.title
          event.target.blur()
        },
      }), icon('edit', 14)),
    status,
    h('div', { class: 'fx-top-actions' },
      state.workflow && interruptionButton(state, state.workflow),
      h('button', {
        class: 'fx-btn fx-btn-ghost', 'data-action': 'toggle-runpanel',
        'aria-expanded': String(state.runPanelOpen), disabled: !state.workflow,
      }, icon('history'), '执行历史'),
      h('div', { 'data-run-slot': '', 'data-no-drag': '' }, renderRunPanel(state)),
      renderTriggerSwitch(state),
      renderActiveRun(state),
      runButton(state),
    ),
  )
}
