import { h } from '@flowx/client-modules/ui'
import { historyLoopLabel, historyStepOutcomeText, stepNodeTitle } from '../../model/history.js'
import { STATUS_LABELS, formatDuration, formatTime, pretty, shortRev } from '../../shared/format.js'

export function renderHistoryStepDetailSections(state, step, previous, nodes) {
  const sections = []
  const { runId } = state.history
  const agentLink = attempt => step.nodeType === 'agent.call' && h('button', {
    type: 'button', class: 'fx-btn fx-btn-sm', text: 'Agent 会话',
    onclick: () => state.openAgent(runId, step.callIndex, attempt),
  })
  const metaBits = [
    `call #${step.callIndex}`,
    `第 ${step.attempt} 次尝试`,
    formatDuration(step.durationMs),
    formatTime(step.startedAt),
  ].filter(Boolean)
  sections.push(
    h(
      'div',
      { class: 'fx-history-step-meta' },
      h('span', { class: `fx-badge ${step.status}`, text: STATUS_LABELS[step.status] || step.status }),
      h('span', { class: 'fx-small fx-muted', text: metaBits.join(' · ') }),
    ),
  )
  if (step.attempts?.length === 1) sections.push(agentLink(step.attempt))
  if (step.loops?.length) {
    sections.push(
      h(
        'div',
        { class: 'fx-history-loop-context' },
        h('span', { class: 'fx-history-io-key', text: '循环上下文' }),
        h('span', { text: historyLoopLabel(state, step, nodes) }),
      ),
    )
  }
  sections.push(
    h(
      'div',
      { class: 'fx-history-block' },
      h('div', { class: 'fx-history-block-title', text: '输入（模板已解析）' }),
      h('pre', { class: 'fx-run-output', text: pretty(step.input === undefined ? null : step.input) }),
      h('div', {
        class: 'fx-history-note',
        text: '这是节点在运行时实际收到的值；{{input}}、{{prev}} 和 {{节点.output}} 模板已经按之前的步骤解析。',
      }),
    ),
  )
  if (step.status === 'completed') {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: step.confirmed ? '人工核实的输出' : '输出' }),
        h('pre', { class: 'fx-run-output', text: step.output === undefined ? '—' : pretty(step.output) }),
      ),
    )
  } else if (step.status === 'failed' || step.status === 'retry_wait') {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block fx-history-error-block' },
        h('div', { class: 'fx-history-block-title', text: step.status === 'retry_wait' ? historyStepOutcomeText(step) : '错误' }),
        step.handled && h('div', { class: 'fx-history-note', text: step.handled === 'collect'
          ? '本轮剩余步骤已跳过，失败项已收集到循环的 errors。' : '本轮剩余步骤已跳过，错误保留在执行历史中。' }),
        h('div', {
          class: 'fx-history-error-code',
          text: `${step.error?.code || step.error?.name || 'ERROR'} · ${step.error?.message || ''}`,
        }),
        h('pre', { class: 'fx-run-output', text: pretty(step.error || {}) }),
      ),
    )
  } else if (step.status === 'waiting') {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: '等待应答' }),
        h('pre', { class: 'fx-run-output', text: pretty(step.waiting?.payload) }),
        h('div', {
          class: 'fx-history-note',
          text: step.waiting?.managed ? '收到匹配的消息后自动继续。' : '节点已挂起。提交的应答（resume payload）会直接成为这一步的输出；不会重新执行节点。',
        }),
      ),
    )
  } else if (step.status === 'running' && step.nodeType === 'bash') {
    sections.push(h('div', { class: 'fx-history-block' },
      h('div', { class: 'fx-history-block-title', text: '实时输出' }),
      h('pre', { class: 'fx-run-output', 'data-live-output': '', 'aria-label': '实时输出' })))
  } else if (step.status === 'running') {
    sections.push(
      h('div', {
        class: 'fx-history-note',
        text: '这一步正在执行或刚刚启动，输出尚未写入 journal。',
      }),
    )
  } else if (step.status === 'interrupted') {
    sections.push(
      h('div', {
        class: 'fx-history-note fx-danger-text',
        text: `这一步已暂停${
          step.interruptedError
            ? `：${step.interruptedError.code || step.interruptedError.name || 'ERROR'} · ${step.interruptedError.message || ''}`
            : ''
        }。请先核实外部结果，确认可以再次执行后再选择「人工重试」。`,
      }),
    )
  } else if (step.status === 'cancelled') {
    sections.push(
      h('div', { class: 'fx-history-note', text: '这一步开始时运行已被取消，结果没有写入。' }),
    )
  }
  if (previous) {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: '上一步的上下文' }),
        h(
          'button',
          {
            class: 'fx-history-prev',
            type: 'button',
            'data-action': 'history-select-step',
            'data-step-index': String(previous.index),
            title: '查看上一步的输入和输出',
          },
          h(
            'span',
            { class: 'fx-history-prev-main' },
            h('span', {
              class: 'fx-history-prev-title',
              text: `${stepNodeTitle(state, previous, nodes)} · call #${previous.callIndex}`,
            }),
            h('span', {
              class: 'fx-history-prev-preview',
              text: historyStepOutcomeText(previous) || '（无输出）',
            }),
          ),
          h('span', { class: 'fx-history-prev-go', text: '查看 ›' }),
        ),
        h('div', {
          class: 'fx-history-note',
          text: '“上一步”是 journal 顺序里紧邻的一次节点调用；模板引用还可以来自更早的同节点输出。',
        }),
      ),
    )
  } else if (state.history.run?.target?.reuseRunId) {
    const source = state.history.run.target.reuseRunId
    sections.push(h('button', {
      class: 'fx-btn fx-btn-sm', 'data-action': 'open-history', 'data-run-id': source,
      text: '查看复用的上游数据来源 · ' + shortRev(source),
    }))
  } else {
    sections.push(
      h('div', { class: 'fx-history-note', text: '这是本次运行的第一个步骤，没有前置步骤上下文。' }),
    )
  }
  if (Array.isArray(step.attempts) && step.attempts.length > 1) {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: `尝试记录 · ${step.attempts.length}` }),
        step.attempts.map((attempt) =>
          h(
            'div',
            { class: 'fx-history-attempt' },
            h('span', { class: `fx-history-attempt-dot ${attempt.status}` }),
            h('span', { text: `第 ${attempt.attempt} 次` }),
            agentLink(attempt.attempt),
            h('span', {
              class: 'fx-small fx-muted',
              text: [
                STATUS_LABELS[attempt.status] || attempt.status,
                attempt.durationMs != null ? formatDuration(attempt.durationMs) : '',
                attempt.error ? attempt.error.code || attempt.error.message || '' : '',
              ]
                .filter(Boolean)
                .join(' · '),
            }),
          ),
        ),
      ),
    )
  }
  return sections
}
