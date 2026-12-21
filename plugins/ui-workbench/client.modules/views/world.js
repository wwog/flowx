import { nodeById, nodeDisplayTitle } from '../model/graph.js'
import { h } from '../ui/dom.js'
import { renderNodeCard } from './node-card.js'

export function renderWorld(state, graph) {
  const history = state.history.open
  const world = h('div', { class: 'fx-world', 'data-world': '' })
  world.appendChild(h('svg', { class: 'fx-edges', 'data-edges': '', width: 4000, height: 2400 }))
  if (!history) {
    world.appendChild(h('svg', { class: 'fx-edges fx-preview-layer', width: 4000, height: 2400 },
      h('path', { id: 'fx-edge-temp', class: 'fx-edge-temp', d: '' })))
  }
  for (const node of graph.nodes) world.appendChild(renderNodeCard(state, node, { history }))
  if (!history) {
    for (const edge of graph.edges) world.appendChild(renderInsertButton(state, edge))
  }
  return world
}

function renderInsertButton(state, edge) {
  const from = nodeDisplayTitle(state, nodeById(state, edge.from))
  const to = nodeDisplayTitle(state, nodeById(state, edge.to))
  const title = `在「${from}」和「${to}」之间插入一步`
  return h('button', {
    class: 'fx-next-step connected', type: 'button', 'data-action': 'insert-step',
    'data-insert-edge': edge.id, 'aria-label': title, title, text: '＋',
  })
}

export function renderZoomBar(state) {
  return h(
    'div',
    { class: 'fx-zoom-bar' },
    h('button', { class: 'fx-icon-btn', 'data-action': 'zoom-out', title: '缩小', text: '−' }),
    h('span', { class: 'fx-zoom-value', 'data-zoom-value': '', text: `${Math.round(state.zoom * 100)}%` }),
    h('button', { class: 'fx-icon-btn', 'data-action': 'zoom-in', title: '放大', text: '+' }),
    h('span', { class: 'fx-zoom-sep' }),
    h('button', { class: 'fx-icon-btn', 'data-action': 'fit', title: '适应画布', text: '⛶' }),
    h('button', {
      class: `fx-icon-btn${state.tool === 'hand' ? ' active' : ''}`,
      'data-action': 'toggle-hand',
      'data-hand': '',
      title: '手型工具 / 选择工具',
      text: '✋',
    }),
  )
}
