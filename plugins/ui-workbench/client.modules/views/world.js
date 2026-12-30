import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { icon } from '../ui/icons.js'
import { isLoopNodeType, nodeById, nodeDisplayTitle, selectedNode } from '../model/graph.js'
import { ancestors } from '../model/variables.js'
import { formatDateTime, shortRev } from '../shared/format.js'
import { renderWorkflowActions } from './workflow-actions.js'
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
  const title = t('在「{from}」和「{to}」之间插入一步', { from, to })
  return h('button', {
    class: 'fx-next-step connected', type: 'button', 'data-action': 'insert-step',
    'data-insert-edge': edge.id, 'aria-label': title, 'data-tooltip': '', text: '＋',
  })
}

export function renderZoomBar(state) {
  return h(
    'div',
    { class: 'fx-zoom-bar', role: 'group', 'aria-label': t('画布工具') },
    h('button', {
      type: 'button', class: 'fx-icon-btn', 'data-action': 'fit', 'data-tooltip': '', 'aria-label': t('适应画布'),
    }, icon('fit', 17)),
    !state.history.open && [
      h('span', { class: 'fx-zoom-sep' }),
      renderNodeTools(state),
      h('span', { class: 'fx-zoom-sep' }),
      ...renderWorkflowActions(state),
    ],
  )
}

export function renderNodeTools(state) {
  const node = selectedNode(state)
  return h('div', { class: 'fx-node-tools' },
    renderNodeActions(node),
    node && !node.type.startsWith('trigger.') && renderRunMenu(state, node))
}

function renderNodeActions(node) {
  const ghost = 'fx-btn fx-btn-ghost fx-btn-sm'
  const add = h('button', {
    type: 'button', 'data-action': 'add-node-focus',
    ...(node ? { role: 'menuitem' } : { class: ghost, 'data-tooltip': '', 'aria-label': t('添加节点') }),
  }, icon('plus'), h('span', {}, t('添加节点')))
  if (!node) return add
  const toggle = h('button', {
    type: 'button', class: ghost, 'data-action': 'more-menu', 'data-tooltip': '', 'aria-label': t('更多'),
  }, icon('more'), h('span', {}, t('更多')))
  const menu = h('div', { class: 'fx-more-menu', role: 'menu', 'aria-label': t('节点操作'), hidden: true },
    add, h('button', {
      type: 'button', role: 'menuitem', 'data-action': 'delete-node', 'data-node': node.id,
    }, icon('trash'), t('删除节点')))
  return toolbarMenu(toggle, menu)
}

function upstreamSource(state, node) {
  const upstream = new Set(ancestors(state.draft, node).map(({ node }) => node.id))
  return [state.latest?.run, ...state.runs].find(run => {
    if (!run || !['completed', 'failed', 'cancelled'].includes(run.status)) return false
    if (run.target?.mode !== 'only') return true
    if (run.target.nodeId === node.id) return !!run.target.reuseRunId
    return run.status === 'completed' && upstream.has(run.target.nodeId)
  })
}

function renderRunMenu(state, node) {
  const toggle = h('button', {
    type: 'button', class: 'fx-btn fx-btn-sm fx-btn-ghost', 'data-action': 'run-menu',
    'data-tooltip': '', 'aria-label': t('节点运行'), disabled: !!state.busy || !!state.pendingRun,
  }, icon('graph', 15), h('span', {}, t('节点运行')), icon('up', 13))
  const item = (mode, label, hint, disabled = false) => h('button', {
    type: 'button', role: 'menuitem', 'data-action': 'run-node', 'data-mode': mode, 'data-node': node.id,
    disabled, 'aria-label': label,
  }, icon(mode === 'through' ? 'graph' : 'play', 15),
  h('span', {}, label, h('small', { text: hint })))
  const loop = isLoopNodeType(node.type)
  const only = item('only', t('运行此节点'), loop ? t('循环控制需要执行循环体') : t('跳过上下游，仅执行当前节点'), loop)
  const sourceLabel = h('small')
  const reuse = h('button', {
    type: 'button', role: 'menuitemcheckbox', 'aria-checked': 'false', 'aria-label': t('复用上次运行的上游数据'),
    class: 'fx-reuse-upstream',
  }, icon('check', 15), h('span', {}, t('复用上次运行的上游数据'), sourceLabel))
  reuse.onclick = () => {
    const checked = reuse.getAttribute('aria-checked') !== 'true'
    reuse.setAttribute('aria-checked', String(checked))
    if (checked) only.dataset.reuseRunId = reuse.dataset.source
    else delete only.dataset.reuseRunId
  }
  const menu = h('div', { class: 'fx-run-menu', role: 'menu', 'aria-label': t('节点运行方式'), hidden: true },
    item('through', t('运行到此节点'), loop ? t('从入口执行，完成循环后停止') : t('从入口执行，包含当前节点')),
    only, !loop && reuse)
  return toolbarMenu(toggle, menu, () => {
    // Pin the visible source while the menu is open, even if polling discovers another run.
    const source = loop ? null : upstreamSource(state, node)
    delete only.dataset.reuseRunId
    reuse.setAttribute('aria-checked', 'false')
    reuse.disabled = !source
    reuse.dataset.source = source?.runId || ''
    sourceLabel.textContent = source
      ? `${formatDateTime(source.updatedAt)} · ${shortRev(source.runId)}`
      : t('暂无可复用的运行记录')
  })
}

function toolbarMenu(toggle, menu, onOpen) {
  toggle.setAttribute('aria-haspopup', 'menu')
  toggle.setAttribute('aria-expanded', 'false')
  function setOpen(open, last = false) {
    menu.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    if (!open) return
    onOpen?.()
    const items = [...menu.querySelectorAll('button:enabled')]
    items.at(last ? -1 : 0)?.focus()
  }
  toggle.onclick = () => setOpen(menu.hidden)
  const group = h('div', { class: 'fx-toolbar-group' }, toggle, menu)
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

export function closeToolbarMenu(app, exceptGroup) {
  const toggles = app.rootEl?.querySelectorAll('.fx-toolbar-group > [aria-expanded="true"]')
  let closed = false
  for (const toggle of toggles || []) {
    if (toggle.parentElement === exceptGroup) continue
    toggle.setAttribute('aria-expanded', 'false')
    toggle.nextElementSibling.hidden = true
    closed = true
  }
  return closed
}
