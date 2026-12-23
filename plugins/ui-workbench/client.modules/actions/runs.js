import { activeRun, isLiveRun, RECENT_RUNS } from '../model/history.js'
import { applyWorkflow, viewWorkflow } from '../model/workflow.js'
import { openHistory, refreshHistoryDetail } from './history.js'
import { renderTriggerSwitch, updateActiveRun } from '../views/topbar.js'
import { renderWorkflowTree, updateWorkflowStatuses } from '../views/workflow-tree.js'
import { apiRequest } from '../api.js'
import { renderEditor, replaceRunPanel } from '../views/editor.js'
import { refreshEditorNodeContext } from '../views/run-context.js'

function runChanged(run, previous) {
  return run?.runId !== previous?.runId || run?.status !== previous?.status ||
    run?.updatedAt !== previous?.updatedAt || run?.callCount !== previous?.callCount
}

// The workbench stays mounted while Agent or another tab creates workflows.
// Keep existing objects intact: they own the editor draft and pending saves.
async function discoverWorkflows(app, overview) {
  const { state } = app
  if (state.loading || state.busy || state.error) return
  const known = new Set(state.workflows.map(item => item.id))
  if (overview && !overview.some(item => !known.has(item.id))) return
  // A failed list request should not suppress run updates. Retry on the next poll.
  const result = await apiRequest('/workflows').catch(() => null)
  if (!result || !app.rootEl || state.loading || state.busy) return
  // A local create or delete may have completed during the request.
  for (const item of state.workflows) known.add(item.id)
  const added = result.workflows.filter(item => item.graph && !known.has(item.id)).map(viewWorkflow)
  if (!added.length) return
  state.workflows.unshift(...added)
  if (state.workflow) {
    renderWorkflowTree(app)
  } else {
    applyWorkflow(state, added[0])
    renderEditor(app)
    app.refreshRunsQueued = true
  }
}

export async function refreshRuns(app, options = {}) {
  const { state } = app
  if (app.refreshRunsInFlight) {
    app.refreshRunsQueued = true
    return
  }
  const workflowId = state.selectedWorkflowId
  const enabledBeforeRefresh = state.workflow?.triggersEnabled
  app.refreshRunsInFlight = true
  try {
    if (!workflowId) {
      await discoverWorkflows(app)
      return
    }
    const body = await apiRequest(`/runs?definitionId=${encodeURIComponent(workflowId)}&overview=1&page=1&pageSize=${RECENT_RUNS}`)
    if (!app.rootEl || state.selectedWorkflowId !== workflowId) return
    if (body.overview) {
      state.overview = new Map(body.overview.map((item) => [item.id, item]))
      for (const item of state.workflows) {
        const info = state.overview.get(item.id)
        if (!info) continue
        if (item.id === workflowId && (state.busy === 'triggers' || item.triggersEnabled !== enabledBeforeRefresh)) continue
        if (item.triggersEnabled === info.triggersEnabled) continue
        item.triggersEnabled = info.triggersEnabled
        if (item.id === workflowId) {
          const toggle = app.rootEl?.querySelector('[data-action="toggle-triggers"]')
          if (toggle) toggle.replaceWith(renderTriggerSwitch(state))
        }
      }
      updateWorkflowStatuses(app)
      await discoverWorkflows(app, body.overview)
      if (!app.rootEl || state.selectedWorkflowId !== workflowId) return
    }
    const runs = body.runs || []
    const recent = new Set(runs.map((run) => run.runId))
    for (const run of body.activeRuns || []) {
      if (!recent.has(run.runId)) runs.push(run)
    }
    const runListChanged = runs.length !== state.runs.length ||
      runs.some((run, index) => runChanged(run, state.runs[index]))
    state.runs = runs
    const latest = runs[0] || null
    const latestChanged = runChanged(latest, state.latestRun)
    if (latestChanged) state.latestRun = latest
    // Keep an explicitly selected run pinned, including when a different
    // run of this workflow is updated more recently.
    const hist = state.history
    let viewedDetail
    if (!hist.open) {
      const active = activeRun(runs.filter((run) => !state.dismissedRunIds.has(run.runId)))
      if (active && !state.busy && !app.dragState && !app.connectState && !document.querySelector('.fx-modal[open]') &&
          !app.rootEl.querySelector('dialog[open], input:focus, textarea:focus, .fx-dropdown:focus, [data-sidebar] .invalid')) {
        viewedDetail = await openHistory(app, active.runId, { live: true })
      } else if (runListChanged) {
        updateActiveRun(app)
      }
    } else {
      const listed = runs.find((item) => item.runId === hist.runId)
      const current = hist.run
      const changed = listed
        ? runChanged(listed, current)
        : isLiveRun(current) || current?.status === 'interrupted'
      if (!hist.loading && (changed || options.forceDetail)) {
        viewedDetail = await refreshHistoryDetail(app)
      }
    }
    if (!app.rootEl || state.selectedWorkflowId !== workflowId) return
    // Closing a finished live view already refreshed the editor with this response.
    if (!hist.open && latest && viewedDetail?.run.runId === latest.runId) return
    if (latest && hist.run?.runId === latest.runId) {
      state.latestRun = hist.run
      state.latestEvents = hist.events
      state.latestEventsRunId = hist.runId
      return
    }
    if (latest) {
      if (latestChanged || state.latestEventsRunId !== latest.runId || options.forceDetail) {
        const detail = await apiRequest(`/runs/${encodeURIComponent(latest.runId)}`)
        if (!app.rootEl || state.selectedWorkflowId !== workflowId) return
        state.latestRun = detail.run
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
    const contextChanged = signature !== state.lastRunPanelSignature || options.forceDetail
    if (!options.silent) replaceRunPanel(app)
    else if (options.preservePanel !== false && (runListChanged || signature !== state.lastRunPanelSignature)) replaceRunPanel(app)
    state.lastRunPanelSignature = signature
    if (!state.history.open && contextChanged) refreshEditorNodeContext(app)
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

export function connectEvents(app, refreshNodes) {
  if (typeof EventSource === 'undefined') return
  try {
    app.eventSource = new EventSource('/api/events')
    app.eventSource.addEventListener('nodes-changed', refreshNodes)
    app.eventSource.addEventListener('hello', refreshNodes)
    app.eventSource.addEventListener('run-event', () => scheduleRunRefresh(app))
  } catch {
    app.eventSource = null
  }
}
