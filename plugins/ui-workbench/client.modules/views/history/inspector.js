import { t } from '../../locale.js'
import { groupBy, h } from '@flowx/client-modules/ui'
import { dropdown } from '@flowx/client-modules/dropdown'
import { nodeDisplayTitle } from '../../model/graph.js'
import {
  historyGraphNodes,
  historyNodeById,
  historyNodeInfo,
  historyTriggerMatches,
  stepNodeTitle,
} from '../../model/history.js'
import { STATUS_LABELS, historyStateLabel, pretty } from '../../shared/format.js'
import { renderNodeIcon } from '../../ui/icons.js'
import { renderHistoryStepDetailSections } from './details.js'
import { historyValueBlock, renderHistoryOverviewSidebar, renderHistoryStepRow } from './overview.js'
import { originBadge } from '../origin.js'

function historyConfigDetails(node) {
  return h(
    'details',
    { class: 'fx-history-config' },
    h('summary', { text: t('节点配置（运行时快照）') }),
    h('pre', { class: 'fx-run-output', text: pretty(node.config || {}) }),
    node.retry && h('div', { class: 'fx-history-block-title', text: t('重试策略') }),
    node.retry && h('pre', { class: 'fx-run-output', text: pretty(node.retry) }),
  )
}

function note(text) {
  return h('div', { class: 'fx-history-note', text })
}

function loopDetails(state, node, info) {
  if (!info.visibleCount) return note(info.state === 'future'
    ? t('尚未播放到这个循环节点。') : t('在这次运行里没有执行这个循环节点（或在当前播放进度尚未到达）。'))
  const iterations = groupBy(info.steps.slice(0, info.visibleCount),
    step => step.loops.find(frame => frame.nodeId === node.id).index)
  const kind = info.loop.kind === 'foreach' ? t('迭代') : t('循环')
  return [
    note(t('{kind}控制节点本身不写 step 事件。下面按轮次列出循环体中的步骤。', { kind })),
    [...iterations].sort(([a], [b]) => a - b).map(([iteration, steps]) =>
      h('div', { class: 'fx-history-loop-iteration' },
        h('div', { class: 'fx-history-loop-iteration-head' },
          h('span', { text: t('第 {index} / {total} 轮', { index: iteration + 1, total: info.loop.total || '?' }) }),
          h('span', { class: 'fx-small fx-muted', text: t('{count} 步', { count: steps.length }) })),
        h('div', { class: 'fx-history-loop-steps' }, steps.map(step => renderHistoryStepRow(state, step))))),
  ]
}

function nodeDetails(state, node, info) {
  const hist = state.history
  if (info.isTrigger) return [
    note(t('触发器节点只声明入口，不产生 step 事件。运行时不会把它当步骤执行。')),
    historyTriggerMatches(node, hist.run) ? historyValueBlock(t('触发信息'), hist.run.trigger)
      : note(t('这次运行没有经过这个触发器。')),
  ]
  if (info.isLoop) return loopDetails(state, node, info)
  if (!info.visibleCount) return note(info.state === 'future'
    ? t('尚未播放到该节点。继续播放或点「下一步」查看执行详情。')
    : t('在这次运行里没有执行该节点（可能走了其它分支，或运行在到达它之前就结束了）。'))
  const selected = hist.steps[hist.currentStepIndex]
  const current = selected?.graphNodeId === node.id ? selected : info.latest
  const details = renderHistoryStepDetailSections(state, current)
  if (info.visibleCount === 1) return details
  const occurrence = dropdown({
    label: t('执行记录'), value: current.index,
    options: info.steps.slice(0, info.visibleCount).map((step, index) => [
      step.index, t('第 {index} 次 · call #{call} · {status}', { index: index + 1, call: step.callIndex, status: STATUS_LABELS[step.status] || step.status }),
    ]),
  })
  occurrence.dataset.historyOccurrence = ''
  return [h('div', { class: 'fx-field' }, h('div', { class: 'fx-field-label', text: t('执行记录') }), occurrence), details]
}

export function renderHistorySidebar(state) {
  const hist = state.history
  const step = hist.steps[hist.currentStepIndex]
  const node = historyNodeById(state, hist.selectedNodeId)
  if (!hist.run || (!node && !step)) return renderHistoryOverviewSidebar(state)

  // A journal entry can still be inspected if its graph is unavailable.
  const info = node && historyNodeInfo(state, node)
  const type = node?.type ?? step.nodeType
  const title = node ? nodeDisplayTitle(state, node) : stepNodeTitle(state, step, historyGraphNodes(state))
  const status = node ? info.state : step.status
  const header = h('div', { class: 'fx-inspector-head' },
    renderNodeIcon(type, 'fx-inspector-icon'),
    h('div', { style: { minWidth: 0, flex: 1 } },
      h('div', { class: 'fx-inspector-title-row' },
        h('div', { class: 'fx-inspector-title', text: title }),
        h('span', { class: `fx-history-pill fx-hstate-${status}`,
          text: node ? historyStateLabel(info) : STATUS_LABELS[status] || status })),
      h('div', { class: 'fx-inspector-type', text: type + ' · ' + (node ? node.id : 'call #' + step.callIndex) }),
      node && originBadge(state, type, 'fx-inspector-origin'),
      !node && step.graphNodeId && !historyNodeById(state, step.graphNodeId) &&
        h('div', { class: 'fx-inspector-type', text: t('graph node: {id}（当前画布上找不到该节点）', { id: step.graphNodeId }) })))
  return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-inspector' },
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn', 'data-action': 'history-back', text: t('← 返回运行概览'),
    }),
    header,
    node ? nodeDetails(state, node, info) : renderHistoryStepDetailSections(state, step),
    node && historyConfigDetails(node)))
}
