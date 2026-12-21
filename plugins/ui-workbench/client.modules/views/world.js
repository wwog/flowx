import { icon } from '../ui/icons.js'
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
  const tool = (action, name, title, attrs) => h('button', {
    class: 'fx-icon-btn', 'data-action': action, title, 'aria-label': title, ...attrs,
  }, icon(name, 17))
  return h(
    'div',
    { class: 'fx-zoom-bar', role: 'group', 'aria-label': '画布工具' },
    tool('zoom-out', 'minus', '缩小'),
    h('span', { class: 'fx-zoom-value', 'data-zoom-value': '', text: `${Math.round(state.zoom * 100)}%` }),
    tool('zoom-in', 'plus', '放大'),
    h('span', { class: 'fx-zoom-sep' }),
    tool('fit', 'fit', '适应画布'),
    tool('toggle-hand', 'hand', '手型工具', { 'data-hand': '', 'aria-pressed': String(state.tool === 'hand') }),
    !state.history.open && [
      h('span', { class: 'fx-zoom-sep' }),
      h('button', { class: 'fx-btn fx-btn-sm', 'data-action': 'save', hidden: !state.dirty }, icon('save'), '保存'),
      h('button', { class: 'fx-btn fx-btn-primary fx-btn-sm', 'data-action': 'add-node-focus' }, icon('plus'), '添加节点'),
    ],
  )
}
