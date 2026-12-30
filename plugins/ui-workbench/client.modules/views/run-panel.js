import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { isLiveRun, RECENT_RUNS } from '../model/history.js'
import { icon } from '../ui/icons.js'
import { STATUS_LABELS, formatDateTime, pretty, summarizeEvent, triggerLabel } from '../shared/format.js'

function renderRunEvents(state) {
  const events = state.latest?.events || []
  if (events.length === 0) return h('div', { class: 'fx-run-empty', text: t('等待事件…') })
  const list = h('div', { class: 'fx-run-events' })
  for (const event of events.slice(-26)) {
    const errorEvent = event.type === 'step/failed' || event.type === 'run/failed' || event.type === 'run/interrupted'
    const text = summarizeEvent(event)
    list.appendChild(
      h(
        'div',
        { class: `fx-run-event${errorEvent ? ' err' : ''}` },
        h('span', { class: 'fx-run-event-type', text: `#${event.seq} ${event.type}` }),
        text ? h('span', { class: 'fx-run-event-text', text }) : null,
      ),
    )
  }
  return list
}

export function renderCancelRun(run) {
  if (!isLiveRun(run) && run?.status !== 'interrupted') return null
  return h('button', {
    class: 'fx-btn fx-btn-danger fx-btn-sm', 'data-action': 'cancel-run',
    'data-run-id': run.runId, 'data-tooltip': '', 'aria-label': t('取消运行'),
  }, icon('close'), h('span', { text: t('取消运行') }))
}

export function renderRecovery(run) {
  if (run?.status !== 'interrupted' || !run.interruption) return null
  const { callIndex, attempt, node, canConfirm } = run.interruption
  const attrs = { 'data-run-id': run.runId, 'data-call-index': callIndex, 'data-attempt': attempt, 'data-node-name': node }
  return h('div', { class: 'fx-run-wait' },
    h('div', { class: 'fx-run-head-title', text: t('{node} · 第 {attempt} 次尝试中断', { node, attempt }) }),
    h('p', { text: canConfirm ? t('请先核实外部结果。已成功可补录输出，确认未执行再重试。') : t('请先确认可以安全地重新执行此步骤。') }),
    h('div', { class: 'fx-run-actions' },
      canConfirm && h('button', { ...attrs, class: 'fx-btn fx-btn-sm', 'data-action': 'confirm-run', text: t('补录已核实的结果') }),
      h('button', { ...attrs, class: 'fx-btn fx-btn-primary fx-btn-sm', 'data-action': 'retry-run', text: t('人工重试') })))
}

export function renderRunWait(state, wait) {
  if (wait.managed) return h('div', { class: 'fx-run-wait' },
    h('div', { class: 'fx-run-head-title', text: t('等待消息 · ') + wait.node }),
    h('p', { text: t('收到匹配的消息后自动继续。') }))
  return h(
    'div',
    { class: 'fx-run-wait' },
    h('div', { class: 'fx-run-head-title', text: t('等待人工应答 · {node} · call #{call}', { node: wait.node || 'wait', call: wait.callIndex ?? '' }) }),
    h('pre', { class: 'fx-run-output', text: pretty(wait.payload) }),
    h('textarea', {
      class: 'fx-run-input',
      'data-resume-input': wait.waitId,
      placeholder: t('应答 JSON，例如 true'),
      text: state.resumeWaitId === wait.waitId ? state.resumeText : 'true',
    }),
    h('div', { class: 'fx-run-actions' }, h('button', {
      class: 'fx-btn fx-btn-primary fx-btn-sm',
      'data-action': 'resume-wait', 'data-wait-id': wait.waitId,
      text: t('提交应答'),
    })),
  )
}

function renderLatestDetails(state, run) {
  const wait = run.wait
  const body = [h('div', { class: 'fx-run-head-title', text: t('最新一次执行') })]
  body.push(
    h(
      'div',
      { class: 'fx-run-meta' },
      h('code', { text: run.runId }),
      h('span', { text: triggerLabel(run) }),
      h('span', { text: formatDateTime(run.updatedAt || run.createdAt) }),
    ),
  )
  if (run.error) {
    body.push(h('div', { class: 'fx-run-head-title', text: t('错误') }))
    body.push(h('pre', { class: 'fx-run-output', text: pretty(run.error) }))
  }
  if (run.output !== undefined) {
    body.push(h('div', { class: 'fx-run-head-title', text: t('输出') }))
    body.push(h('pre', { class: 'fx-run-output', text: pretty(run.output) }))
  }
  if (wait) body.push(renderRunWait(state, wait))
  body.push(renderRecovery(run))
  body.push(h('div', { class: 'fx-run-head-title', text: t('步骤 / 日志') }))
  body.push(renderRunEvents(state))
  const actions = [h('button', { class: 'fx-btn fx-btn-sm', 'data-action': 'refresh-runs', text: t('刷新') })]
  actions.push(renderCancelRun(run))
  body.push(h('div', { class: 'fx-run-actions' }, actions))
  return body
}

export function renderRunPanel(state) {
  if (!state.runPanelOpen) return null
  const latest = state.latest?.run
  const runs = latest ? [latest, ...state.runs.filter((run) => run.runId !== latest.runId)].slice(0, RECENT_RUNS) : []
  return h('section', { class: 'fx-runpanel', 'data-run-panel': '', 'aria-label': t('历史') },
    h('div', { class: 'fx-run-head' },
      h('strong', { text: t('历史') }),
      h('div', { class: 'fx-run-head-spacer' }),
      h('button', {
        class: 'fx-btn fx-btn-sm', 'data-action': 'browse-runs', 'aria-haspopup': 'dialog',
      }, t('查看全部'), icon('next', 13)),
      h('button', {
        class: 'fx-icon-btn', 'data-action': 'toggle-runpanel', 'aria-label': t('关闭历史'), 'data-tooltip': '',
      }, icon('close'))),
    latest ? [
      h('div', { class: 'fx-run-list' }, runs.map((run) =>
        h('button', {
          class: 'fx-run-row', 'data-action': 'open-history', 'data-run-id': run.runId,
          'data-tooltip': t('查看回放 · {id}', { id: run.runId }),
        },
        h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }),
        h('span', { class: 'fx-run-source', text: triggerLabel(run) }),
        h('time', { text: formatDateTime(run.createdAt) }), icon('next', 14)))),
      h('div', { class: 'fx-run-body' }, renderLatestDetails(state, latest)),
    ] : h('div', { class: 'fx-run-body fx-muted', text: t('暂无执行记录') }),
  )
}
