import { worldEl } from './viewport.js'
import { activeGraph, activeSelectedNodeId, effectiveEdgePort } from '../model/graph.js'
import { historyActiveEdgeIds } from '../model/history.js'
import { escapeAttr } from '../ui/dom.js'

export function edgeColor(port) {
  if (port === 'true' || port === 'body') return 'var(--fx-edge-positive)'
  if (port === 'false' || port === 'done') return 'var(--fx-edge-alternate)'
  return 'var(--fx-edge)'
}

export function connectionPath({ x: sx, y: sy }, { x: tx, y: ty }) {
  const dx = tx - sx
  const offset = dx > 0 ? dx / 2 : Math.max(46, Math.sqrt(-dx) * 7)
  return `M ${sx} ${sy} C ${sx + offset} ${sy}, ${tx - offset} ${ty}, ${tx} ${ty}`
}

export function drawEdges(app) {
  const { state } = app
  const svg = app.rootEl && app.rootEl.querySelector('[data-edges]')
  const world = worldEl(app)
  if (!svg || !world) return
  const graph = activeGraph(state)
  const historyMode = state.history.open
  const activeHistoryEdges = historyMode ? historyActiveEdgeIds(state) : new Set()
  const flowEdgeIds =
    historyMode && state.history.flow ? new Set(state.history.flow.edgeIds) : new Set()
  const insertButtons = new Map([...world.querySelectorAll('[data-insert-edge]')].map(
    (button) => [button.dataset.insertEdge, button],
  ))
  const edgePathById = new Map()
  const nodeEls = new Map([...world.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  const parts = []
  for (const edge of graph?.edges || []) {
    const source = nodeEls.get(edge.from)
    const target = nodeEls.get(edge.to)
    if (!source || !target) continue
    const port = effectiveEdgePort(state, edge)
    const sourcePort = edgePortAnchor(source, port ? `out:${port}` : 'out') || {
      x: source.offsetLeft + source.offsetWidth,
      y: source.offsetTop + source.offsetHeight / 2,
    }
    const targetPort = edgePortAnchor(target, 'in') || {
      x: target.offsetLeft,
      y: target.offsetTop + target.offsetHeight / 2,
    }
    const button = insertButtons.get(edge.id)
    if (button) {
      // connectionPath uses point-symmetric cubic handles, so this also bisects its arc length.
      button.style.left = `${(sourcePort.x + targetPort.x) / 2}px`
      button.style.top = `${(sourcePort.y + targetPort.y) / 2}px`
    }
    const d = connectionPath(sourcePort, targetPort)
    edgePathById.set(edge.id, d)
    const historyClass = historyMode
      ? activeHistoryEdges.has(edge.id)
        ? ' fx-edge-history-active'
        : ' fx-edge-history-dim'
      : ''
    const flowClass =
      historyMode && flowEdgeIds.has(edge.id) ? ' fx-edge-flow-edge' : ''
    parts.push(
      `<path class="fx-edge-line${historyClass}${flowClass}" data-edge-line="${escapeAttr(edge.id)}" d="${d}" stroke="${edgeColor(port)}"></path>`,
    )
    if (!historyMode) {
      parts.push(`<path class="fx-edge-hit" data-edge-id="${escapeAttr(edge.id)}" d="${d}"></path>`)
    }
  }
  if (historyMode && state.history.flow?.edgeIds?.length) {
    const flowParts = state.history.flow.edgeIds
      .map((edgeId) => edgePathById.get(edgeId))
      .filter(Boolean)
    if (flowParts.length > 0) {
      const flowPath = flowParts.join(' ')
      const duration = Math.max(1, flowParts.length * 0.65).toFixed(2)
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      parts.push(`<path class="fx-edge-flow" data-flow-path="" d="${flowPath}"></path>`)
      if (!reduceMotion) {
        parts.push(
          `<circle class="fx-flow-dot" r="4.2"><animateMotion dur="${duration}s" repeatCount="indefinite" path="${escapeAttr(flowPath)}"></animateMotion></circle>`,
        )
      }
    }
  }
  svg.innerHTML = parts.join('')
  if (!historyMode) highlightEdgePorts(app, state.selectedEdgeId)
}

export function edgePortAnchor(nodeEl, portName) {
  const port = [...nodeEl.querySelectorAll('.fx-port')].find((element) => element.dataset.port === portName)
  if (!port) return null
  return {
    x: nodeEl.offsetLeft + nodeEl.clientLeft + port.offsetLeft + port.offsetWidth / 2,
    y: nodeEl.offsetTop + nodeEl.clientTop + port.offsetTop + port.offsetHeight / 2,
  }
}

export function highlightEdgePorts(app, id) {
  const { state } = app
  app.rootEl.querySelectorAll('.fx-port.highlight').forEach((port) => port.classList.remove('highlight'))
  if (!id || state.history.open) return
  const edge = state.draft?.edges.find((item) => item.id === id)
  if (!edge) return
  const fromPort = effectiveEdgePort(state, edge)
  const out = fromPort ? `out:${fromPort}` : 'out'
  for (const node of app.rootEl.querySelectorAll('.fx-node')) {
    const port = node.dataset.nodeId === edge.from ? out : node.dataset.nodeId === edge.to ? 'in' : null
    if (port) node.querySelector(`[data-port="${port}"]`)?.classList.add('highlight')
  }
}

export function updateSelectionClasses(app) {
  const { state } = app
  if (!app.rootEl) return
  highlightEdgePorts(app, state.selectedEdgeId)
  const selectedId = activeSelectedNodeId(state)
  for (const el of app.rootEl.querySelectorAll('.fx-node')) {
    el.classList.toggle('selected', el.dataset.nodeId === selectedId)
  }
}

export function clearConnection(app) {
  const { state } = app
  app.rootEl.classList.remove('is-connecting')
  for (const port of app.connectState.inputs) port.classList.remove('available', 'snap-target')
  app.rootEl.querySelector('.fx-port.connecting')?.classList.remove('connecting')
  app.rootEl.querySelector('#fx-edge-temp')?.setAttribute('d', '')
  app.connectState = null
  highlightEdgePorts(app, state.selectedEdgeId)
}
