import { historyClearSelection } from './playback.js'
import { updateSelectionClasses } from '../canvas/edges.js'
import { renderSidebarOnly } from '../views/inspector.js'

export function clearSelection(app) {
  const { state } = app
  if (!state.paletteOpen && state.selectedNodeId === null && state.selectedEdgeId === null) return
  state.paletteOpen = false
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  updateSelectionClasses(app)
  renderSidebarOnly(app)
}

export function clearActiveSelection(app) {
  const { state } = app
  if (state.history.open) {
    historyClearSelection(app)
    return
  }
  clearSelection(app)
}

export function selectNode(app, id) {
  const { state } = app
  if (state.selectedNodeId === id && state.selectedEdgeId === null) return
  state.paletteOpen = false
  state.selectedNodeId = id
  state.selectedEdgeId = null
  state.helpNodeId = null
  updateSelectionClasses(app)
  renderSidebarOnly(app)
}

export function selectEdge(app, id, clientX) {
  const { state } = app
  state.paletteOpen = false
  state.selectedEdgeId = id
  state.selectedNodeId = null
  state.helpNodeId = null
  updateSelectionClasses(app)
  renderSidebarOnly(app)
  // Keep the hit path under the pointer for the second click of a double-click.
  const panel = app.rootEl.querySelector('.fx-editor-panel')
  if (panel && clientX >= panel.getBoundingClientRect().left - 8) {
    panel.classList.add('fx-edge-panel-left')
  }
}
