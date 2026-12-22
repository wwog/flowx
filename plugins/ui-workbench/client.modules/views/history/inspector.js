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
import { h } from '../../ui/dom.js'
import { renderNodeIcon } from '../../ui/icons.js'
import { renderHistoryStepDetailSections } from './details.js'
import { historyValueBlock, renderHistoryOverviewSidebar, renderHistoryStepRow } from './overview.js'
import { originBadge } from '../origin.js'

function historyConfigDetails(node) {
  return h(
    'details',
    { class: 'fx-history-config' },
    h('summary', { text: '节点配置（运行时快照）' }),
    h('pre', { class: 'fx-run-output', text: pretty(node.config || {}) }),
    node.retry && h('div', { class: 'fx-history-block-title', text: '重试策略' }),
    node.retry && h('pre', { class: 'fx-run-output', text: pretty(node.retry) }),
  )
}

function renderHistoryLoopInspector(state, node, info) {
  const children = []
  if (info.loopSteps.length > 0) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: `${info.loop?.kind === 'foreach' ? '迭代' : '循环'}控制节点本身不写 step 事件；下面按轮次列出循环体中的步骤。`,
      }),
    )
    const byIteration = new Map()
    for (const step of info.loopSteps) {
      const frame = step.loops.find((item) => item.nodeId === node.id)
      if (!frame) continue
      const list = byIteration.get(frame.index) || []
      list.push(step)
      byIteration.set(frame.index, list)
    }
    const total = info.loop?.total ?? 0
    for (const [iteration, steps] of [...byIteration.entries()].sort((left, right) => left[0] - right[0])) {
      children.push(
        h(
          'div',
          { class: 'fx-history-loop-iteration' },
          h(
            'div',
            { class: 'fx-history-loop-iteration-head' },
            h('span', { text: `第 ${iteration + 1} / ${total || '?'} 轮` }),
            h('span', { class: 'fx-small fx-muted', text: `${steps.length} 步` }),
          ),
          h('div', { class: 'fx-history-loop-steps' }, steps.map((step) => renderHistoryStepRow(state, step))),
        ),
      )
    }
  } else if (info.state === 'future') {
    children.push(h('div', { class: 'fx-history-note', text: '尚未播放到这个循环节点。' }))
  } else {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '在这次运行里没有执行这个循环节点（或在当前播放进度尚未到达）。',
      }),
    )
  }
  return children
}

function renderHistoryNodeInspector(state, node) {
  const hist = state.history
  const info = historyNodeInfo(state, node)
  const nodes = historyGraphNodes(state)
  const children = [
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn',
      'data-action': 'history-back',
      text: '← 返回运行概览',
    }),
    h(
      'div',
      { class: 'fx-inspector-head' },
      renderNodeIcon(node.type, 'fx-inspector-icon'),
      h(
        'div',
        { style: { minWidth: 0, flex: 1 } },
        h(
          'div',
          { class: 'fx-inspector-title-row' },
          h('div', { class: 'fx-inspector-title', text: nodeDisplayTitle(state, node) }),
          h('span', {
            class: `fx-history-pill fx-hstate-${info.state}`,
            text: historyStateLabel(info),
          }),
        ),
        h('div', { class: 'fx-inspector-type', text: `${node.type} · ${node.id}` }),
        originBadge(state, node.type, 'fx-inspector-origin'),
      ),
    ),
  ]
  if (info.isTrigger) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '触发器节点只声明入口，不产生 step 事件；运行时不会把它当步骤执行。',
      }),
    )
    if (historyTriggerMatches(node, hist.run)) {
      children.push(historyValueBlock('触发信息', hist.run.trigger))
    } else {
      children.push(h('div', { class: 'fx-history-note', text: '这次运行没有经过这个触发器。' }))
    }
  } else if (info.state === 'unmapped') {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '这次运行缺少节点定位信息（旧版本记录），无法判断该节点是否执行；可在步骤时间线里查看每一步的实际输入输出。',
      }),
    )
  } else if (info.isLoop) {
    children.push(...renderHistoryLoopInspector(state, node, info))
  } else if (info.visibleSteps.length > 0) {
    const current =
      hist.currentStepIndex !== null &&
      hist.steps[hist.currentStepIndex]?.graphNodeId === node.id
        ? hist.steps[hist.currentStepIndex]
        : info.visibleSteps.at(-1)
    if (info.visibleSteps.length > 1) {
      const occurrence = dropdown({
        label: '执行记录', value: current?.index,
        options: info.visibleSteps.map((step, index) => [
          step.index, `第 ${index + 1} 次 · call #${step.callIndex} · ${STATUS_LABELS[step.status] || step.status}`,
        ]),
      })
      occurrence.dataset.historyOccurrence = ''
      children.push(h('div', { class: 'fx-field' },
        h('div', { class: 'fx-field-label', text: '执行记录' }), occurrence))
    }
    children.push(
      ...renderHistoryStepDetailSections(state, current, hist.steps[current.index - 1] || null, nodes),
    )
  } else if (info.hiddenSteps.length > 0) {
    children.push(
      h('div', { class: 'fx-history-note', text: '尚未播放到该节点。继续播放或点「下一步」查看执行详情。' }),
    )
  } else {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '在这次运行里没有执行该节点（可能走了其它分支，或运行在到达它之前就结束了）。',
      }),
    )
  }
  children.push(historyConfigDetails(node))
  return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-inspector' }, children))
}

function renderHistoryStepInspector(state, step) {
  const hist = state.history
  const nodes = historyGraphNodes(state)
  return h(
    'div',
    { class: 'fx-side-scroll' },
    h(
      'div',
      { class: 'fx-inspector' },
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn',
        'data-action': 'history-back',
        text: '← 返回运行概览',
      }),
      h(
        'div',
        { class: 'fx-inspector-head' },
        renderNodeIcon(step.nodeType, 'fx-inspector-icon'),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          h(
            'div',
            { class: 'fx-inspector-title-row' },
            h('div', { class: 'fx-inspector-title', text: stepNodeTitle(state, step, nodes) }),
            h('span', {
              class: `fx-history-pill fx-hstate-${step.status}`,
              text: STATUS_LABELS[step.status] || step.status,
            }),
          ),
          h('div', { class: 'fx-inspector-type', text: `${step.nodeType} · call #${step.callIndex}` }),
          step.graphNodeId
            ? h('div', {
                class: 'fx-inspector-type',
                text: `graph node: ${step.graphNodeId}（当前画布上找不到该节点）`,
              })
            : null,
        ),
      ),
      ...renderHistoryStepDetailSections(state, step, hist.steps[step.index - 1] || null, nodes),
    ),
  )
}

export function renderHistorySidebar(state) {
  const hist = state.history
  if (hist.loading && !hist.run) {
    return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-palette-empty', text: '加载中…' }))
  }
  if (!hist.run) {
    return h(
      'div',
      { class: 'fx-side-scroll' },
      h('div', { class: 'fx-palette-empty', text: hist.error || '没有运行数据。' }),
    )
  }
  if (hist.selectedNodeId) {
    const node = historyNodeById(state, hist.selectedNodeId)
    if (node) return renderHistoryNodeInspector(state, node)
  }
  if (hist.currentStepIndex !== null) {
    const step = hist.steps[hist.currentStepIndex]
    if (step) return renderHistoryStepInspector(state, step)
  }
  return renderHistoryOverviewSidebar(state)
}
