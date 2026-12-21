import { hasAutomaticTrigger } from '../model/workflow.js'
import { canvasEl } from '../canvas/viewport.js'
import { icon } from '../ui/icons.js'
import { renderRunPanel } from './run-panel.js'
import { h } from '../ui/dom.js'

export function updateDirtyIndicator(app) {
  const { state } = app
  if (!app.rootEl) return
  const saveButton = app.rootEl.querySelector('[data-action="save"]')
  if (saveButton) {
    saveButton.hidden = !state.dirty
    saveButton.disabled = state.busy !== null
  }
}

export function renderTriggerSwitch(state) {
  const workflow = state.workflow
  const automatic = hasAutomaticTrigger(workflow) ||
    state.draft?.nodes.some((node) => node.type.startsWith('trigger.') && node.type !== 'trigger.manual')
  if (!automatic) return null
  const enabled = workflow.triggersEnabled
  return h('button', {
    class: 'fx-trigger-switch', 'data-action': 'toggle-triggers', role: 'switch',
    'aria-checked': String(enabled), 'aria-label': '自动触发', disabled: state.busy !== null,
    title: enabled ? '关闭自动触发' : '开启自动触发',
  }, h('span', { class: 'fx-switch-track' }), enabled ? '已开启' : '已关闭')
}

export function renderTopbar(state) {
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
    h('div', { class: 'fx-top-actions' },
      h('button', {
        class: 'fx-btn fx-btn-ghost', 'data-action': 'toggle-runpanel',
        'aria-expanded': String(state.runPanelOpen), disabled: !state.workflow,
      }, icon('history'), '执行历史'),
      h('div', { 'data-run-slot': '' }, renderRunPanel(state)),
      renderTriggerSwitch(state),
      h('button', {
        class: 'fx-btn fx-btn-primary', 'data-action': 'run',
        disabled: !state.workflow || state.busy !== null,
        title: '手动执行当前工作流（跳过触发器）',
      }, icon('play', 14), state.busy === 'run' ? '运行中…' : '手动运行'),
    ),
  )
}

export function updateToolState(app) {
  const { state } = app
  const canvas = canvasEl(app)
  if (canvas) canvas.classList.toggle('hand-mode', state.tool === 'hand')
  const hand = app.rootEl && app.rootEl.querySelector('[data-hand]')
  if (hand) hand.setAttribute('aria-pressed', String(state.tool === 'hand'))
}
