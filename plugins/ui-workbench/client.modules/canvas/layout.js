import { canvasEl, worldEl } from './viewport.js'
import { nodeById } from '../model/graph.js'

export function insertionPosition(app, fromId, downstream, anchor) {
  const { state } = app
  const source = nodeById(state, fromId)
  const left = source.position.x + (source.type.startsWith('trigger.') ? 226 : 264)
  const right = downstream.position.x
  if (right < left) return defaultPosition(app, { x: left + 96, y: anchor.y - 85 })

  // Open one column only after the user chooses a step. Keep existing rows aligned.
  const gap = 80
  const shift = Math.max(0, left + 264 + gap * 2 - right)
  if (shift) {
    for (const node of state.draft.nodes) {
      if (node.position.x >= right) node.position.x += shift
    }
  }
  return defaultPosition(app, {
    x: (left + right + shift - 264) / 2,
    y: (anchor.y - 85 + downstream.position.y) / 2,
  })
}

export function defaultPosition(app, preferred) {
  const { state } = app
  const canvas = canvasEl(app)
  const nodes = state.draft?.nodes || []
  let cx = 470
  let cy = 330
  if (canvas && canvas.clientWidth > 0) {
    cx = (canvas.clientWidth / 2 - state.panX) / state.zoom - 132
    cy = (canvas.clientHeight / 2 - state.panY) / state.zoom - 50
  }
  const cards = [...(worldEl(app)?.querySelectorAll('.fx-node') || [])].map((card) => {
    const { x, y } = nodeById(state, card.dataset.nodeId).position
    return { left: x, right: x + card.offsetWidth, top: y, bottom: y + card.offsetHeight }
  })
  // Find the closest open position without covering existing handles.
  const free = (x, y) => cards.every((card) =>
    x + 300 < card.left || x > card.right + 36 ||
    y + 230 < card.top || y > card.bottom + 30)
  if (preferred) {
    const x = Math.round(preferred.x)
    let y = Math.round(preferred.y)
    for (let i = 1; !free(x, y); i++) {
      y = Math.round(preferred.y) + Math.ceil(i / 2) * 240 * (i % 2 ? 1 : -1)
    }
    if (canvas && (x * state.zoom + state.panX < 16 || (x + 310) * state.zoom + state.panX > canvas.clientWidth ||
      y * state.zoom + state.panY < 16 || (y + 200) * state.zoom + state.panY > canvas.clientHeight - 60)) {
      state.fitPending = true
    }
    return { x, y }
  }
  const candidates = []
  for (let row = -3; row <= 3; row++) {
    for (let col = -3; col <= 3; col++) {
      const x = Math.round(cx + col * 160)
      const y = Math.round(cy + row * 115)
      if (canvas && (x * state.zoom + state.panX < 16 || (x + 264) * state.zoom + state.panX > canvas.clientWidth - 16 ||
        y * state.zoom + state.panY < 16 || (y + 180) * state.zoom + state.panY > canvas.clientHeight - 60)) continue
      if (free(x, y)) candidates.push({ x, y })
    }
  }
  const distance = (p) => Math.hypot(p.x - cx, p.y - cy)
  if (candidates.length) return candidates.sort((a, b) => distance(a) - distance(b))[0]
  if (nodes.length) {
    state.fitPending = true
    return { x: Math.max(...nodes.map((n) => n.position.x)) + 320, y: Math.round(cy) }
  }
  return { x: Math.round(cx), y: Math.round(cy) }
}
