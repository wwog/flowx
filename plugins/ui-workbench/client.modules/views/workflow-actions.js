import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { icon } from '../ui/icons.js'
import { activeRun } from '../model/history.js'
import { renderCancelRun, renderRunPanel } from './run-panel.js'
import { interruptionButton } from './interrupted.js'

function setSaveStatus(status, edit) {
  const error = edit?.error
  status.classList.toggle('error', Boolean(error))
  const label = error ? t('自动保存失败') : edit ? t('正在保存…') : ''
  const state = error?.conflict ? 'conflict' : label
  if (status.dataset.state === state) return
  status.dataset.state = state
  status.setAttribute('aria-live', error ? 'polite' : 'off')
  if (error?.conflict) {
    status.replaceChildren(h('span', { class: 'fx-conflict-label', text: t('版本冲突，') }), h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'save-draft-copy',
      'data-tooltip': t('版本冲突，另存为副本'), 'aria-label': t('另存为副本'),
    }, icon('copy'), h('span', { text: t('另存为副本') })))
    return
  }
  if (label) status.replaceChildren(icon(error ? 'warning' : 'save'), h('span', { text: label }))
  else status.replaceChildren()
}

export function updateSaveStatus(app) {
  const status = app.rootEl?.querySelector('.fx-save-status')
  if (status) setSaveStatus(status, app.state.workflow?.edit)
}

function renderActiveRun(state) {
  const run = activeRun(state.runs, state.pendingRun?.runId)
  return h('div', { class: 'fx-active-run', 'data-active-run': '' }, run && [
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'open-history',
      'data-run-id': run.runId, 'data-tooltip': '', 'aria-label': t('查看运行'),
    }, icon('view'), h('span', { text: t('查看运行') })),
    renderCancelRun(run),
  ])
}

export function updateActiveRun(app) {
  const controls = app.rootEl.querySelector('[data-active-run]')
  if (!controls) return
  const { runs, pendingRun } = app.state
  const id = activeRun(runs, pendingRun?.runId)?.runId
  if (controls.firstElementChild?.dataset.runId !== id) controls.replaceWith(renderActiveRun(app.state))
}

function setRunButton(button, state) {
  const running = state.busy === 'run' || !!state.pendingRun
  const label = running ? t('运行中…') : t('触发')
  button.disabled = !state.workflow || state.busy !== null || running
  button.setAttribute('aria-label', label)
  button.dataset.tooltip = running ? label : t('触发工作流（跳过触发器）')
  button.lastElementChild.textContent = label
}

// Keep the mounted canvas, form fields and viewport intact for short runs.
export function updateRunControls(app) {
  const { rootEl, state } = app
  if (!rootEl || state.history.open) return
  const button = rootEl.querySelector('[data-action="run"]')
  if (button) setRunButton(button, state)
  const menu = rootEl.querySelector('[data-action="run-menu"]')
  if (menu) menu.disabled = !!state.busy || !!state.pendingRun
}

export function renderWorkflowActions(state) {
  const status = h('span', { class: 'fx-save-status', role: 'status' })
  setSaveStatus(status, state.workflow?.edit)
  const run = h('button', {
    type: 'button', class: 'fx-btn fx-btn-sm fx-btn-primary', 'data-action': 'run',
  }, icon('play', 13), h('span'))
  setRunButton(run, state)
  return [
    h('button', {
      type: 'button', class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'toggle-runpanel',
      'aria-expanded': String(state.runPanelOpen), 'aria-label': t('历史'), 'data-tooltip': '',
    }, icon('history'), h('span', { text: t('历史') })),
    run,
    h('div', { class: 'fx-workflow-feedback' }, status,
      state.workflow && interruptionButton(state, state.workflow), renderActiveRun(state)),
    h('div', { 'data-run-slot': '', 'data-no-drag': '' }, renderRunPanel(state)),
  ]
}
