import { h, setChildren } from '@flowx/client-modules/ui'
import { renderWorkflowTree } from './workflow-tree.js'
import { clearConnection, drawEdges } from '../canvas/edges.js'
import { applyTransform, fitView, followLiveStep, revealSelectedNode } from '../canvas/viewport.js'
import { isLiveRun } from '../model/history.js'
import { renderWorld } from './world.js'
import { renderCanvasArea } from './canvas.js'
import { renderHistoryPage } from './history/page.js'
import { renderEditorPanel, renderSidebarOnly } from './inspector.js'
import { renderRunPanel } from './run-panel.js'
import { renderTopbar } from './topbar.js'
import { syncTerminals } from './terminal.js'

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
  // Live updates and playback replace the canvas. Leave the modal mounted so
  // its focus, filters and in-flight page request survive those updates.
  const picker = rootEl.querySelector('.fx-run-picker')
  if (picker && (picker.dataset.editorId ?? null) === state.selectedWorkflowId) {
    for (const child of [...rootEl.children]) if (child !== picker) child.remove()
    rootEl.prepend(...page)
  } else {
    rootEl.replaceChildren(...page)
  }
  applyTransform(app)
  syncTerminals(app)
  for (const log of rootEl.querySelectorAll('.fx-history-node .fx-terminal-log')) log.scrollTop = log.scrollHeight
  const sidebar = rootEl.querySelector('[data-sidebar]')
  if (sidebar) sidebar.scrollTop = scrollTop

  requestAnimationFrame(() => {
    // A newer render or plugin disposal may have replaced this page.
    if (rootEl.firstChild !== page[0]) return
    if (state.fitPending) {
      fitView(app, state.history.open && isLiveRun(state.history.run) ? 1 : undefined)
      state.fitPending = false
    }
    if (state.history.open) followLiveStep(app)
    else revealSelectedNode(app)
    drawEdges(app)
  })
}

// Keep the top bar, viewport and run picker in place when a newer graph arrives.
export function refreshWorkflowGraph(app) {
  const { rootEl, state } = app
  if (state.history.open) return
  rootEl.querySelector('[data-world]')?.replaceWith(renderWorld(state, state.draft))
  applyTransform(app)
  if (!state.paletteOpen) {
    const scroll = rootEl.querySelector('.fx-side-scroll')?.scrollTop || 0
    renderSidebarOnly(app)
    const panel = rootEl.querySelector('.fx-side-scroll')
    if (panel) panel.scrollTop = scroll
  }
  syncTerminals(app)
  drawEdges(app)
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
