import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { icon } from '../ui/icons.js'

export function interruptionButton(state, item) {
  const button = h('button', {
    class: 'fx-interrupted', 'data-action': 'browse-interrupted', 'data-id': item.id,
    'aria-haspopup': 'dialog', 'data-tooltip': '', disabled: state.busy !== null,
  }, icon('warning', 13), h('span'))
  updateInterruption(button, item, state.overview.get(item.id))
  return button
}

export function updateInterruption(button, item, info) {
  if (!button) return
  const count = info?.interrupted || 0
  const label = t('查看「{title}」的 {count} 条中断记录', { title: item.title, count })
  if (button.getAttribute('aria-label') === label) return
  button.hidden = !count
  button.setAttribute('aria-label', label)
  if (count) button.lastElementChild.replaceChildren(h('span', { text: t('已中断 ') }), count > 99 ? '99+' : String(count))
  else button.lastElementChild.replaceChildren()
}
