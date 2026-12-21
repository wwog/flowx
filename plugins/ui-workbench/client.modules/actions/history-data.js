import { historySetStep } from './playback.js'
import { apiRequest } from '../api.js'
import { historyNodeById, syncHistoryFlow } from '../model/history.js'
import { normalizeHistorySteps } from '../model/trace.js'
import { renderEditor } from '../views/editor.js'

export async function loadHistoryRun(app, runId, options = {}) {
  const { state } = app
  const hist = state.history
  const token = ++hist.loadToken
  if (options.fresh) {
    hist.loading = true
    hist.error = null
  }
  try {
    const body = await apiRequest(`/runs/${encodeURIComponent(runId)}`)
    if (token !== hist.loadToken || !hist.open || hist.runId !== runId) return
    const firstLoad = hist.run === null
    const previousTotal = hist.steps.length
    const wasOverview = hist.revealedCount >= previousTotal && hist.currentStepIndex === null
    hist.run = body.run
    hist.events = body.events || []
    hist.workflow = body.workflow || null
    hist.steps = normalizeHistorySteps(hist.events, hist.run?.status)
    hist.loading = false
    hist.error = null
    if (options.fresh || firstLoad) {
      hist.revealedCount = hist.steps.length
      hist.currentStepIndex = null
      hist.selectedNodeId = null
      hist.playing = false
      state.fitPending = true
    } else {
      hist.revealedCount = wasOverview
        ? hist.steps.length
        : Math.min(hist.revealedCount, hist.steps.length)
      if (hist.currentStepIndex !== null) {
        if (hist.currentStepIndex >= hist.steps.length) {
          historySetStep(state, hist.steps.length - 1)
        } else if (!hist.selectedNodeId) {
          const step = hist.steps[hist.currentStepIndex]
          if (step?.graphNodeId && historyNodeById(state, step.graphNodeId)) {
            hist.selectedNodeId = step.graphNodeId
          }
        }
      }
      if (hist.selectedNodeId && !historyNodeById(state, hist.selectedNodeId)) {
        hist.selectedNodeId = null
      }
    }
    syncHistoryFlow(state)
    renderEditor(app)
  } catch (error) {
    if (token !== hist.loadToken || !hist.open || hist.runId !== runId) return
    hist.loading = false
    hist.error = error instanceof Error ? error.message : String(error)
    renderEditor(app)
  }
}

export async function refreshHistoryDetail(app) {
  const { state } = app
  const hist = state.history
  if (!hist.open || !hist.runId) return
  await loadHistoryRun(app, hist.runId, { fresh: false })
}
