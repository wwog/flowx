import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { nodeById } from '../model/graph.js'
import { icon } from '../ui/icons.js'

export function closeNodeMenu(app) {
  const menu = app.rootEl?.querySelector('.fx-node-menu')
  if (!menu) return false
  menu.remove()
  return true
}

export function openNodeMenu(app, event) {
  const { state } = app
  const card = event.target.closest?.('.fx-node')
  if (!card || state.history.open || app.dragState || app.connectState) return
  const node = nodeById(state, card.dataset.nodeId)
  if (!node) return
  event.preventDefault()
  window.clearTimeout(app.pendingInsert)
  closeNodeMenu(app)
  const button = h('button', {
    type: 'button', role: 'menuitem', 'data-action': 'delete-node', 'data-node': node.id,
  }, icon('trash'), t('删除节点'))
  const menu = h('div', { class: 'fx-node-menu', role: 'menu', 'aria-label': t('节点操作') }, button)
  app.rootEl.append(menu)
  menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8))}px`
  menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8))}px`
  button.focus({ preventScroll: true })
}
