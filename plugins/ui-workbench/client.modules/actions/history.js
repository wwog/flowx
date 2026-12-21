import { applyHistoryDetail } from './history-data.js'
import { apiRequest } from '../api.js'
import { STATUS_LABELS } from '../shared/format.js'
import { stopHistoryPlayback } from './playback.js'
import { isLiveRun } from '../model/history.js'
import { showToast } from '../ui/toast.js'
import { renderEditor } from '../views/editor.js'

function resetHistoryForRun(state, runId) {
  const hist = state.history
  hist.runId = runId
  hist.run = null
  hist.events = []
  hist.workflow = null
  hist.steps = []
  hist.revealedCount = 0
  hist.currentStepIndex = null
  hist.followedCallIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  hist.playing = false
  hist.loading = true
  hist.error = null
  hist.loadToken += 1
  state.zoom = 1
  state.panX = 0
  state.panY = 0
  state.fitPending = true
}

export async function openHistory(app, runId, { live = false } = {}) {
  const { state } = app
  const targetRunId = runId || state.latestRun?.runId || state.runs[0]?.runId
  if (!targetRunId) {
    showToast(app, '还没有可查看的执行历史', 'error')
    return
  }
  stopHistoryPlayback(app)
  const hist = state.history
  if (!hist.open) {
    hist.savedViewport = { zoom: state.zoom, panX: state.panX, panY: state.panY, fitPending: state.fitPending }
  }
  state.runPanelOpen = false
  hist.open = true
  hist.live = live
  resetHistoryForRun(state, targetRunId)
  renderEditor(app)
  return refreshHistoryDetail(app)
}

export async function refreshHistoryDetail(app) {
  const { state } = app
  const hist = state.history
  const runId = hist.runId
  if (!hist.open || !runId) return
  const token = ++hist.loadToken
  try {
    const body = await apiRequest(`/runs/${encodeURIComponent(runId)}`)
    if (token !== hist.loadToken || !app.rootEl) return
    const { run } = body
    // A short manual run can finish before its very first detail response.
    // Opening a finished run from history must still allow playback.
    if (isLiveRun(run)) hist.live = true
    if (hist.live && ['completed', 'failed', 'cancelled'].includes(run.status)) {
      state.runs = state.runs.map((item) => item.runId === runId ? run : item)
      if (!state.latestRun || state.latestRun.runId === runId || run.updatedAt > state.latestRun.updatedAt) {
        state.latestRun = run
        state.latestEvents = body.events || []
        state.latestEventsRunId = runId
      }
      closeHistory(app)
      showToast(app, `运行${STATUS_LABELS[run.status]}`, run.status === 'failed' ? 'error' : '')
      return body
    }
    applyHistoryDetail(state, body)
    renderEditor(app)
    return body
  } catch (error) {
    if (token !== hist.loadToken || !app.rootEl) return
    hist.loading = false
    hist.error = error instanceof Error ? error.message : String(error)
    renderEditor(app)
  }
}

export function closeHistory(app) {
  const { state } = app
  const hist = state.history
  if (!hist.open) return
  stopHistoryPlayback(app)
  // Returning to the editor is deliberate. Only a new run or reselecting
  // this workflow after navigation should take over the canvas again.
  state.dismissedRunIds = new Set(state.runs.filter(isLiveRun).map((run) => run.runId))
  state.dismissedRunIds.add(hist.runId)
  hist.open = false
  hist.live = false
  hist.loading = false
  app.dragState = null
  hist.loadToken += 1
  const saved = hist.savedViewport
  if (saved) {
    state.zoom = saved.zoom
    state.panX = saved.panX
    state.panY = saved.panY
  }
  hist.savedViewport = null
  hist.query = null
  hist.runId = null
  hist.run = null
  hist.events = []
  hist.workflow = null
  hist.steps = []
  hist.revealedCount = 0
  hist.currentStepIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  state.fitPending = saved?.fitPending ?? false
  renderEditor(app)
}
