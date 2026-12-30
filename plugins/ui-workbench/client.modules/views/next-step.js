import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import {
  edgeFrom,
  isLoopNodeType,
  nodeById,
  nodeDisplayTitle,
  otherTriggerEntry,
} from '../model/graph.js'
import { renderNodeIcon } from '../ui/icons.js'
import { showToast } from '../ui/toast.js'
import { originBadge } from './origin.js'
import { paletteEntries } from './palette.js'

export function showStepPicker(app, fromId, fromPort, onChoose) {
  const { state } = app
  const from = nodeById(state, fromId)
  if (!from || state.history.open || app.rootEl.querySelector('.fx-step-picker')) return
  const previous = edgeFrom(state, fromId, fromPort)
  const sharedEntry = from.type.startsWith('trigger.') && otherTriggerEntry(state, fromId)
  if (!previous && sharedEntry) {
    showToast(app, t('其他触发器已指定首步骤，请拖线到同一入口。'), 'error')
    return
  }
  const heading = previous ? t('插入一步') : t('选择下一步')
  const branch = { true: t('是'), false: t('否'), body: t('循环体'), done: t('完成') }[fromPort] || t('出口')
  const dialog = h('dialog', { class: 'fx-step-picker', 'aria-label': heading })
  const dismiss = () => {
    dialog.close?.()
    dialog.remove()
  }
  const list = h('div', { class: 'fx-step-options' })
  const search = h('input', {
    type: 'search', class: 'fx-search', placeholder: t('搜索节点或插件'), 'aria-label': t('搜索下一步'),
  })
  const choices = paletteEntries(state).filter((entry) => entry.kind === 'node')
  const renderChoices = () => {
    const query = search.value.trim().toLowerCase()
    const matches = choices.filter((entry) =>
      [entry.type, entry.title, entry.plugin, entry.description].some((text) => text.toLowerCase().includes(query)))
    const rows = matches.map((entry) => h('button', {
      class: 'fx-step-option', type: 'button', 'data-next-type': entry.type,
      onclick: () => {
        dismiss()
        onChoose(entry.type)
      },
    },
    renderNodeIcon(entry.type, 'fx-palette-icon'),
    h('div', { class: 'fx-palette-body' },
      h('div', { class: 'fx-palette-title', text: entry.title }),
      originBadge(state, entry.type, 'fx-palette-origin'),
      previous && entry.type === 'flow.if' && h('div', { class: 'fx-palette-desc', text: t('是、否两路都接回原下游') }),
      previous && isLoopNodeType(entry.type) && h('div', { class: 'fx-palette-desc', text: t('完成后接回原下游，需另接循环体') }),
    ),
    h('span', { class: 'fx-step-type', text: entry.type }),
    ))
    list.replaceChildren(...(rows.length ? rows : [h('div', {
      class: 'fx-palette-empty', text: t('没有匹配的步骤节点'),
    })]))
  }
  search.addEventListener('input', renderChoices)
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) list.querySelector('button')?.click()
  })
  dialog.append(
    h('div', { class: 'fx-side-title-row' },
      h('h2', { class: 'fx-side-title', text: heading }),
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm', type: 'button', text: t('取消'), onclick: dismiss }),
    ),
    h('div', { class: 'fx-step-source', text: `${nodeDisplayTitle(state, from)} · ${branch}` }),
  )
  if (previous) {
    const downstream = nodeDisplayTitle(state, nodeById(state, previous.to))
    dialog.append(h('div', { class: 'fx-step-notice',
      text: sharedEntry ? t('所有已连接的触发器将经过新步骤，再进入「{downstream}」。', { downstream })
        : t('新步骤会自动接回「{downstream}」。', { downstream }) }))
  }
  dialog.append(search, list)
  renderChoices()
  dialog.addEventListener('cancel', dismiss)
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) dismiss()
  })
  app.rootEl.append(dialog)
  if (dialog.showModal) dialog.showModal()
  else dialog.setAttribute('open', '')
  search.focus()
}
