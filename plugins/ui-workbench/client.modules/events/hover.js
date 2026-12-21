import { highlightEdgePorts } from '../canvas/edges.js'
import { edgeFrom } from '../model/graph.js'

function hoveredEdgeId(state, target) {
  const hit = target?.closest?.('[data-edge-id], [data-insert-edge], .fx-port.out.connected')
  if (!hit) return null
  if (hit.dataset.port) {
    const port = hit.dataset.port.split(':')[1]
    return edgeFrom(state, hit.closest('.fx-node').dataset.nodeId, port)?.id
  }
  return hit.dataset.edgeId ?? hit.dataset.insertEdge
}

export function onEdgeHover(app, event) {
  const { state } = app
  if (app.connectState || state.history.open) return
  const id = hoveredEdgeId(state, event.target)
  if (id == null) return
  const next = event.type === 'pointerover' ? id : hoveredEdgeId(state, event.relatedTarget)
  for (const button of app.rootEl.querySelectorAll('[data-insert-edge]')) {
    button.classList.toggle('visible', button.dataset.insertEdge === next)
  }
  highlightEdgePorts(app, next ?? state.selectedEdgeId)
}
