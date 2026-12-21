import { renderWorkflowTree } from './workflow-tree.js'
import { clearConnection, drawEdges } from '../canvas/edges.js'
import { applyTransform, fitView, revealSelectedNode } from '../canvas/viewport.js'
import { h, setChildren } from '../ui/dom.js'
import { renderCanvasArea } from './canvas.js'
import { renderHistoryPage } from './history/page.js'
import { renderEditorPanel } from './inspector.js'
import { renderRunPanel } from './run-panel.js'
import { renderTopbar, updateDirtyIndicator, updateToolState } from './topbar.js'

function renderWorkflowPage(state) {
  return [
    renderTopbar(state),
    h('div', { class: 'fx-main' }, renderCanvasArea(state), renderEditorPanel(state)),
  ]
}

// Both pages share the viewport. Measure ports only after the new cards are mounted.
export function renderEditor(app) {
  const { rootEl, state } = app
  if (!rootEl) return
  if (app.connectState) clearConnection(app)
  if (!state.history.open) renderWorkflowTree(app)
  const scrollTop = rootEl.querySelector('[data-sidebar]')?.scrollTop || 0
  const page = state.history.open ? renderHistoryPage(state) : renderWorkflowPage(state)
  rootEl.replaceChildren(...page)
  applyTransform(app)
  const sidebar = rootEl.querySelector('[data-sidebar]')
  if (sidebar) sidebar.scrollTop = scrollTop
  updateToolState(app)
  if (!state.history.open) updateDirtyIndicator(app)

  requestAnimationFrame(() => {
    // A newer render or plugin disposal may have replaced this page.
    if (rootEl.firstChild !== page[0]) return
    if (state.fitPending) {
      fitView(app)
      state.fitPending = false
    }
    if (!state.history.open) revealSelectedNode(app)
    drawEdges(app)
  })
}

export function replaceRunPanel(app) {
  const { state } = app
  if (!app.rootEl) return
  if (state.history.open) return
  app.rootEl.querySelector('[data-action="toggle-runpanel"]')?.setAttribute('aria-expanded', String(state.runPanelOpen))
  const slot = app.rootEl.querySelector('[data-run-slot]')
  if (slot) setChildren(slot, renderRunPanel(state))
  else renderEditor(app)
}
