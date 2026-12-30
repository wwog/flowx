import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { selectedNode } from '../model/graph.js'
import { historyLoopLabel, historyStepOutcomeText, stepNodeTitle } from '../model/history.js'
import { STATUS_LABELS, formatDuration, pretty, shortRev, triggerLabel } from '../shared/format.js'

function field(section, label, value) {
  const live = section === 'live'
  return h('div', { class: 'fx-node-run-context-block' },
    h('div', { class: 'fx-node-run-context-label' + (section === 'error' ? ' fx-danger-text' : ''), text: label }),
    h('pre', {
      class: 'fx-run-output fx-node-run-context-pre',
      ...(live ? { 'data-live-output': '', 'aria-label': label } : { 'data-section': section }),
      text: live ? '' : value === undefined ? '—' : pretty(value),
    }))
}

function stepContext(state, step) {
  const { run, steps } = state.latest
  const nodes = state.draft.nodes
  const previous = steps[step.index - 1]
  const meta = [`call #${step.callIndex}`, historyLoopLabel(state, step, nodes, true), formatDuration(step.durationMs)]
  const live = step.status === 'running' && step.nodeType === 'bash' && state.pendingRun?.runId === run.runId
  return [
    h('div', { class: 'fx-node-run-context-meta' }, badge(step.status),
      h('span', { class: 'fx-small fx-muted', text: meta.filter(Boolean).join(' · ') })),
    step.input !== undefined && field('input', t('输入'), step.input),
    step.status === 'completed' && field('output', t('输出'), step.output),
    step.status === 'failed' && field('error', t('错误'), step.error || {}),
    live && field('live', t('实时输出')),
    previous && h('div', { class: 'fx-node-run-context-block' },
      h('div', { class: 'fx-node-run-context-label', text: t('上一步') }),
      h('div', { class: 'fx-node-run-context-prev' },
        h('span', { class: 'fx-node-run-context-prev-title', text: `${stepNodeTitle(state, previous, nodes)} · call #${previous.callIndex}` }),
        h('span', { class: 'fx-node-run-context-prev-text', text: historyStepOutcomeText(previous) || t('（无输出）') })),
      h('div', { class: 'fx-history-note', text: t('节点输入里的模板变量已按上一步 / 前置节点的实际输出解析。') })),
  ]
}

// Template evaluation or a loop controller can finish without a step event.
function withoutStep(run, targeted) {
  if (targeted && run.status === 'completed') return field('output', t('输出'), run.output)
  if (!targeted || !run.error) return h('div', { class: 'fx-node-run-context-empty', text: t('最近这次运行尚未执行到此节点。') })
  return [
    h('div', { class: 'fx-danger-text', text: run.error.message }),
    run.error.code === 'GRAPH_TEMPLATE_ERROR' && run.target.mode === 'only' &&
      h('div', { class: 'fx-history-note', text: run.target.reuseRunId
        ? t('上次运行缺少所需变量，请检查模板或选择「运行到此节点」。')
        : t('需要上游变量时，可勾选「复用上次运行的上游数据」或选择「运行到此节点」。') }),
  ]
}

function badge(status) {
  return h('span', { class: 'fx-badge ' + status, text: STATUS_LABELS[status] || status })
}

export function renderLatestRunContext(state, node) {
  if (!state.latest) return null
  const { run, byNode } = state.latest
  const step = byNode.get(node.id)?.findLast(item => item.graphNodeId === node.id)
  const targeted = run.target?.nodeId === node.id
  const source = targeted && run.target.reuseRunId
  return h('div', {
    class: 'fx-node-run-context', 'data-node-run-context': '', 'data-targeted': targeted,
    'data-step-key': step && JSON.stringify([run.runId, node.id, step.callIndex, step.attempt]),
  },
  h('div', { class: 'fx-node-run-context-head' },
    h('span', { class: 'fx-node-run-context-title', text: targeted ? triggerLabel(run) : t('最近运行 · 节点上下文') }),
    badge(run.status), h('div', { class: 'fx-run-head-spacer' }),
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'open-history', 'data-run-id': run.runId,
      'data-tooltip': t('在画布中查看这次运行'), text: state.pendingRun?.runId === run.runId ? t('查看运行') : t('查看回放'),
    })),
  source && h('button', {
    class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'open-history', 'data-run-id': source,
    text: t('已复用上游数据 · ') + shortRev(source), 'data-tooltip': t('查看来源运行'),
  }),
  step ? stepContext(state, step) : withoutStep(run, targeted))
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
