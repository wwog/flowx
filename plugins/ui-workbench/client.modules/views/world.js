import { icon } from '../ui/icons.js'
import { isLoopNodeType, nodeById, nodeDisplayTitle, selectedNode } from '../model/graph.js'
import { ancestors } from '../model/variables.js'
import { h } from '../ui/dom.js'
import { formatDateTime, shortRev } from '../shared/format.js'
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
  const node = selectedNode(state)
  const tool = (action, name, title) => h('button', {
    class: 'fx-icon-btn', 'data-action': action, title, 'aria-label': title,
  }, icon(name, 17))
  return h(
    'div',
    { class: 'fx-zoom-bar', role: 'group', 'aria-label': '画布工具' },
    tool('zoom-out', 'minus', '缩小'),
    h('span', { class: 'fx-zoom-value', 'data-zoom-value': '', text: `${Math.round(state.zoom * 100)}%` }),
    tool('zoom-in', 'plus', '放大'),
    h('span', { class: 'fx-zoom-sep' }),
    tool('fit', 'fit', '适应画布'),
    !state.history.open && [
      h('span', { class: 'fx-zoom-sep' }),
      node && !node.type.startsWith('trigger.') && renderRunMenu(state, node),
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'add-node-focus' }, icon('plus'), '添加节点'),
      node && h('button', {
        class: 'fx-btn fx-btn-danger fx-btn-sm', 'data-action': 'delete-node', 'data-node': state.selectedNodeId,
      }, icon('trash'), '删除节点'),
    ],
  )
}

function upstreamSource(state, node) {
  const upstream = new Set(ancestors(state.draft, node).map(({ node }) => node.id))
  return [state.latestRun, ...state.runs].find(run => {
    if (!run || !['completed', 'failed', 'cancelled'].includes(run.status)) return false
    if (run.target?.mode !== 'only') return true
    if (run.target.nodeId === node.id) return !!run.target.reuseRunId
    return run.status === 'completed' && upstream.has(run.target.nodeId)
  })
}

function renderRunMenu(state, node) {
  const toggle = h('button', {
    type: 'button', class: 'fx-btn fx-btn-sm fx-run-toggle', 'data-action': 'run-menu',
    'aria-haspopup': 'menu', 'aria-expanded': 'false', disabled: !!state.busy || !!state.pendingRun,
  }, icon('play', 12), '运行', icon('up', 13))
  const item = (mode, label, hint, disabled = false) => h('button', {
    type: 'button', role: 'menuitem', 'data-action': 'run-node', 'data-mode': mode, 'data-node': node.id,
    disabled, 'aria-label': label,
  }, icon(mode === 'through' ? 'graph' : 'play', 15),
  h('span', {}, label, h('small', { text: hint })))
  const loop = isLoopNodeType(node.type)
  const only = item('only', '运行此节点', loop ? '循环控制需要执行循环体' : '跳过上下游，仅执行当前节点', loop)
  const sourceLabel = h('small')
  const reuse = h('button', {
    type: 'button', role: 'menuitemcheckbox', 'aria-checked': 'false', 'aria-label': '复用上次运行的上游数据',
    class: 'fx-reuse-upstream',
  }, icon('check', 15), h('span', {}, '复用上次运行的上游数据', sourceLabel))
  reuse.onclick = () => {
    const checked = reuse.getAttribute('aria-checked') !== 'true'
    reuse.setAttribute('aria-checked', String(checked))
    if (checked) only.dataset.reuseRunId = reuse.dataset.source
    else delete only.dataset.reuseRunId
  }
  const menu = h('div', { class: 'fx-run-menu', role: 'menu', 'aria-label': '节点运行方式', hidden: true },
    item('through', '运行到此节点', loop ? '从入口执行，完成循环后停止' : '从入口执行，包含当前节点'),
    only, !loop && reuse)
  function setOpen(open, last = false) {
    menu.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    if (!open) return
    // Pin the visible source while the menu is open, even if polling discovers another run.
    const source = loop ? null : upstreamSource(state, node)
    delete only.dataset.reuseRunId
    reuse.setAttribute('aria-checked', 'false')
    reuse.disabled = !source
    reuse.dataset.source = source?.runId || ''
    sourceLabel.textContent = source
      ? `${formatDateTime(source.updatedAt)} · ${shortRev(source.runId)}`
      : '暂无可复用的运行记录'
    const items = [...menu.querySelectorAll('button:enabled')]
    items.at(last ? -1 : 0)?.focus()
  }
  toggle.onclick = () => setOpen(menu.hidden)
  const group = h('div', { class: 'fx-run-group' }, toggle, menu)
  group.onkeydown = event => {
    if (!menu.hidden && event.key === 'Escape') {
      event.stopPropagation()
      setOpen(false)
      toggle.focus()
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault()
      const up = event.key === 'ArrowUp'
      if (menu.hidden) return setOpen(true, up)
      const items = [...menu.querySelectorAll('button:enabled')]
      items[(items.indexOf(document.activeElement) + (up ? -1 : 1) + items.length) % items.length].focus()
    }
  }
  return group
}

export function closeRunMenu(app) {
  const toggle = app.rootEl?.querySelector('.fx-run-toggle[aria-expanded="true"]')
  if (!toggle) return false
  toggle.setAttribute('aria-expanded', 'false')
  toggle.nextElementSibling.hidden = true
  return true
}
