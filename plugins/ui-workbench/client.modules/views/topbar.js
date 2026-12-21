import { hasAutomaticTrigger } from '../model/workflow.js'
import { icon } from '../ui/icons.js'
import { renderRunPanel } from './run-panel.js'
import { h } from '../ui/dom.js'

function setSaveStatus(status, edit) {
  const error = edit?.error
  status.classList.toggle('error', Boolean(error))
  status.title = error?.message || ''
  status.textContent = error
    ? (error.code === 'INVALID_GRAPH' ? '请检查连线，草稿仅在本标签页保留' : '自动保存失败，草稿仅在本标签页保留')
    : edit ? '正在保存…' : ''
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
  return h('button', {
    class: 'fx-trigger-switch', 'data-action': 'toggle-triggers', role: 'switch',
    'aria-checked': String(enabled), 'aria-label': '自动触发', disabled: state.busy !== null,
    title: enabled ? '关闭自动触发' : '开启自动触发',
  }, h('span', { class: 'fx-switch-track' }), enabled ? '已开启' : '已关闭')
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
