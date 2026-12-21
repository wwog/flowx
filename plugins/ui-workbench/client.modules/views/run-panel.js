import { STATUS_LABELS, formatTime, pretty, summarizeEvent, triggerLabel } from '../shared/format.js'
import { h } from '../ui/dom.js'

function renderRunEvents(state) {
  const events = state.latestEvents || []
  if (events.length === 0) return h('div', { class: 'fx-run-empty', text: '等待事件…' })
  const list = h('div', { class: 'fx-run-events' })
  for (const event of events.slice(-26)) {
    const errorEvent = event.type === 'step/failed' || event.type === 'run/failed' || event.type === 'run/interrupted'
    const text = summarizeEvent(event)
    list.appendChild(
      h(
        'div',
        { class: `fx-run-event${errorEvent ? ' err' : ''}` },
        h('span', { class: 'fx-run-event-type', text: `#${event.seq} ${event.type}` }),
        text ? h('span', { class: 'fx-run-event-text', text, title: text }) : null,
      ),
    )
  }
  return list
}

export function renderRunPanel(state) {
  const run = state.latestRun
  if (!run) {
    if (!state.runPanelOpen) return null
    return h(
      'div',
      { class: 'fx-runpanel', 'data-run-panel': '' },
      h(
        'div',
        { class: 'fx-run-head' },
        h('div', { class: 'fx-run-head-title', text: '最近运行' }),
        h('div', { class: 'fx-run-head-spacer' }),
        h('button', { class: 'fx-icon-btn', 'data-action': 'toggle-runpanel', title: '收起', text: '×' }),
      ),
      h(
        'div',
        { class: 'fx-run-body' },
        h(
          'div',
          { class: 'fx-run-empty' },
          '还没有运行。点右上角「手动运行」执行这个工作流（手动执行会跳过触发器）。',
        ),
      ),
    )
  }
  const collapsed = !state.runPanelOpen
  const wait = run.wait
  const body = []
  if (!collapsed) {
    body.push(
      h(
        'div',
        { class: 'fx-run-meta' },
        h('code', { text: run.runId }),
        h('span', { text: triggerLabel(run) }),
        h('span', { text: formatTime(run.updatedAt || run.createdAt) }),
      ),
    )
    if (run.error) {
      body.push(h('div', { class: 'fx-run-head-title', text: '错误' }))
      body.push(h('pre', { class: 'fx-run-output', text: pretty(run.error) }))
    }
    if (run.output !== undefined) {
      body.push(h('div', { class: 'fx-run-head-title', text: '输出' }))
      body.push(h('pre', { class: 'fx-run-output', text: pretty(run.output) }))
    }
    if (wait) {
      body.push(
        h(
          'div',
          { class: 'fx-run-wait' },
          h('div', { class: 'fx-run-head-title', text: `等待人工应答 · ${wait.node || 'wait'} · call #${wait.callIndex ?? ''}` }),
          h('pre', { class: 'fx-run-output', text: pretty(wait.payload) }),
          h('textarea', {
            class: 'fx-run-input',
            'data-resume-input': '',
            placeholder: '应答 JSON，例如 true',
            text: state.resumeText,
          }),
          h('div', { class: 'fx-run-actions' }, h('button', {
            class: 'fx-btn fx-btn-primary fx-btn-sm',
            'data-action': 'resume-wait',
            text: '提交应答',
          })),
        ),
      )
    }
    body.push(h('div', { class: 'fx-run-head-title', text: '步骤 / 日志' }))
    body.push(renderRunEvents(state))
    const actions = [h('button', { class: 'fx-btn fx-btn-sm', 'data-action': 'refresh-runs', text: '刷新' })]
    if (['running', 'waiting', 'interrupted'].includes(run.status)) {
      actions.push(h('button', { class: 'fx-btn fx-btn-danger fx-btn-sm', 'data-action': 'cancel-run', text: '取消运行' }))
    }
    if (run.status === 'interrupted') {
      actions.push(h('button', { class: 'fx-btn fx-btn-primary fx-btn-sm', 'data-action': 'retry-run', text: '人工重试' }))
    }
    body.push(h('div', { class: 'fx-run-actions' }, actions))
  }
  return h(
    'div',
    { class: `fx-runpanel${collapsed ? ' collapsed' : ''}`, 'data-run-panel': '' },
    h(
      'div',
      { class: 'fx-run-head' },
      h(
        'div',
        { class: 'fx-run-head-title' },
        h('span', { text: '最近运行' }),
        h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }),
        h('span', { class: 'fx-small fx-muted', text: triggerLabel(run) }),
      ),
      h('div', { class: 'fx-run-head-spacer' }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm fx-run-history-btn',
        'data-action': 'open-history',
        'data-run-id': run.runId,
        title: '在画布中查看本次运行的步骤和上下文',
        text: '历史画板',
      }),
      h('button', {
        class: 'fx-icon-btn',
        'data-action': 'toggle-runpanel',
        title: collapsed ? '展开' : '收起',
        text: collapsed ? '⌃' : '⌄',
      }),
    ),
    collapsed ? null : h('div', { class: 'fx-run-body' }, body),
  )
}
