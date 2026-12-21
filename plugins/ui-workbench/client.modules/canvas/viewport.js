import { activeGraph } from '../model/graph.js'

export function canvasEl(app) {
  return app.rootEl ? app.rootEl.querySelector('[data-canvas]') : null
}

export function worldEl(app) {
  return app.rootEl ? app.rootEl.querySelector('[data-world]') : null
}

export function applyTransform(app) {
  const { state } = app
  const world = worldEl(app)
  if (world) {
    world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`
    world.style.setProperty('--port-scale', String(clamp(1 / state.zoom, 1, 2)))
  }
  const label = app.rootEl && app.rootEl.querySelector('[data-zoom-value]')
  if (label) label.textContent = `${Math.round(state.zoom * 100)}%`
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function setZoom(app, nextZoom, anchorX, anchorY) {
  const { state } = app
  const canvas = canvasEl(app)
  if (!canvas) return
  const zoom = clamp(nextZoom, 0.28, 2.2)
  const px = anchorX === undefined ? canvas.clientWidth / 2 : anchorX
  const py = anchorY === undefined ? canvas.clientHeight / 2 : anchorY
  const worldX = (px - state.panX) / state.zoom
  const worldY = (py - state.panY) / state.zoom
  if (!state.history.open) state.fitOnPanelClose = false
  state.zoom = zoom
  state.panX = px - worldX * zoom
  state.panY = py - worldY * zoom
  applyTransform(app)
}

export function zoomBy(app, factor) {
  const { state } = app
  setZoom(app, state.zoom * factor)
}

export function revealSelectedNode(app) {
  const { state } = app
  const canvas = canvasEl(app)
  const card = canvas?.querySelector('.fx-node.selected')
  if (!card || !canvas.clientWidth) return
  const right = (card.offsetLeft + card.offsetWidth) * state.zoom + state.panX + 42
  if (right > canvas.clientWidth) {
    state.panX -= right - canvas.clientWidth
    applyTransform(app)
  }
}

export function fitView(app) {
  const { state } = app
  const canvas = canvasEl(app)
  const graph = activeGraph(state)
  if (!canvas || !graph || graph.nodes.length === 0) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 10 || height < 10) return
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const nodeEls = new Map([...app.rootEl.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  for (const node of graph.nodes) {
    const el = nodeEls.get(node.id)
    const x = node.position?.x ?? 120
    const y = node.position?.y ?? 220
    const w = el ? el.offsetWidth : node.type.startsWith('trigger.') ? 226 : 264
    const h = el ? el.offsetHeight : 110
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x + w)
    maxY = Math.max(maxY, y + h)
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return
  const bw = Math.max(80, maxX - minX)
  const bh = Math.max(60, maxY - minY)
  const paddingX = Math.max(36, Math.min(90, width * 0.055))
  const paddingY = Math.max(80, Math.min(150, height * 0.14))
  const zoom = clamp(Math.min((width - paddingX * 2) / bw, (height - paddingY * 2) / bh), 0.35, 1.1)
  state.zoom = zoom
  state.panX = (width - bw * zoom) / 2 - minX * zoom
  state.panY = (height - bh * zoom) / 2 - minY * zoom - 12
  applyTransform(app)
}
