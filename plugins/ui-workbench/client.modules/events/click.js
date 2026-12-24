import { addNode, deleteEdge, deleteNode, openNextStep } from '../actions/graph.js'
import { closeHistory, openHistory, refreshHistoryDetail } from '../actions/history.js'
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
import { clearSelection, selectNode } from '../actions/selection.js'
import {
  cancelRun,
  cloneWorkflow,
  copyWorkflowId,
  createNewWorkflow,
  deleteWorkflow,
  exportWorkflow,
  loadAll,
  resumeWait,
  recoverRun,
  runWorkflow,
  saveDraftCopy,
  selectWorkflow,
  setPendingTriggers,
  toggleTriggers,
} from '../actions/workflows.js'
import { edgePortAnchor, updateSelectionClasses } from '../canvas/edges.js'
import { fitView, revealSelectedNode, worldEl } from '../canvas/viewport.js'
import { selectedEdge, selectedNode } from '../model/graph.js'
import { editNode, scheduleAutosave } from '../actions/autosave.js'
import { replaceRunPanel } from '../views/editor.js'
import { showRunPicker } from '../views/history/run-picker.js'
import { renderSidebarOnly } from '../views/inspector.js'
import { closeWorkflowMenu } from '../views/workflow-tree.js'
import { closeToolbarMenu } from '../views/world.js'

export async function onClick(app, event) {
  const { state } = app
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('.fx-terminal')) {
    if (window.getSelection()?.type === 'Range') return
    if (!state.history.open) {
      selectNode(app, target.closest('.fx-node').dataset.nodeId)
      return revealSelectedNode(app)
    }
  }
  const actionEl = target.closest('[data-action]')
  if (!(actionEl instanceof HTMLElement)) return
  const action = actionEl.dataset.action
  if (actionEl.closest('.fx-workflow-menu')) closeWorkflowMenu(app, true)
  if (action === 'reset-retry') {
    const node = selectedNode(state)
    if (!node?.retry) return
    await editNode(app, () => {
      delete node.retry
      renderSidebarOnly(app)
      scheduleAutosave(app)
    })
  } else if (action === 'browse-runs') {
    if (state.runPanelOpen) {
      state.runPanelOpen = false
      replaceRunPanel(app)
    }
    showRunPicker(app, (runId) => {
      if (runId !== state.history.runId) void openHistory(app, runId)
    })
  } else if (action === 'open-history') {
    void openHistory(app, actionEl.dataset.runId || null, { live: !!actionEl.closest('[data-active-run]') })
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
  } else if (action === 'run') {
    void runWorkflow(app)
  } else if (action === 'run-node') {
    closeToolbarMenu(app)
    const { node, mode, reuseRunId } = actionEl.dataset
    if (node === state.selectedNodeId) void runWorkflow(app, { nodeId: node, mode, reuseRunId })
  } else if (action === 'save-draft-copy') {
    await saveDraftCopy(app)
  } else if (action === 'toggle-triggers') {
    await toggleTriggers(app)
  } else if (action === 'enable-workflow' || action === 'keep-disabled') {
    await setPendingTriggers(app, actionEl.dataset.id, action === 'enable-workflow')
  } else if (action === 'select-workflow') {
    await selectWorkflow(app, actionEl.dataset.workflowId)
  } else if (action === 'new-workflow') {
    void createNewWorkflow(app)
  } else if (action === 'import-workflow') {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = '.flowx.json,.json,application/json'
    picker.multiple = true
    picker.onchange = () => app.importFiles([...picker.files])
    picker.click()
  } else if (action === 'export-workflow') {
    await exportWorkflow(app, actionEl.dataset.id)
  } else if (action === 'copy-workflow-id') {
    await copyWorkflowId(app, actionEl.dataset.id)
  } else if (action === 'clone-workflow') {
    await cloneWorkflow(app, actionEl.dataset.id)
  } else if (action === 'delete-workflow') {
    await deleteWorkflow(app, actionEl.dataset.id)
  } else if (action === 'next-step') {
    const card = actionEl.closest('.fx-node')
    if (!(card instanceof HTMLElement)) return
    const fromPort = actionEl.dataset.fromPort
    const anchor = edgePortAnchor(card, fromPort ? `out:${fromPort}` : 'out')
    openNextStep(app, card.dataset.nodeId, fromPort, undefined, anchor)
  } else if (action === 'insert-step') {
    const insert = () => {
      if (!actionEl.isConnected || state.history.open) return
      const edge = state.draft.edges.find((item) => item.id === actionEl.dataset.insertEdge)
      if (!edge) return
      const fromPort = edge.fromPort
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
  } else if (action === 'fit') {
    fitView(app)
  } else if (action === 'toggle-runpanel') {
    state.runPanelOpen = !state.runPanelOpen
    replaceRunPanel(app)
  } else if (action === 'refresh-runs') {
    await refreshRuns(app, { forceDetail: true })
  } else if (action === 'cancel-run') {
    await cancelRun(app, actionEl.dataset.runId)
  } else if (action === 'retry-run' || action === 'confirm-run') {
    await recoverRun(app, actionEl.dataset, action === 'confirm-run')
  } else if (action === 'resume-wait') {
    await resumeWait(app, actionEl.dataset.waitId)
  } else if (action === 'delete-node') {
    deleteNode(app, actionEl.dataset.node)
  } else if (action === 'delete-edge') {
    deleteEdge(app, selectedEdge(state))
  } else if (action === 'back') {
    clearSelection(app)
  } else if (action === 'reload') {
    void loadAll(app)
  }
}
