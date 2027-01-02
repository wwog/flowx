import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { icon } from '../ui/icons.js'

export function interruptionButton(state, item) {
  const button = h('button', {
    class: 'fx-interrupted', 'data-action': 'browse-interrupted',
    'aria-haspopup': 'dialog', 'data-tooltip': '',
  }, icon('warning', 13), h('span'))
  if (item) updateInterruption(button, item, state)
  return button
}

export function updateInterruption(button, item, state) {
  if (!button) return
  if (button.dataset.id !== item.id) button.dataset.id = item.id
  const disabled = state.busy !== null
  if (button.disabled !== disabled) button.disabled = disabled
  const info = state.overview.get(item.id)
  const count = info?.interrupted || 0
  const label = t('查看「{title}」的 {count} 条中断记录', { title: item.title, count })
  if (button.getAttribute('aria-label') === label) return
  button.hidden = !count
  button.setAttribute('aria-label', label)
  if (count) button.lastElementChild.replaceChildren(h('span', { text: t('已中断 ') }), count > 99 ? '99+' : String(count))
  else button.lastElementChild.replaceChildren()
}
