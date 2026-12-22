import { selectedNode } from '../model/graph.js'
import { historyLoopLabel, historyStepOutcomeText, stepNodeTitle } from '../model/history.js'
import { normalizeHistorySteps } from '../model/trace.js'
import { STATUS_LABELS, formatDuration, pretty } from '../shared/format.js'
import { h } from '../ui/dom.js'

// The editor node inspector shows the selected node's latest run context, so
// the previous-step context is visible without opening the history canvas.
export function renderLatestRunContext(state, node) {
  const run = state.latestRun
  if (!run) return null
  const events = state.latestEvents || []
  const steps = normalizeHistorySteps(events, run.status)
  const mapped = steps.some((step) => step.graphNodeId)
  const nodes = state.draft?.nodes || []
  const occurrences = steps.filter((step) => step.graphNodeId === node.id)
  const children = [
    h(
      'div',
      { class: 'fx-node-run-context-head' },
      h('span', { class: 'fx-node-run-context-title', text: '最近运行 · 节点上下文' }),
      h('span', {
        class: `fx-badge ${run.status}`,
        text: STATUS_LABELS[run.status] || run.status,
      }),
      h('div', { class: 'fx-run-head-spacer' }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'open-history',
        'data-run-id': run.runId,
        title: '在画布中查看这次运行',
        text: '查看回放',
      }),
    ),
  ]
  if (!mapped && events.length > 0) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '这次运行没有节点级定位信息，可在执行历史里按步骤查看。',
      }),
    )
    return h('div', { class: 'fx-node-run-context', 'data-node-run-context': '' }, children)
  }
  if (occurrences.length === 0) {
    children.push(
      h('div', {
        class: 'fx-node-run-context-empty',
        text: '最近这次运行尚未执行到此节点。',
      }),
    )
    return h('div', { class: 'fx-node-run-context', 'data-node-run-context': '' }, children)
  }
  const step = occurrences.at(-1)
  const previous = steps[step.index - 1] || null
  children.push(
    h(
      'div',
      { class: 'fx-node-run-context-meta' },
      h('span', {
        class: `fx-badge ${step.status}`,
        text: STATUS_LABELS[step.status] || step.status,
      }),
      h('span', {
        class: 'fx-small fx-muted',
        text: [
          `call #${step.callIndex}`,
          step.loops?.length ? historyLoopLabel(state, step, nodes, true) : '',
          step.durationMs != null ? formatDuration(step.durationMs) : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }),
    ),
  )
  if (step.input !== undefined) {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label', text: '输入' }),
        h('pre', { class: 'fx-run-output fx-node-run-context-pre', 'data-section': 'input', text: pretty(step.input) }),
      ),
    )
  }
  if (step.status === 'completed') {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label', text: '输出' }),
        h('pre', {
          class: 'fx-run-output fx-node-run-context-pre',
          'data-section': 'output',
          text: step.output === undefined ? '—' : pretty(step.output),
        }),
      ),
    )
  } else if (step.status === 'failed') {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label fx-danger-text', text: '错误' }),
        h('pre', {
          class: 'fx-run-output fx-node-run-context-pre',
          'data-section': 'error',
          text: pretty(step.error || {}),
        }),
      ),
    )
  }
  if (previous) {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label', text: '上一步' }),
        h(
          'div',
          { class: 'fx-node-run-context-prev' },
          h('span', {
            class: 'fx-node-run-context-prev-title',
            text: `${stepNodeTitle(state, previous, nodes)} · call #${previous.callIndex}`,
          }),
          h('span', {
            class: 'fx-node-run-context-prev-text',
            text: historyStepOutcomeText(previous) || '（无输出）',
          }),
        ),
        h('div', {
          class: 'fx-history-note',
          text: '节点输入里的模板变量已按上一步 / 前置节点的实际输出解析。',
        }),
      ),
    )
  }
  return h('div', {
    class: 'fx-node-run-context', 'data-node-run-context': '',
    'data-step-key': JSON.stringify([run.runId, node.id, step.callIndex, step.attempt]),
  }, children)
}

export function refreshEditorNodeContext(app) {
  const { state } = app
  if (!app.rootEl || state.history.open) return
  const node = selectedNode(state)
  if (!node) return
  const slot = app.rootEl.querySelector('[data-node-run-context-slot]')
  if (!slot) return
  const content = renderLatestRunContext(state, node)
  const current = slot.firstElementChild
  if (current?.isEqualNode(content)) return
  if (!content) return slot.replaceChildren()

  // Another step may change the run badge while this step is still on screen.
  const positions = new Map()
  if (current?.dataset.stepKey && current.dataset.stepKey === content.dataset.stepKey) {
    for (const pre of current.querySelectorAll('pre[data-section]')) {
      positions.set(pre.dataset.section, [pre.scrollTop, pre.scrollLeft])
    }
  }
  slot.replaceChildren(content)
  for (const pre of content.querySelectorAll('pre[data-section]')) {
    const position = positions.get(pre.dataset.section)
    if (position) [pre.scrollTop, pre.scrollLeft] = position
  }
}
