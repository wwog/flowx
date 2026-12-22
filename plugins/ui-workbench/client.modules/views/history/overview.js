import {
  historyGraphNodes,
  historyLoopLabel,
  historyStepOutcomeText,
  historyStepRevealed,
  isLiveRun,
  stepNodeTitle,
} from '../../model/history.js'
import {
  STATUS_LABELS,
  formatDateTime,
  formatDuration,
  formatTime,
  pretty,
  shortRev,
  triggerLabel,
} from '../../shared/format.js'
import { renderRecovery, renderRunWait } from '../run-panel.js'
import { h } from '../../ui/dom.js'

export function renderHistoryStepRow(state, step) {
  const hist = state.history
  const nodes = historyGraphNodes(state)
  const revealed = historyStepRevealed(state, step.index)
  const selected = hist.currentStepIndex === step.index
  const title = stepNodeTitle(state, step, nodes)
  const loop = historyLoopLabel(state, step, nodes, true)
  const summary = historyStepOutcomeText(step)
  const sub = [formatTime(step.startedAt), formatDuration(step.durationMs), loop].filter(Boolean).join(' · ')
  return h(
    'button',
    {
      class: `fx-history-step${selected ? ' selected' : ''}${revealed ? '' : ' pending'}`,
      type: 'button',
      'data-action': 'history-select-step',
      'data-step-index': String(step.index),
      disabled: !revealed,
      title: revealed ? summary || title : '该步骤尚未播放到',
    },
    h('span', { class: 'fx-history-step-index', text: `#${step.callIndex}` }),
    h('span', { class: `fx-history-step-dot ${step.status}` }),
    h(
      'span',
      { class: 'fx-history-step-main' },
      h(
        'span',
        { class: 'fx-history-step-title' },
        h('span', { text: title }),
        h('span', { class: 'fx-history-step-type', text: step.nodeType }),
        h('span', {
          class: `fx-badge ${step.status}`,
          text: STATUS_LABELS[step.status] || step.status,
        }),
      ),
      sub ? h('span', { class: 'fx-history-step-sub', text: sub }) : null,
      summary
        ? h('span', { class: 'fx-history-step-preview', text: summary, title: summary })
        : null,
    ),
  )
}

function renderHistoryTimeline(state) {
  const hist = state.history
  if (hist.steps.length === 0) {
    return h('div', { class: 'fx-run-empty', text: '这次运行还没有产生步骤。' })
  }
  return h('div', { class: 'fx-history-timeline' }, hist.steps.map((step) => renderHistoryStepRow(state, step)))
}

export function historyValueBlock(title, value, extraClass = '') {
  return h(
    'div',
    { class: `fx-history-block${extraClass ? ` ${extraClass}` : ''}` },
    h('div', { class: 'fx-history-block-title', text: title }),
    h('pre', { class: 'fx-run-output', text: value === undefined ? '—' : pretty(value) }),
  )
}

export function renderHistoryOverviewSidebar(state) {
  const hist = state.history
  const run = hist.run
  if (!run) {
    return h(
      'div',
      { class: 'fx-side-scroll' },
      h('div', { class: 'fx-palette-empty', text: hist.loading ? '加载中…' : hist.error || '没有运行数据。' }),
    )
  }
  const workflow = hist.workflow
  const currentRevision =
    state.workflow && state.workflow.id === run.definitionId ? state.workflow.revision : null
  const children = [
    h(
      'dl',
      { class: 'fx-kv fx-history-kv' },
      h('dt', { text: 'run' }),
      h('dd', { text: run.runId }),
      h('dt', { text: '工作流' }),
      h('dd', { text: `${run.definitionId} · ${shortRev(run.revision)}` }),
      h('dt', { text: '触发' }),
      h('dd', { text: triggerLabel(run) }),
      h('dt', { text: '开始' }),
      h('dd', { text: formatDateTime(run.createdAt) || '—' }),
      h('dt', { text: '更新' }),
      h('dd', { text: formatDateTime(run.updatedAt) || '—' }),
      h('dt', { text: '调用' }),
      h('dd', { text: `${run.callCount ?? hist.steps.length} 次` }),
    ),
  ]
  if (currentRevision && workflow?.revision && workflow.revision !== currentRevision) {
    children.push(
      h('div', {
        class: 'fx-history-snapshot-note',
        text: '这是该工作流的历史版本快照；运行之后画布可能已经更新。',
      }),
    )
  }
  children.push(historyValueBlock('输入', run.input))
  const handled = hist.steps.filter(step => step.handled)
  if (handled.length) {
    const collected = handled.filter(step => step.handled === 'collect').length
    children.push(h('div', { class: 'fx-history-snapshot-note',
      text: `循环中有 ${handled.length} 项失败，已跳过 ${handled.length - collected} 项，已收集 ${collected} 项。可在时间线查看原因。` }))
  }
  if (run.error) children.push(historyValueBlock('错误', run.error, 'fx-history-error-block'))
  if (run.output !== undefined) children.push(historyValueBlock('最终输出', run.output))
  if (run.wait) children.push(renderRunWait(state, run.wait))
  if (run.interruption) children.push(renderRecovery(run))
  if (hist.error) children.push(h('div', { class: 'fx-history-note fx-danger-text', text: hist.error }))
  children.push(
    h(
      'div',
      { class: 'fx-history-section-title' },
      h('span', { text: '步骤时间线' }),
      h('span', { class: 'fx-small fx-muted', text: `${hist.steps.length} 步` }),
    ),
  )
  if (hist.steps.length > 0 && hist.steps.every((step) => !step.graphNodeId)) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '这次运行没有节点定位信息（旧版本记录）；画布不会强行把步骤映射到节点，请使用下方时间线查看每一步。',
      }),
    )
  } else if (hist.steps.some((step) => !step.graphNodeId)) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '部分步骤没有节点定位信息，但仍可在时间线里查看完整输入输出。',
      }),
    )
  }
  children.push(renderHistoryTimeline(state))
  if (!isLiveRun(run)) children.push(
    h('div', {
      class: 'fx-history-legend',
      text: '点击画布节点或任意步骤查看详情；「播放」会从第 1 步开始，按 journal 顺序在画布上重演这次运行。',
    }),
  )
  return [
    h(
      'div',
      { class: 'fx-side-head' },
      h(
        'div',
        { class: 'fx-side-title-row' },
        h('h2', { class: 'fx-side-title', text: '运行概览' }),
        h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }),
      ),
      h('div', {
        class: 'fx-side-hint',
        text: isLiveRun(run)
          ? '画布和时间线随运行进度更新。点击节点或步骤查看输入、输出和上一步上下文。'
          : '点击节点或步骤查看实际输入、输出和上一步上下文。',
      }),
    ),
    h('div', { class: 'fx-side-scroll fx-history-scroll' }, children),
  ]
}
