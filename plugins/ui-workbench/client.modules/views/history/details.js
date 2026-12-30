import { t } from '../../locale.js'
import { h } from '@flowx/client-modules/ui'
import { historyGraphNodes, historyLoopLabel, historyStepOutcomeText, stepNodeTitle } from '../../model/history.js'
import { STATUS_LABELS, formatDuration, formatTime, pretty, shortRev } from '../../shared/format.js'
import { historyValueBlock } from './overview.js'

function note(text, danger = false) {
  return h('div', { class: 'fx-history-note' + (danger ? ' fx-danger-text' : ''), text })
}

function block(title, ...content) {
  return h('div', { class: 'fx-history-block' }, h('div', { class: 'fx-history-block-title', text: title }), content)
}

function errorSummary(error) {
  return `${error?.code || error?.name || 'ERROR'} · ${error?.message || ''}`
}

function outcome(step) {
  switch (step.status) {
    case 'completed':
      return historyValueBlock(step.confirmed ? t('人工核实的输出') : t('输出'), step.output)
    case 'failed':
    case 'retry_wait': {
      const title = step.status === 'retry_wait' ? historyStepOutcomeText(step) : t('错误')
      const error = block(title,
        step.handled && note(step.handled === 'collect'
          ? t('本轮剩余步骤已跳过，失败项已收集到循环的 errors。') : t('本轮剩余步骤已跳过，错误保留在执行历史中。')),
        h('div', { class: 'fx-history-error-code', text: errorSummary(step.error) }),
        h('pre', { class: 'fx-run-output', text: pretty(step.error || {}) }))
      error.classList.add('fx-history-error-block')
      return error
    }
    case 'waiting':
      return block(t('等待应答'), h('pre', { class: 'fx-run-output', text: pretty(step.waiting?.payload) }),
        note(step.waiting?.managed ? t('收到匹配的消息后自动继续。') : t('节点已挂起。提交的应答会直接成为这一步的输出，不会重新执行节点。')))
    case 'running':
      return step.nodeType === 'bash'
        ? block(t('实时输出'), h('pre', { class: 'fx-run-output', 'data-live-output': '', 'aria-label': t('实时输出') }))
        : note(t('这一步正在执行或刚刚启动，输出尚未写入 journal。'))
    case 'interrupted': {
      const reason = step.interruptedError ? '（' + errorSummary(step.interruptedError) + '）' : ''
      return note(t('这一步已暂停{reason}。请先核实外部结果，确认可以再次执行后再选择「人工重试」。', { reason }), true)
    }
    case 'cancelled':
      return note(t('这一步开始时运行已被取消，结果没有写入。'))
  }
}

function previousCall(state, step, nodes) {
  const { run, steps } = state.history
  const previous = steps[step.index - 1]
  if (!previous) {
    const source = run.target?.reuseRunId
    return source ? h('button', {
      class: 'fx-btn fx-btn-sm', 'data-action': 'open-history', 'data-run-id': source,
      text: t('查看复用的上游数据来源 · ') + shortRev(source),
    }) : note(t('这是本次运行的第一个步骤，没有前置步骤上下文。'))
  }
  return block(t('上一步的上下文'),
    h('button', {
      class: 'fx-history-prev', type: 'button', 'data-action': 'history-select-step',
      'data-step-index': previous.index, 'data-tooltip': t('查看上一步的输入和输出'),
    },
    h('span', { class: 'fx-history-prev-main' },
      h('span', { class: 'fx-history-prev-title', text: `${stepNodeTitle(state, previous, nodes)} · call #${previous.callIndex}` }),
      h('span', { class: 'fx-history-prev-preview', text: historyStepOutcomeText(previous) || t('（无输出）') })),
    h('span', { class: 'fx-history-prev-go', text: t('查看 ›') })),
    note(t('“上一步”指运行日志中紧邻的节点调用。模板还可以引用更早的节点输出。')))
}

export function renderHistoryStepDetailSections(state, step) {
  const nodes = historyGraphNodes(state)
  const { runId } = state.history
  const agentLink = attempt => step.nodeType === 'agent.call' && h('button', {
    type: 'button', class: 'fx-btn fx-btn-sm', text: t('智能体会话'),
    onclick: () => state.openAgent(runId, step.callIndex, attempt),
  })
  const meta = [`call #${step.callIndex}`, t('第 {attempt} 次尝试', { attempt: step.attempt }), formatDuration(step.durationMs), formatTime(step.startedAt)]
  const attempts = step.attempts
  return [
    h('div', { class: 'fx-history-step-meta' },
      h('span', { class: `fx-badge ${step.status}`, text: STATUS_LABELS[step.status] || step.status }),
      h('span', { class: 'fx-small fx-muted', text: meta.filter(Boolean).join(' · ') })),
    attempts.length === 1 && agentLink(step.attempt),
    step.loops.length > 0 && h('div', { class: 'fx-history-loop-context' },
      h('span', { class: 'fx-history-io-key', text: t('循环上下文') }),
      h('span', { text: historyLoopLabel(state, step, nodes) })),
    block(t('输入（模板已解析）'), h('pre', { class: 'fx-run-output', text: pretty(step.input ?? null) }),
      note(t('这是节点在运行时实际收到的值。{{input}}、{{prev}} 和 {{节点.output}} 模板已经按之前的步骤解析。'))),
    outcome(step),
    previousCall(state, step, nodes),
    attempts.length > 1 && block(t('尝试记录 · {count}', { count: attempts.length }), attempts.map(attempt => {
      const summary = [STATUS_LABELS[attempt.status] || attempt.status, formatDuration(attempt.durationMs),
        attempt.error?.code || attempt.error?.message]
      return h('div', { class: 'fx-history-attempt' },
        h('span', { class: `fx-history-attempt-dot ${attempt.status}` }),
        h('span', { text: t('第 {attempt} 次', { attempt: attempt.attempt }) }), agentLink(attempt.attempt),
        h('span', { class: 'fx-small fx-muted', text: summary.filter(Boolean).join(' · ') }))
    })),
  ]
}
