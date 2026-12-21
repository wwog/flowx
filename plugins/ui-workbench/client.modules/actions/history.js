import { loadHistoryRun } from './history-data.js'
import { stopHistoryPlayback } from './playback.js'
import { refreshRuns } from './runs.js'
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

export async function openHistory(app, runId) {
  const { state } = app
  const targetRunId = runId || state.latestRun?.runId || state.runs[0]?.runId
  if (!targetRunId) {
    showToast(app, '还没有可查看的执行历史', 'error')
    return
  }
  stopHistoryPlayback(app)
  const hist = state.history
  if (!hist.open) {
    hist.savedViewport = { zoom: state.zoom, panX: state.panX, panY: state.panY }
  }
  state.runPanelOpen = false
  hist.open = true
  resetHistoryForRun(state, targetRunId)
  renderEditor(app)
  await loadHistoryRun(app, targetRunId, { fresh: true })
  if (state.history.open) void refreshRuns(app, { silent: true })
}

export function closeHistory(app) {
  const { state } = app
  const hist = state.history
  if (!hist.open) return
  stopHistoryPlayback(app)
  hist.open = false
  hist.loadToken += 1
  const saved = hist.savedViewport
  if (saved) {
    state.zoom = saved.zoom
    state.panX = saved.panX
    state.panY = saved.panY
  }
  hist.savedViewport = null
  hist.runId = null
  hist.run = null
  hist.events = []
  hist.workflow = null
  hist.steps = []
  hist.revealedCount = 0
  hist.currentStepIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  state.fitPending = false
  renderEditor(app)
}

export async function switchHistoryRun(app, runId) {
  const { state } = app
  const hist = state.history
  if (!hist.open || !runId || runId === hist.runId) return
  stopHistoryPlayback(app)
  resetHistoryForRun(state, runId)
  renderEditor(app)
  await loadHistoryRun(app, runId, { fresh: true })
}
