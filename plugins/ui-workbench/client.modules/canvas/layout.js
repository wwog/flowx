import { t } from '../locale.js'
import { canvasEl, worldEl } from './viewport.js'
import { nodeById, nodeCardWidth } from '../model/graph.js'

export const nodeMoves = {
  ArrowLeft: { get name() { return t('左') }, symbol: '←', dx: -16, dy: 0 },
  ArrowUp: { get name() { return t('上') }, symbol: '↑', dx: 0, dy: -16 },
  ArrowDown: { get name() { return t('下') }, symbol: '↓', dx: 0, dy: 16 },
  ArrowRight: { get name() { return t('右') }, symbol: '→', dx: 16, dy: 0 },
}

// Align the new input with its anchor, but leave room below for Bash output.
const inputOffset = type => type === 'bash' ? 114 : 85
const reservedHeight = type => type === 'bash' ? 315 : 200

export function insertionPosition(app, type, fromId, downstream, anchor) {
  const { state } = app
  const source = nodeById(state, fromId)
  const width = nodeCardWidth(type)
  const left = source.position.x + nodeCardWidth(source.type)
  // Editing the graph closes the previous run's terminal. Align with the collapsed card.
  const y = source.type === 'bash' ? source.position.y + inputOffset(source.type) : anchor.y
  if (!downstream || downstream.position.x <= source.position.x) {
    return defaultPosition(app, type, { x: left + 96, y })
  }
  const right = downstream.position.x

  // Open one column only after the user chooses a step. Keep existing rows aligned.
  const gap = 80
  const shift = Math.max(0, left + width + gap * 2 - right)
  if (shift) {
    for (const node of state.draft.nodes) {
      if (node.position.x >= right) node.position.x += shift
    }
  }
  return defaultPosition(app, type, {
    x: (left + right + shift - width) / 2,
    y: (y + downstream.position.y + inputOffset(downstream.type)) / 2,
  })
}

export function defaultPosition(app, type, preferred) {
  const { state } = app
  const canvas = canvasEl(app)
  const nodes = state.draft?.nodes || []
  const width = nodeCardWidth(type)
  const height = reservedHeight(type)
  let cx = 470
  let cy = 330
  if (canvas && canvas.clientWidth > 0) {
    cx = (canvas.clientWidth / 2 - state.panX) / state.zoom - width / 2
    cy = (canvas.clientHeight / 2 - state.panY) / state.zoom - (type === 'bash' ? inputOffset(type) : 50)
  }
  const cards = [...(worldEl(app)?.querySelectorAll('.fx-node') || [])].map((card) => {
    const node = nodeById(state, card.dataset.nodeId)
    const { x, y } = node.position
    const h = node.type === 'bash' ? Math.max(card.offsetHeight, reservedHeight(node.type)) : card.offsetHeight
    return { left: x, right: x + card.offsetWidth, top: y, bottom: y + h }
  })
  // Find the closest open position without covering existing handles.
  const free = (x, y) => cards.every((card) =>
    x + width + 36 < card.left || x > card.right + 36 ||
    y + height + 30 < card.top || y > card.bottom + 30)
  if (preferred) {
    const x = Math.round(preferred.x)
    const top = Math.round(preferred.y - inputOffset(type))
    let y = top
    for (let i = 1; !free(x, y); i++) {
      y = top + Math.ceil(i / 2) * (height + 40) * (i % 2 ? 1 : -1)
    }
    if (canvas && (x * state.zoom + state.panX < 16 || (x + width + 46) * state.zoom + state.panX > canvas.clientWidth ||
      y * state.zoom + state.panY < 16 || (y + height) * state.zoom + state.panY > canvas.clientHeight - 60)) {
      state.fitPending = true
    }
    return { x, y }
  }
  const candidates = []
  for (let row = -3; row <= 3; row++) {
    for (let col = -3; col <= 3; col++) {
      const x = Math.round(cx + col * 160)
      const y = Math.round(cy + row * 115)
      if (canvas && (x * state.zoom + state.panX < 16 || (x + width) * state.zoom + state.panX > canvas.clientWidth - 16 ||
        y * state.zoom + state.panY < 16 || (y + height) * state.zoom + state.panY > canvas.clientHeight - 60)) continue
      if (free(x, y)) candidates.push({ x, y })
    }
  }
  const distance = (p) => Math.hypot(p.x - cx, p.y - cy)
  if (candidates.length) return candidates.sort((a, b) => distance(a) - distance(b))[0]
  if (nodes.length) {
    state.fitPending = true
    return { x: Math.max(...nodes.map((n) => n.position.x + nodeCardWidth(n.type))) + 56, y: Math.round(cy) }
  }
  return { x: Math.round(cx), y: Math.round(cy) }
}
