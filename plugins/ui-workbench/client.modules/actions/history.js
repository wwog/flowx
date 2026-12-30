import { t } from '../locale.js'
import { apiRequest } from '@flowx/client-modules/ui'
import { createHistory } from '../model/state.js'
import { runSnapshot } from '../model/trace.js'
import { applyHistoryDetail } from './history-data.js'
import { STATUS_LABELS, truncate } from '../shared/format.js'
import { stopHistoryPlayback } from './playback.js'
import { clearPendingRun, isLiveRun, LIVE_VIEW_DELAY_MS } from '../model/history.js'
import { showToast } from '../ui/toast.js'
import { renderEditor } from '../views/editor.js'

export async function openHistory(app, runId, { live = false, detail } = {}) {
  const { state } = app
  const targetRunId = runId || state.latest?.run.runId || state.runs[0]?.runId
  if (!targetRunId) {
    showToast(app, t('还没有可查看的执行历史'), 'error')
    return
  }
  stopHistoryPlayback(app)
  clearPendingRun(state)
  const { history, zoom, panX, panY, fitPending } = state
  window.clearTimeout(history.closeTimer)
  state.history = {
    ...createHistory(history.speed), open: true, live, loading: true, runId: targetRunId,
    query: history.query, savedViewport: history.savedViewport ?? { zoom, panX, panY, fitPending },
  }
  Object.assign(state, { runPanelOpen: false, zoom: 1, panX: 0, panY: 0, fitPending: true })
  if (detail) {
    displayDetail(app, detail)
    return detail
  }
  renderEditor(app)
  return refreshHistoryDetail(app)
}

export function showRunResult(app, { run, steps, workflow }) {
  const failed = run.status === 'failed' || run.status === 'interrupted'
  const status = t('运行{status}', { status: STATUS_LABELS[run.status] })
  if (!failed) return showToast(app, status)
  const step = steps.findLast(s => run.failedCallIndex != null ? s.callIndex === run.failedCallIndex
    : !s.handled && (s.status === 'failed' || s.status === 'interrupted'))
  const node = step && workflow?.graph.nodes.find(n => n.id === step.graphNodeId)
  const label = node?.title || step?.graphNodeId
  const error = step?.error || step?.interruptedError
  const reason = error?.message || run.error?.message || error?.code || run.error?.code || t('请查看执行历史中的错误详情')
  showToast(app, `${status}：${label ? '「' + truncate(label, 48) + '」' : ''}${truncate(reason, 240)}`, 'error')
}

function displayDetail(app, body) {
  const { state } = app
  const hist = state.history
  const { run } = body
  if (isLiveRun(run)) {
    hist.live = true
    if (!hist.visibleUntil) hist.visibleUntil = Date.now() + LIVE_VIEW_DELAY_MS
  }
  if (hist.live && ['completed', 'failed', 'cancelled'].includes(run.status)) {
    state.runs = state.runs.map(item => item.runId === run.runId ? run : item)
    const latest = state.latest?.run
    if (!latest || latest.runId === run.runId || run.updatedAt > latest.updatedAt) state.latest = body
    const finish = () => {
      if (!app.rootEl || hist !== state.history) return
      closeHistory(app)
      showRunResult(app, body)
    }
    const remaining = hist.visibleUntil - Date.now()
    if (remaining <= 0) return finish()
    // Show the final output immediately, but keep the same read-only view.
    hist.closeTimer ??= window.setTimeout(finish, remaining)
  }
  applyHistoryDetail(state, body)
  renderEditor(app)
}

export async function refreshHistoryDetail(app, { background = false } = {}) {
  const { state } = app
  const hist = state.history
  const runId = hist.runId
  if (!hist.open || !runId) return
  const token = ++hist.loadToken
  try {
    const body = runSnapshot(await apiRequest(`/runs/${encodeURIComponent(runId)}`))
    if (hist !== state.history || token !== hist.loadToken || !app.rootEl) return
    // Older interruptions are polled outside the recent page. Keep the recovery controls mounted
    // until an event is appended, including when the user has a confirmation dialog open.
    if (background && !hist.error && hist.run?.status === 'interrupted' &&
        body.run.status === 'interrupted' && hist.events.length === body.events.length) return body
    displayDetail(app, body)
    return body
  } catch (error) {
    if (hist !== state.history || token !== hist.loadToken || !app.rootEl) return
    hist.loading = false
    hist.error = error instanceof Error ? error.message : String(error)
    renderEditor(app)
  }
}

export function closeHistory(app) {
  const { state } = app
  const hist = state.history
  if (!hist.open) return
  window.clearTimeout(hist.closeTimer)
  hist.closeTimer = null
  stopHistoryPlayback(app)
  // Returning to the editor is deliberate. Only a new run or reselecting
  // this workflow after navigation should take over the canvas again.
  state.dismissedRunIds = new Set(state.runs.filter(isLiveRun).map((run) => run.runId))
  state.dismissedRunIds.add(hist.runId)
  app.dragState = null
  state.history = createHistory(hist.speed)
  Object.assign(state, hist.savedViewport)
  renderEditor(app)
}
