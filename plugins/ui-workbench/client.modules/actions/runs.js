import { renderTriggerSwitch } from '../views/topbar.js'
import { updateWorkflowStatuses } from '../views/workflow-tree.js'
import { refreshHistoryDetail } from './history-data.js'
import { apiRequest } from '../api.js'
import { renderEditor, replaceRunPanel } from '../views/editor.js'
import { refreshEditorNodeContext } from '../views/run-context.js'

export async function refreshRuns(app, options = {}) {
  const { state } = app
  if (app.refreshRunsInFlight) {
    app.refreshRunsQueued = true
    return
  }
  const workflowId = state.selectedWorkflowId
  const enabledBeforeRefresh = state.workflow?.triggersEnabled
  if (!workflowId) return
  app.refreshRunsInFlight = true
  try {
    const body = await apiRequest(`/runs?definitionId=${encodeURIComponent(workflowId)}&overview=1`)
    if (state.selectedWorkflowId !== workflowId) return
    if (body.overview) {
      state.overview = new Map(body.overview.map((item) => [item.id, item]))
      for (const item of state.workflows) {
        const info = state.overview.get(item.id)
        if (!info) continue
        if (item.id === workflowId && (state.busy === 'triggers' || item.triggersEnabled !== enabledBeforeRefresh)) continue
        item.triggersEnabled = info.triggersEnabled
        if (item.id === workflowId && state.workflow.triggersEnabled !== info.triggersEnabled) {
          state.workflow.triggersEnabled = info.triggersEnabled
          const toggle = app.rootEl?.querySelector('[data-action="toggle-triggers"]')
          if (toggle) toggle.replaceWith(renderTriggerSwitch(state))
        }
      }
      updateWorkflowStatuses(app)
    }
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
    else if (options.preservePanel !== false && (runListChanged || signature !== state.lastRunPanelSignature)) replaceRunPanel(app)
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
  if (typeof EventSource === 'undefined') return
  try {
    app.eventSource = new EventSource('/api/events')
    app.eventSource.addEventListener('run-event', () => scheduleRunRefresh(app))
  } catch {
    app.eventSource = null
  }
}
