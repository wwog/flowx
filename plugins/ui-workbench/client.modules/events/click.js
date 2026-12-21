import { addNode, deleteEdge, deleteSelectedNode, openNextStep } from '../actions/graph.js'
import { closeHistory, openHistory } from '../actions/history.js'
import { refreshHistoryDetail } from '../actions/history-data.js'
import {
  historyClearSelection,
  historyNext,
  historyPrev,
  historySelectStep,
  historyShowOverview,
  historyTogglePlay,
  selectHistoryNode,
} from '../actions/playback.js'
import { refreshRuns } from '../actions/runs.js'
import { clearSelection } from '../actions/selection.js'
import {
  cancelLatestRun,
  createNewWorkflow,
  loadAll,
  resumeLatestWait,
  retryLatestRun,
  runWorkflow,
  saveWorkflow,
  selectWorkflow,
  toggleTriggers,
} from '../actions/workflows.js'
import { edgePortAnchor, updateSelectionClasses } from '../canvas/edges.js'
import { fitView, worldEl, zoomBy } from '../canvas/viewport.js'
import { effectiveEdgePort, selectedEdge } from '../model/graph.js'
import { replaceRunPanel } from '../views/editor.js'
import { renderSidebarOnly } from '../views/inspector.js'
import { updateToolState } from '../views/topbar.js'

export async function onClick(app, event) {
  const { state } = app
  const target = event.target
  if (!(target instanceof Element)) return
  const actionEl = target.closest('[data-action]')
  if (!(actionEl instanceof HTMLElement)) return
  const action = actionEl.dataset.action
  if (action === 'open-history') {
    void openHistory(app, actionEl.dataset.runId || null)
  } else if (action === 'close-history') {
    closeHistory(app)
  } else if (action === 'refresh-history') {
    await refreshHistoryDetail(app)
  } else if (action === 'history-select-step') {
    historySelectStep(app, Number(actionEl.dataset.stepIndex))
  } else if (action === 'history-select-node') {
    selectHistoryNode(app, actionEl.dataset.nodeId)
  } else if (action === 'history-back') {
    historyClearSelection(app)
  } else if (action === 'history-overview') {
    historyShowOverview(app)
  } else if (action === 'history-play') {
    historyTogglePlay(app)
  } else if (action === 'history-prev') {
    historyPrev(app)
  } else if (action === 'history-next') {
    historyNext(app)
  } else if (action === 'save') {
    void saveWorkflow(app)
  } else if (action === 'run') {
    void runWorkflow(app)
  } else if (action === 'toggle-triggers') {
    await toggleTriggers(app)
  } else if (action === 'select-workflow') {
    await selectWorkflow(app, actionEl.dataset.workflowId)
  } else if (action === 'new-workflow') {
    void createNewWorkflow(app)
  } else if (action === 'next-step') {
    const card = actionEl.closest('.fx-node')
    if (!(card instanceof HTMLElement)) return
    const fromPort = actionEl.dataset.fromPort
    const anchor = edgePortAnchor(card, fromPort ? `out:${fromPort}` : 'out')
    openNextStep(app, card.dataset.nodeId, fromPort, { x: anchor.x + 96, y: anchor.y - 85 })
  } else if (action === 'insert-step') {
    const insert = () => {
      if (!actionEl.isConnected || state.history.open) return
      const edge = state.draft.edges.find((item) => item.id === actionEl.dataset.insertEdge)
      if (!edge) return
      const fromPort = effectiveEdgePort(state, edge)
      const card = [...worldEl(app).querySelectorAll('.fx-node')].find((el) => el.dataset.nodeId === edge.from)
      const anchor = edgePortAnchor(card, fromPort ? `out:${fromPort}` : 'out')
      openNextStep(app, edge.from, fromPort, undefined, anchor)
    }
    // On short edges the button can cover the whole segment. Reserve double-click for deletion.
    window.clearTimeout(app.pendingInsert)
    if (!event.detail) insert()
    else if (event.detail === 1) app.pendingInsert = window.setTimeout(insert, 260)
  } else if (action === 'add-node') {
    addNode(app, actionEl.dataset.type)
  } else if (action === 'add-node-focus') {
    if (state.paletteOpen) return clearSelection(app)
    state.selectedNodeId = null
    state.selectedEdgeId = null
    state.helpNodeId = null
    state.paletteOpen = true
    state.paletteQuery = ''
    updateSelectionClasses(app)
    renderSidebarOnly(app)
    const search = app.rootEl.querySelector('[data-palette-search]')
    if (search) search.focus()
  } else if (action === 'toggle-help') {
    const id = state.selectedNodeId
    if (!id) return
    state.helpNodeId = state.helpNodeId === id ? null : id
    renderSidebarOnly(app)
  } else if (action === 'zoom-in') {
    zoomBy(app, 1.18)
  } else if (action === 'zoom-out') {
    zoomBy(app, 1 / 1.18)
  } else if (action === 'fit') {
    fitView(app)
  } else if (action === 'toggle-hand') {
    state.tool = state.tool === 'hand' ? 'select' : 'hand'
    updateToolState(app)
  } else if (action === 'toggle-runpanel') {
    state.runPanelOpen = !state.runPanelOpen
    replaceRunPanel(app)
  } else if (action === 'refresh-runs') {
    await refreshRuns(app, { forceDetail: true })
  } else if (action === 'cancel-run') {
    await cancelLatestRun(app)
  } else if (action === 'retry-run') {
    await retryLatestRun(app)
  } else if (action === 'resume-wait') {
    await resumeLatestWait(app)
  } else if (action === 'delete-node') {
    deleteSelectedNode(app)
  } else if (action === 'delete-edge') {
    deleteEdge(app, selectedEdge(state))
  } else if (action === 'back') {
    clearSelection(app)
  } else if (action === 'reload') {
    void loadAll(app)
  }
}
