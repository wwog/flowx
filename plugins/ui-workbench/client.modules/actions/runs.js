import { apiRequest, openEvents } from '@flowx/client-modules/ui'
import { runSnapshot } from '../model/trace.js'
import { activeRun, clearPendingRun, isLiveRun, LIVE_VIEW_DELAY_MS, RECENT_RUNS } from '../model/history.js'
import { discoverWorkflows } from './sync.js'
import { openHistory, refreshHistoryDetail, showRunResult } from './history.js'
import { updateActiveRun, updateRunControls } from '../views/workflow-actions.js'
import { updateWorkflowStatuses } from '../views/workflow-tree.js'
import { replaceRunPanel } from '../views/editor.js'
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
  // On first mount the explicit navigation target waits for the initial overview.
  if (app.target?.runId) return false
  return !app.state.busy && !app.state.workflow?.invalidFields?.size && !app.dragState && !app.connectState &&
    !document.querySelector('.fx-modal[open]') && !app.tree?.querySelector('[data-workflow-title]') &&
    !app.rootEl.querySelector('dialog[open], input:focus, textarea:focus, .fx-dropdown:focus, [data-sidebar] .invalid')
}

function refreshEditorResults(app, options, runListChanged, previous) {
  const { state } = app
  const changed = runChanged(state.latest?.run, previous?.run) || state.latest?.events.length !== previous?.events.length
  if (!options.silent || (options.preservePanel !== false && (runListChanged || changed))) replaceRunPanel(app)
  if (!state.history.open && (changed || options.forceDetail)) {
    refreshEditorNodeContext(app)
    if (syncTerminals(app)) drawEdges(app)
  }
}

async function refreshManualRun(app, pending) {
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
    await openHistory(app, run.runId, { live: true, detail })
    return
  }
  updateActiveRun(app)
}

function refreshViewedRun(app, force, runs = []) {
  const { open, loading, run, runId } = app.state.history
  if (!open || loading) return
  const listed = runs.find(item => item.runId === runId)
  const changed = listed ? runChanged(listed, run) : isLiveRun(run) || run?.status === 'interrupted'
  if (force || changed) return refreshHistoryDetail(app, { background: !force })
}

export async function refreshRuns(app, options = {}) {
  const { state } = app
  if (app.refreshRunsInFlight) {
    // A background tick must never downgrade an explicit refresh in the queue.
    if (options.forceDetail || !app.refreshRunsQueued) app.refreshRunsQueued = options
    return
  }
  const { workflow, pendingRun: pending, latest: previous } = state
  const stale = () => !app.rootEl || state.workflow !== workflow || state.pendingRun !== pending
  // A context menu can change any row while this overview is in flight.
  const enabledBeforeRefresh = new Map(state.workflows.map(item => [item, item.triggersEnabled]))
  app.refreshRunsInFlight = true
  try {
    if (!workflow) {
      await refreshViewedRun(app, options.forceDetail)
      await discoverWorkflows(app)
      return
    }
    const body = await apiRequest(`/runs?definitionId=${encodeURIComponent(workflow.id)}&overview=1&page=1&pageSize=${RECENT_RUNS}`)
    if (stale()) return
    if (body.overview) {
      state.overview = new Map(body.overview.map((item) => [item.id, item]))
      for (const item of state.workflows) {
        const info = state.overview.get(item.id)
        if (!info || item.savingTriggers || item.triggersEnabled !== enabledBeforeRefresh.get(item)) continue
        // Keeping a workflow off in another window clears its pause without flipping the switch.
        if (!info.autoPaused) item.needsManualEnable = false
        item.triggersEnabled = info.triggersEnabled
      }
      updateWorkflowStatuses(app)
      await discoverWorkflows(app, body.overview)
      if (stale()) return
    }
    const runs = body.runs || []
    const recent = new Set(runs.map((run) => run.runId))
    for (const run of body.activeRuns || []) {
      if (!recent.has(run.runId)) runs.push(run)
    }
    const runListChanged = runs.length !== state.runs.length ||
      runs.some((run, index) => runChanged(run, state.runs[index]))
    state.runs = runs
    if (pending) {
      await refreshManualRun(app, pending)
      if (app.rootEl && workflow === state.workflow && !state.history.open) refreshEditorResults(app, options, runListChanged, previous)
      return
    }
    const latest = runs[0] || null
    // Keep an explicitly selected run pinned, including when a different
    // run of this workflow is updated more recently.
    let viewedDetail
    if (state.history.open) {
      viewedDetail = await refreshViewedRun(app, options.forceDetail, runs)
    } else {
      const active = activeRun(runs.filter(run => !state.dismissedRunIds.has(run.runId)))
      if (active && canShowLiveView(app)) viewedDetail = await openHistory(app, active.runId, { live: true })
      else if (runListChanged) updateActiveRun(app)
    }
    if (stale()) return
    // Install details atomically. If a request fails, the previous snapshot
    // remains consistent and the next poll still detects the changed run.
    if (!latest) state.latest = null
    else if (viewedDetail?.run.runId === latest.runId) state.latest = viewedDetail
    else if (runChanged(latest, state.latest?.run) || options.forceDetail) {
      const detail = await apiRequest(`/runs/${encodeURIComponent(latest.runId)}`)
      if (stale()) return
      state.latest = runSnapshot(detail)
    }
    refreshEditorResults(app, options, runListChanged, previous)
  } catch {
    // A transient polling failure should not disturb editing; the next tick
    // or SSE event retries. Initial load errors are handled by loadAll(app).
  } finally {
    app.refreshRunsInFlight = false
    const queued = app.refreshRunsQueued
    app.refreshRunsQueued = null
    if (queued && app.rootEl) void refreshRuns(app, queued)
  }
}

export function needsRunRefresh(app) {
  return !!app.rootEl && (!!app.state.pendingRun || (app.rootEl.isConnected && !document.hidden))
}

function scheduleRunRefresh(app) {
  if (app.runRefreshTimer !== null || !needsRunRefresh(app)) return
  app.runRefreshTimer = window.setTimeout(() => {
    app.runRefreshTimer = null
    if (needsRunRefresh(app)) void refreshRuns(app, { silent: true })
  }, 120)
}

export function connectEvents(app, refreshNodes) {
  try {
    app.eventSource = openEvents('/api/events')
    if (!app.eventSource) return
    app.eventSource.addEventListener('nodes-changed', refreshNodes)
    app.eventSource.addEventListener('hello', refreshNodes)
    for (const event of ['hello', 'workflows-changed', 'run-event']) {
      app.eventSource.addEventListener(event, () => scheduleRunRefresh(app))
    }
  } catch {
    app.eventSource = null
  }
}
