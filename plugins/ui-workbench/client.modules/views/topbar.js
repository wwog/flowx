import { canvasEl } from '../canvas/viewport.js'
import { shortRev } from '../shared/format.js'
import { h } from '../ui/dom.js'

export function updateLive(app) {
  const { state } = app
  const live = app.rootEl && app.rootEl.querySelector('[data-live]')
  if (!live) return
  live.classList.toggle('online', state.sseConnected)
  const text = live.querySelector('[data-live-text]')
  if (text) text.textContent = state.sseConnected ? 'SSE 实时已连接' : '轮询兜底（2s）'
}

export function updateDirtyIndicator(app) {
  const { state } = app
  if (!app.rootEl) return
  const indicator = app.rootEl.querySelector('[data-save-state]')
  if (indicator) {
    indicator.textContent = state.dirty ? '● 未保存' : '已保存'
    indicator.style.color = state.dirty ? '#f0b45a' : '#6c7180'
  }
  const saveButton = app.rootEl.querySelector('[data-action="save"]')
  if (saveButton) saveButton.disabled = !state.draft || !state.dirty || state.busy !== null
}

export function renderTopbar(state) {
  const workflow = state.workflow
  const options = state.workflows.map((item) =>
    h(
      'option',
      { value: item.id, selected: item.id === state.selectedWorkflowId },
      item.graph ? item.title || item.id : `${item.title || item.id} · TS`,
    ),
  )
  const meta = workflow
    ? `${workflow.id} · ${shortRev(workflow.revision || '')}${workflow.graph ? '' : ' · TS 脚本'}`
    : ''
  return h(
    'header',
    { class: 'fx-topbar' },
    h(
      'div',
      { class: 'fx-top-workflow' },
      h(
        'select',
        {
          class: 'fx-workflow-select',
          'data-workflow-select': '',
          title: '选择工作流',
        },
        options,
      ),
      h('span', { class: 'fx-wf-meta', text: meta }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'new-workflow',
        text: '＋ 新建',
        title: '新建画布工作流',
      }),
    ),
    h('div', { class: 'fx-top-spacer' }),
    h(
      'div',
      { class: 'fx-top-actions' },
      h(
        'span',
        { class: `fx-live${state.sseConnected ? ' online' : ''}`, 'data-live': '' },
        h('span', { class: 'fx-live-dot' }),
        h('span', { 'data-live-text': '', text: state.sseConnected ? 'SSE 实时已连接' : '轮询兜底（2s）' }),
      ),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'open-history',
        title: '在画布中查看一次运行历史、逐步回放每个步骤',
        text: '运行历史',
      }),
      h('span', { class: 'fx-save-state', 'data-save-state': '', text: state.dirty ? '● 未保存' : '已保存' }),
      h('button', {
        class: 'fx-btn',
        'data-action': 'save',
        text: '保存',
        disabled: !state.draft || !state.dirty || state.busy !== null,
        title: '保存到 definition（服务端生成并编译 TS）',
      }),
      h('button', {
        class: 'fx-btn fx-btn-primary',
        'data-action': 'run',
        text: state.busy === 'run' ? '运行中…' : '▶ 手动运行',
        disabled: !state.workflow || state.busy !== null,
        title: '手动执行当前工作流（跳过触发器）',
      }),
    ),
  )
}

export function updateToolState(app) {
  const { state } = app
  const canvas = canvasEl(app)
  if (canvas) canvas.classList.toggle('hand-mode', state.tool === 'hand')
  const hand = app.rootEl && app.rootEl.querySelector('[data-hand]')
  if (hand) hand.classList.toggle('active', state.tool === 'hand')
}
