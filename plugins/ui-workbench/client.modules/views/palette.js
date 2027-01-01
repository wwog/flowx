import { t } from '../locale.js'
import { h, setChildren } from '@flowx/client-modules/ui'
import { EFFECT_LABELS } from '../shared/format.js'
import { renderNodeIcon } from '../ui/icons.js'
import { originBadge } from './origin.js'

export function paletteEntries(state) {
  const triggers = state.triggerMeta.map((trigger) => ({
    type: trigger.type,
    title: trigger.title || trigger.type,
    description: trigger.description || '',
    kind: 'trigger',
    effect: '',
    builtin: trigger.builtin === true,
    plugin: trigger.plugin || '',
    schema: trigger.configSchema || null,
  }))
  const nodes = state.nodeMeta.filter(node => !node.builtinWorkflow).map((node) => ({
    type: node.name,
    title: node.title || node.name,
    description: node.description || '',
    kind: 'node',
    effect: node.effect || '',
    builtin: node.builtin === true,
    plugin: node.plugin || '',
    schema: node.inputSchema || null,
  }))
  return [...triggers, ...nodes]
}

function renderPaletteCard(state, entry) {
  const kindText = entry.kind === 'trigger' ? t('触发器') : EFFECT_LABELS[entry.effect] || t('节点')
  return h(
    'div',
    { class: 'fx-palette-card', 'data-palette-card': entry.type },
    renderNodeIcon(entry.type, 'fx-palette-icon'),
    h(
      'div',
      { class: 'fx-palette-body' },
      h(
        'div',
        { class: 'fx-palette-head' },
        h('span', { class: 'fx-palette-title', text: entry.title }),
        h('span', { class: `fx-palette-kind${entry.kind === 'trigger' ? ' trigger' : ''}`, text: kindText }),
      ),
      originBadge(state, entry.type, 'fx-palette-origin'),
      h('div', { class: 'fx-palette-desc', text: entry.description || entry.type }),
    ),
    h('button', {
      class: 'fx-palette-add',
      'data-action': 'add-node',
      'data-type': entry.type,
      'data-tooltip': t('添加 {title}', { title: entry.title }),
      'aria-label': t('添加 {title}（{type}）', { title: entry.title, type: entry.type }),
      text: '+',
    }),
  )
}

function renderPaletteList(state) {
  const query = state.paletteQuery.trim().toLowerCase()
  const entries = paletteEntries(state).filter((entry) => {
    if (!query) return true
    return `${entry.title} ${entry.description} ${entry.type} ${entry.plugin} ${entry.builtin ? 'built-in' : 'plugin'}`.toLowerCase().includes(query)
  })
  if (entries.length === 0) {
    return h('div', { class: 'fx-palette-empty', text: t('没有匹配的节点。试试其它关键词。') })
  }
  const children = []
  const triggers = entries.filter((entry) => entry.kind === 'trigger')
  const nodes = entries.filter((entry) => entry.kind === 'node')
  if (triggers.length > 0) {
    children.push(h('div', { class: 'fx-group-label', text: t('触发器 · TRIGGER') }))
    for (const entry of triggers) children.push(renderPaletteCard(state, entry))
  }
  if (nodes.length > 0) {
    children.push(h('div', { class: 'fx-group-label', text: t('节点 · ACTION') }))
    for (const entry of nodes) children.push(renderPaletteCard(state, entry))
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '9px' } }, children)
}

export function renderPaletteListOnly(app) {
  const { state } = app
  const list = app.rootEl && app.rootEl.querySelector('[data-palette-list]')
  if (list) {
    setChildren(list, renderPaletteList(state))
    const count = app.rootEl.querySelector('[data-palette-count]')
    if (count) count.textContent = '· ' + paletteEntries(state).length
  }
}

export function renderPaletteSidebar(state) {
  const total = paletteEntries(state).length
  return [
    h(
      'div',
      { class: 'fx-side-head' },
      h(
        'div',
        { class: 'fx-side-title-row' },
        h('h2', { class: 'fx-side-title', text: t('可添加节点') }),
        h('span', { class: 'fx-side-count', 'data-palette-count': '', text: `· ${total}` }),
        h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-panel-close', 'data-action': 'back', text: t('关闭') }),
      ),
      h('input', {
        class: 'fx-search',
        type: 'search',
        placeholder: t('搜索节点，例如 定时、Bash、循环…'),
        'data-palette-search': '',
        value: state.paletteQuery,
        style: { marginTop: '12px' },
      }),
    ),
    h('div', { class: 'fx-side-scroll', 'data-palette-list': '' }, renderPaletteList(state)),
  ]
}
