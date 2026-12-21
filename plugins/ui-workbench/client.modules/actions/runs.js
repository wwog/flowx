import { refreshHistoryDetail } from './history-data.js'
import { apiRequest } from '../api.js'
import { renderEditor, replaceRunPanel } from '../views/editor.js'
import { refreshEditorNodeContext } from '../views/run-context.js'
import { updateLive } from '../views/topbar.js'

export async function refreshRuns(app, options = {}) {
  const { state } = app
  if (app.refreshRunsInFlight) {
    app.refreshRunsQueued = true
    return
  }
  const workflowId = state.selectedWorkflowId
  if (!workflowId) return
  app.refreshRunsInFlight = true
  try {
    const body = await apiRequest(`/runs?definitionId=${encodeURIComponent(workflowId)}`)
    if (state.selectedWorkflowId !== workflowId) return
    const runs = (body.runs || []).slice().sort((left, right) => {
      const l = String(left.updatedAt || left.createdAt || '')
      const r = String(right.updatedAt || right.createdAt || '')
      if (l !== r) return r.localeCompare(l)
      return String(left.runId).localeCompare(String(right.runId))
    })
    const previousRunListSignature = state.runs
      .map((item) => `${item.runId}:${item.status}:${item.updatedAt || ''}`)
      .join('|')
    state.runs = runs
    const runListChanged =
      runs
        .map((item) => `${item.runId}:${item.status}:${item.updatedAt || ''}`)
        .join('|') !== previousRunListSignature
    const latest = runs[0] || null
    const previousSignature = state.latestRun
      ? `${state.latestRun.runId}:${state.latestRun.status}:${state.latestRun.updatedAt || ''}`
      : ''
    const nextSignature = latest ? `${latest.runId}:${latest.status}:${latest.updatedAt || ''}` : ''
    state.latestRun = latest
    if (latest) {
      if (previousSignature !== nextSignature || state.latestEventsRunId !== latest.runId || options.forceDetail) {
        const detail = await apiRequest(`/runs/${encodeURIComponent(latest.runId)}`)
        if (state.selectedWorkflowId !== workflowId) return
        state.latestEvents = detail.events || []
        state.latestEventsRunId = latest.runId
      }
    } else {
      state.latestEvents = []
      state.latestEventsRunId = null
    }
    const signature = latest
      ? `${latest.runId}:${latest.status}:${latest.updatedAt || ''}:${state.latestEvents.length}`
      : 'none'
    if (!options.silent) replaceRunPanel(app)
    else if (options.preservePanel !== false && signature !== state.lastRunPanelSignature) replaceRunPanel(app)
    state.lastRunPanelSignature = signature
    if (state.history.open && state.history.runId) {
      const listed = runs.find((item) => item.runId === state.history.runId)
      const current = state.history.run
      if (listed && (!current || listed.status !== current.status || listed.updatedAt !== current.updatedAt)) {
        void refreshHistoryDetail(app)
      } else if (runListChanged) {
        renderEditor(app)
      }
    } else if (!state.history.open) {
      refreshEditorNodeContext(app)
    }
  } catch {
    // A transient polling failure should not disturb editing; the next tick
    // or SSE event retries. Initial load errors are handled by loadAll(app).
  } finally {
    app.refreshRunsInFlight = false
    if (app.refreshRunsQueued) {
      app.refreshRunsQueued = false
      void refreshRuns(app, { silent: true })
    }
  }
}

function scheduleRunRefresh(app) {
  if (app.runRefreshTimer !== null) return
  app.runRefreshTimer = window.setTimeout(() => {
    app.runRefreshTimer = null
    void refreshRuns(app, { silent: true })
  }, 120)
}

export function connectEvents(app) {
  const { state } = app
  if (typeof EventSource === 'undefined') return
  try {
    app.eventSource = new EventSource('/api/events')
    app.eventSource.addEventListener('hello', () => {
      state.sseConnected = true
      updateLive(app)
    })
    app.eventSource.addEventListener('run-event', () => {
      scheduleRunRefresh(app)
    })
    app.eventSource.onerror = () => {
      state.sseConnected = false
      updateLive(app)
    }
  } catch {
    app.eventSource = null
    state.sseConnected = false
  }
}
