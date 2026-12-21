import { historySetStep } from './playback.js'
import { historyNodeById, isLiveRun, syncHistoryFlow } from '../model/history.js'
import { normalizeHistorySteps } from '../model/trace.js'

export function applyHistoryDetail(state, body) {
  const hist = state.history
  const firstLoad = hist.run === null
  const previousTotal = hist.steps.length
  const wasOverview = isLiveRun(hist.run) || (hist.revealedCount >= previousTotal && hist.currentStepIndex === null)
  hist.run = body.run
  hist.events = body.events || []
  hist.workflow = body.workflow || null
  hist.steps = normalizeHistorySteps(hist.events, hist.run?.status)
  hist.loading = false
  hist.error = null
  if (firstLoad) {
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
}
