import { createEdge, openNextStep } from '../actions/graph.js'
import {
  clearConnection,
  connectionPath,
  edgeColor,
  edgePortAnchor,
  highlightEdgePorts,
} from '../canvas/edges.js'
import { canvasEl, worldEl } from '../canvas/viewport.js'
import { nodeById, validateNewEdge } from '../model/graph.js'
import { renderToastOnly } from '../ui/toast.js'

function canvasPoint(app, event) {
  const { state } = app
  const canvas = canvasEl(app)
  const rect = canvas.getBoundingClientRect()
  return {
    px: event.clientX - rect.left,
    py: event.clientY - rect.top,
    wx: (event.clientX - rect.left - state.panX) / state.zoom,
    wy: (event.clientY - rect.top - state.panY) / state.zoom,
  }
}

// Compare in screen pixels so the snap distance stays usable at every zoom.
const INPUT_SNAP_RADIUS = 18

function inputAtPoint(app, clientX, clientY) {
  const hit = document.elementFromPoint?.(clientX, clientY)
  if (hit && (!canvasEl(app)?.contains(hit) || hit.closest('.fx-port.out, .fx-runpanel, .fx-next-step'))) return null
  let nearest = null
  let distance = INPUT_SNAP_RADIUS
  for (const port of app.connectState.inputs) {
    const rect = port.getBoundingClientRect()
    if (!rect.width || !rect.height) continue
    const dx = clientX - (rect.left + rect.width / 2)
    const dy = clientY - (rect.top + rect.height / 2)
    const gap = Math.hypot(dx, dy)
    if (gap > distance) continue
    distance = gap
    nearest = port
  }
  return nearest
}

export function updateTempEdge(app, clientX, clientY) {
  const { source, fromPort, target } = app.connectState
  const temp = app.rootEl.querySelector('#fx-edge-temp')
  if (!temp) return
  const next = inputAtPoint(app, clientX, clientY)
  const node = next?.closest('.fx-node')
  if (target !== next) {
    target?.classList.remove('snap-target')
    next?.classList.add('snap-target')
    app.connectState.target = next
  }

  const start = edgePortAnchor(source, fromPort ? `out:${fromPort}` : 'out')
  const point = canvasPoint(app, { clientX, clientY })
  const end = next ? edgePortAnchor(node, 'in') : { x: point.wx, y: point.wy }
  temp.setAttribute('d', connectionPath(start, end))
}

export function beginConnect(app, fromId, portEl, event) {
  const { state } = app
  if (!state.draft) return
  if (!nodeById(state, fromId)) return
  const rawPort = portEl.dataset.port || 'out'
  const fromPort = rawPort.startsWith('out:') ? rawPort.slice('out:'.length) : undefined
  const inputs = [...app.rootEl.querySelectorAll('.fx-node .fx-port.in')].filter((port) =>
    !validateNewEdge(state, fromId, nodeById(state, port.closest('.fx-node').dataset.nodeId), fromPort))
  highlightEdgePorts(app, null)
  app.rootEl.querySelector('.fx-next-step.visible')?.classList.remove('visible')
  for (const port of inputs) port.classList.add('available')
  if (state.toast) {
    state.toast = null
    renderToastOnly(app)
  }
  app.connectState = {
    fromId, fromPort, source: portEl.closest('.fx-node'), inputs, target: null,
    startX: event.clientX, startY: event.clientY,
  }
  app.rootEl.classList.add('is-connecting')
  portEl.classList.add('connecting')
  const temp = app.rootEl.querySelector('#fx-edge-temp')
  temp.setAttribute('stroke', edgeColor(fromPort))
  temp.setAttribute('d', '')
}

export function endConnect(app, event) {
  const { fromId, fromPort, startX, startY } = app.connectState
  const { clientX, clientY } = event
  const cancelled = event.type === 'pointercancel'
  const port = cancelled ? null : inputAtPoint(app, clientX, clientY)
  clearConnection(app)
  if (cancelled) return
  if (port) return createEdge(app, fromId, port.closest('.fx-node').dataset.nodeId, fromPort)
  if (Math.hypot(clientX - startX, clientY - startY) < 5) return

  // Re-test after restoring the + buttons. Only the bare canvas opens the picker.
  const hit = document.elementFromPoint?.(clientX, clientY)
  if (!hit || (hit !== canvasEl(app) && hit !== worldEl(app))) return
  const { wx, wy } = canvasPoint(app, event)
  openNextStep(app, fromId, fromPort, { x: wx, y: wy - 85 })
}
