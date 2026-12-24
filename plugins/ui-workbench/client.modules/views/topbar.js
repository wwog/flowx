import { h } from '@flowx/client-modules/ui'
import { icon } from '../ui/icons.js'
import { activeRun } from '../model/history.js'
import { renderCancelRun, renderRunPanel } from './run-panel.js'
import { interruptionButton } from './interrupted.js'

function setSaveStatus(status, edit) {
  const error = edit?.error
  status.classList.toggle('error', Boolean(error))
  const label = error ? '自动保存失败' : edit ? '正在保存…' : ''
  status.title = error?.message || label
  if (error?.conflict) {
    status.replaceChildren(h('span', { class: 'fx-conflict-label', text: '版本冲突，' }), h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'save-draft-copy',
      title: '版本冲突，另存为副本', 'aria-label': '另存为副本',
    }, icon('copy'), h('span', { text: '另存为副本' })))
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
      'data-run-id': run.runId, title: '查看运行', 'aria-label': '查看运行',
    }, icon('view'), h('span', { text: '查看运行' })),
    renderCancelRun(run),
  ])
}

export function updateActiveRun(app) {
  app.rootEl.querySelector('[data-active-run]')?.replaceWith(renderActiveRun(app.state))
}

function runButton(state) {
  const running = state.busy === 'run' || !!state.pendingRun
  const label = running ? '运行中…' : '手动运行'
  return h('button', {
    class: 'fx-btn fx-btn-primary', 'data-action': 'run',
    disabled: !state.workflow || state.busy !== null || running,
    'aria-label': label, title: running ? label : '手动运行（跳过触发器）',
  }, icon('play', 14), h('span', { text: label }))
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
    state.workflow && h('label', { class: 'fx-workflow-title' },
      h('span', { class: 'fx-title-field' }, h('input', {
        'data-workflow-title': state.workflow.id, 'data-scroll-title': '', 'aria-label': '工作流名称',
        value: state.workflow.title, disabled: state.busy !== null, autocomplete: 'off',
        onfocus: (event) => event.target.select(),
        onkeydown: (event) => {
          if (event.isComposing || !['Escape', 'Enter'].includes(event.key)) return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') event.target.value = state.workflow.title
          event.target.blur()
        },
      })), icon('edit', 14)),
    status,
    h('div', { class: 'fx-top-actions' },
      state.workflow && interruptionButton(state, state.workflow),
      h('button', {
        class: 'fx-btn fx-btn-ghost', 'data-action': 'toggle-runpanel',
        'aria-expanded': String(state.runPanelOpen), disabled: !state.workflow,
        'aria-label': '执行历史', title: '执行历史',
      }, icon('history'), h('span', { text: '执行历史' })),
      h('div', { 'data-run-slot': '', 'data-no-drag': '' }, renderRunPanel(state)),
      renderActiveRun(state),
      runButton(state),
    ),
  )
}
