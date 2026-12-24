import { apiRequest } from '@flowx/client-modules/ui'
import { runSnapshot } from '../model/trace.js'
import { activeRun, clearPendingRun, isLiveRun, LIVE_VIEW_DELAY_MS, RECENT_RUNS } from '../model/history.js'
import { applyWorkflow, viewWorkflow } from '../model/workflow.js'
import { openHistory, refreshHistoryDetail, showRunResult } from './history.js'
import { renderTriggerSwitch, updateActiveRun, updateRunControls } from '../views/topbar.js'
import { renderWorkflowTree, updateWorkflowStatuses } from '../views/workflow-tree.js'
import { renderEditor, replaceRunPanel } from '../views/editor.js'
import { refreshEditorNodeContext } from '../views/run-context.js'
import { syncTerminals } from '../views/terminal.js'
import { drawEdges } from '../canvas/edges.js'

function runChanged(run, previous) {
  return run?.runId !== previous?.runId || run?.status !== previous?.status ||
    run?.updatedAt !== previous?.updatedAt || run?.callCount !== previous?.callCount
}

export function trackManualRun(app, runId) {
  const { state } = app
  const pending = state.pendingRun = { runId, timer: null }
  pending.timer = window.setTimeout(() => {
    if (state.pendingRun !== pending || !app.rootEl) return
    pending.timer = null
    // Recheck the host, even when there have been no progress events.
    void refreshRuns(app, { silent: true })
  }, LIVE_VIEW_DELAY_MS)
  void refreshRuns(app, { silent: true })
}

function canShowLiveView(app) {
  return !app.state.busy && !app.dragState && !app.connectState && !document.querySelector('.fx-modal[open]') &&
    !app.rootEl.querySelector('dialog[open], input:focus, textarea:focus, .fx-dropdown:focus, [data-sidebar] .invalid')
}

function refreshEditorResults(app, options, runListChanged) {
  const { state } = app
  const run = state.latest?.run
  const signature = run
    ? `${run.runId}:${run.status}:${run.updatedAt || ''}:${state.latest.events.length}`
    : 'none'
  const changed = signature !== state.lastRunPanelSignature
  if (!options.silent || (options.preservePanel !== false && (runListChanged || changed))) replaceRunPanel(app)
  state.lastRunPanelSignature = signature
  if (!state.history.open && (changed || options.forceDetail)) {
    refreshEditorNodeContext(app)
    if (syncTerminals(app)) drawEdges(app)
  }
}

async function refreshManualRun(app, pending, options, runListChanged) {
  const { state } = app
  // A request already in flight when the timer fires can contain stale
  // progress. Only switch on a detail fetched after the delay.
  const ready = pending.timer === null
  const detail = runSnapshot(await apiRequest(`/runs/${encodeURIComponent(pending.runId)}`))
  if (!app.rootEl || pending !== state.pendingRun) return
  const { run } = detail
  state.runs = [run, ...state.runs.filter(item => item.runId !== run.runId)]
  state.latest = detail
  if (!isLiveRun(run)) {
    clearPendingRun(state)
    updateRunControls(app)
    showRunResult(app, detail)
  } else if ((ready || (run.wait && !run.wait.managed)) && canShowLiveView(app)) {
    return openHistory(app, run.runId, { live: true, detail })
  }
  updateActiveRun(app)
  refreshEditorResults(app, options, runListChanged)
}

// The workbench stays mounted while Agent or another tab creates workflows.
// Keep existing objects intact: they own the editor draft and pending saves.
export async function discoverWorkflows(app, overview) {
  const { state } = app
  if (app.importing || state.loading || state.busy || state.error) return
  const known = new Set(state.workflows.map(item => item.id))
  if (overview && !overview.some(item => !known.has(item.id))) return
  // A failed list request should not suppress run updates. Retry on the next poll.
  const result = await apiRequest('/workflows').catch(() => null)
  if (!result || !app.rootEl || app.importing || state.loading || state.busy) return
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
  const pending = state.pendingRun
  // A context menu can change any row while this overview is in flight.
  const enabledBeforeRefresh = new Map(state.workflows.map(item => [item, item.triggersEnabled]))
  app.refreshRunsInFlight = true
  try {
    if (!workflowId) {
      if (state.history.open && !state.history.loading && (options.forceDetail ||
          isLiveRun(state.history.run) || state.history.run?.status === 'interrupted')) {
        await refreshHistoryDetail(app, { background: !options.forceDetail })
      }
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
        if (item.savingTriggers || item.triggersEnabled !== enabledBeforeRefresh.get(item)) continue
        // Keeping a workflow off in another window clears its pause without flipping the switch.
        if (!info.autoPaused) item.needsManualEnable = false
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
    if (pending !== state.pendingRun) return
    const runs = body.runs || []
    const recent = new Set(runs.map((run) => run.runId))
    for (const run of body.activeRuns || []) {
      if (!recent.has(run.runId)) runs.push(run)
    }
    const runListChanged = runs.length !== state.runs.length ||
      runs.some((run, index) => runChanged(run, state.runs[index]))
    state.runs = runs
    if (pending) {
      await refreshManualRun(app, pending, options, runListChanged)
      return
    }
    const latest = runs[0] || null
    // Keep an explicitly selected run pinned, including when a different
    // run of this workflow is updated more recently.
    const hist = state.history
    let viewedDetail
    if (!hist.open) {
      const active = activeRun(runs.filter((run) => !state.dismissedRunIds.has(run.runId)))
      if (active && canShowLiveView(app)) {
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
        viewedDetail = await refreshHistoryDetail(app, { background: !options.forceDetail })
      }
    }
    if (!app.rootEl || state.selectedWorkflowId !== workflowId || pending !== state.pendingRun) return
    // Install details atomically. If a request fails, the previous snapshot
    // remains consistent and the next poll still detects the changed run.
    if (!latest) state.latest = null
    else if (viewedDetail?.run.runId === latest.runId) state.latest = viewedDetail
    else if (runChanged(latest, state.latest?.run) || options.forceDetail) {
      const detail = await apiRequest(`/runs/${encodeURIComponent(latest.runId)}`)
      if (!app.rootEl || state.selectedWorkflowId !== workflowId || pending !== state.pendingRun) return
      state.latest = runSnapshot(detail)
    }
    refreshEditorResults(app, options, runListChanged)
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
