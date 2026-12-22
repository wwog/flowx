import { historyFlowEdgesForStep, historyNodeById, syncHistoryFlow } from '../model/history.js'
import { renderEditor } from '../views/editor.js'

const HISTORY_PLAY_BASE_MS = 900

export function historySetStep(state, index) {
  const hist = state.history
  const step = hist.steps[index] || null
  hist.currentStepIndex = step ? index : null
  hist.selectedNodeId =
    step && step.graphNodeId && historyNodeById(state, step.graphNodeId) ? step.graphNodeId : null
  hist.flow = step ? historyFlowEdgesForStep(state, step) : null
}

export function stopHistoryPlayback(app) {
  const { state } = app
  if (app.historyPlayTimer !== null) {
    window.clearTimeout(app.historyPlayTimer)
    app.historyPlayTimer = null
  }
  state.history.playing = false
}

export function historySelectStep(app, index) {
  const { state } = app
  const hist = state.history
  if (!Number.isInteger(index) || index < 0 || index >= hist.steps.length) return
  if (index >= hist.revealedCount) return
  stopHistoryPlayback(app)
  historySetStep(state, index)
  renderEditor(app)
}

export function selectHistoryNode(app, id) {
  const { state } = app
  const hist = state.history
  const node = historyNodeById(state, id)
  if (!node) return
  stopHistoryPlayback(app)
  hist.selectedNodeId = id
  const current = hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  const visible = hist.steps.slice(0, hist.revealedCount)
  const occurrences = visible.filter((step) => step.graphNodeId === id)
  if (occurrences.length === 0) hist.currentStepIndex = null
  else if (!current || current.graphNodeId !== id) hist.currentStepIndex = occurrences.at(-1).index
  syncHistoryFlow(state)
  renderEditor(app)
}

export function historyClearSelection(app) {
  const { state } = app
  stopHistoryPlayback(app)
  state.history.selectedNodeId = null
  state.history.currentStepIndex = null
  syncHistoryFlow(state)
  renderEditor(app)
}

export function historyShowOverview(app) {
  const { state } = app
  stopHistoryPlayback(app)
  const hist = state.history
  hist.revealedCount = hist.steps.length
  hist.currentStepIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  renderEditor(app)
}

export function historyNext(app) {
  const { state } = app
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  stopHistoryPlayback(app)
  if (hist.currentStepIndex === null && hist.revealedCount >= total) {
    hist.revealedCount = 1
    historySetStep(state, 0)
  } else if (hist.revealedCount < total) {
    hist.revealedCount += 1
    historySetStep(state, hist.revealedCount - 1)
  } else if (hist.currentStepIndex !== null && hist.currentStepIndex < total - 1) {
    historySetStep(state, hist.currentStepIndex + 1)
  }
  renderEditor(app)
}

export function historyPrev(app) {
  const { state } = app
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  stopHistoryPlayback(app)
  if (hist.revealedCount < total) {
    hist.revealedCount = Math.max(0, hist.revealedCount - 1)
    if (hist.revealedCount > 0) historySetStep(state, hist.revealedCount - 1)
    else {
      hist.currentStepIndex = null
      hist.selectedNodeId = null
      hist.flow = null
    }
  } else if (hist.currentStepIndex === null) {
    historySetStep(state, total - 1)
  } else if (hist.currentStepIndex > 0) {
    historySetStep(state, hist.currentStepIndex - 1)
  }
  renderEditor(app)
}

export function scheduleHistoryTick(app) {
  const { state } = app
  if (app.historyPlayTimer !== null) window.clearTimeout(app.historyPlayTimer)
  const delay = Math.max(80, Math.round(HISTORY_PLAY_BASE_MS / (state.history.speed || 1)))
  app.historyPlayTimer = window.setTimeout(() => {
    app.historyPlayTimer = null
    const hist = state.history
    if (!hist.open || !hist.playing) return
    // Rebuilding the page would dismiss the open speed or occurrence menu.
    if (app.rootEl?.querySelector('.fx-dropdown[aria-expanded=true]')) return scheduleHistoryTick(app)
    if (hist.revealedCount >= hist.steps.length) {
      hist.playing = false
      renderEditor(app)
      return
    }
    hist.revealedCount += 1
    historySetStep(state, hist.revealedCount - 1)
    if (hist.revealedCount >= hist.steps.length) hist.playing = false
    renderEditor(app)
    if (hist.playing) scheduleHistoryTick(app)
  }, delay)
}

export function historyTogglePlay(app) {
  const { state } = app
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  if (hist.playing) {
    stopHistoryPlayback(app)
    renderEditor(app)
    return
  }
  if (hist.revealedCount === 0 || hist.revealedCount >= total) {
    hist.revealedCount = 0
    hist.currentStepIndex = null
    hist.selectedNodeId = null
    hist.flow = null
  }
  hist.playing = true
  renderEditor(app)
  scheduleHistoryTick(app)
}
