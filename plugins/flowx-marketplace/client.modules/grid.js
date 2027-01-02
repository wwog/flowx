import { t } from './locale.js'
import { h, officialPluginIcon, renderPluginOwner } from '@flowx/client-modules/ui'

export const typesOf = item => item.types?.length ? item.types : ['其他']
export const typeLabel = value => value === 'Apps 连接' ? t('应用连接') : t(value)
const versionLabel = version => version.startsWith('v') ? version : 'v' + version

export function marketGrid(icon, scrollContainer, signal) {
  const list = h('div', { class: 'fx-market-list' })
  const tiles = new Map()
  let open

  const placeholder = icon('box', 26)
  function logo(item) {
    const container = h('span', { class: 'fx-market-icon' })
    const fallback = () => container.replaceChildren(placeholder.cloneNode(true))
    if (item.image) container.append(h('img', {
      alt: '', referrerpolicy: 'no-referrer', loading: 'lazy', onError: fallback, src: item.image,
    }))
    else fallback()
    return container
  }

  function close() {
    if (!open) return
    open.panel.hidden = true
    open = undefined
  }

  // Keep the panel touching its tile, even at either edge of a narrow grid.
  function position() {
    if (!open) return
    const { article, panel } = open
    const bounds = list.getBoundingClientRect()
    const viewport = scrollContainer.getBoundingClientRect()
    const tile = article.getBoundingClientRect()
    const width = Math.min(288, bounds.width)
    const center = tile.left + (tile.width - width) / 2
    panel.style.width = width + 'px'
    panel.style.left = Math.max(bounds.left, Math.min(center, bounds.right - width)) - tile.left + 'px'
    const above = tile.top - viewport.top
    const below = viewport.bottom - tile.bottom
    const up = below < panel.scrollHeight + 10 && above > below
    panel.classList.toggle('above', up)
    panel.style.maxHeight = Math.max(100, (up ? above : below) - 8) + 'px'
  }

  function reveal(name) {
    const tile = tiles.get(name)
    if (!tile || tile.trigger.disabled) return
    if (open === tile) return
    close()
    open = tile
    tile.panel.hidden = false
    tile.panel.scrollTop = 0
    position()
  }

  function outside(event) {
    if (open && !open.article.contains(event.target)) close()
  }
  function escape(event) {
    if (event.key !== 'Escape' || !open) return
    if (open.panel.contains(document.activeElement)) open.trigger.focus({ preventScroll: true })
    close()
  }
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', escape)
  window.addEventListener('resize', position)
  scrollContainer.addEventListener('scroll', position)
  signal.addEventListener('abort', () => {
    document.removeEventListener('pointerdown', outside)
    document.removeEventListener('keydown', escape)
    window.removeEventListener('resize', position)
    scrollContainer.removeEventListener('scroll', position)
  }, { once: true })

  function createTile(name) {
    const id = 'fx-market-info-' + name
    const trigger = h('button', {
      class: 'fx-market-tile', 'aria-describedby': id, onFocus: () => reveal(name),
    })
    const heading = h('div')
    const ownerRow = h('div', { class: 'fx-market-owner fx-plugin-hint', hidden: true })
    const details = h('div')
    const panel = h('div', { class: 'fx-market-panel', id, hidden: true }, heading, ownerRow, details)
    const article = h('article', {
      class: 'fx-market-item',
      onMouseenter: () => reveal(name),
      onMouseleave: () => {
        if (open?.article === article && !article.matches(':focus-within')) close()
      },
      onFocusout: event => {
        if (open?.article === article && !article.contains(event.relatedTarget)) close()
      },
    }, trigger, panel)
    return { article, trigger, panel, heading, ownerRow, details }
  }

  function update(item, state) {
    let tile = tiles.get(item.name)
    if (!tile) tiles.set(item.name, tile = createTile(item.name))
    const { trigger, panel, article, ownerRow } = tile
    const { image, owner, phase, message, source, current, action, disabled, activate } = state
    // Always act on the latest revision, even when the displayed metadata hasn't changed.
    trigger.onclick = activate
    if (trigger.disabled !== disabled) trigger.disabled = disabled
    // Keep unsupported entries focusable so keyboard users can read the reason.
    if (!activate) trigger.setAttribute('aria-disabled', 'true')
    else if (trigger.hasAttribute('aria-disabled')) trigger.removeAttribute('aria-disabled')
    if (disabled && tile === open) close()
    const inputs = [t.language, image, phase, message, source, current, action, owner,
      item.title, item.version, item.description, item.updateFrom, item.platformError, item.platforms?.join(), ...typesOf(item)]
    if (tile.inputs?.length === inputs.length && inputs.every((value, i) => value === tile.inputs[i])) return article
    tile.inputs = inputs
    const title = item.title || item.name
    const version = item.version && versionLabel(item.version)
    const change = item.updateFrom && t('可更新 · ') + versionLabel(item.updateFrom) + ' → ' + version
    const status = phase || (item.platformError ? t('不支持当前主机') : '') || (message?.error ? t('操作失败') : message?.text) || version
    if (!tile.logo || tile.image !== image) {
      tile.image = image
      tile.logo = logo({ image })
    }
    const installed = current === 'system' ? t('系统内置') : current === 'external' ? t('外部目录')
      : current || item.updateFrom ? t('已安装') : ''
    const official = officialPluginIcon(owner)
    trigger.setAttribute('aria-label', [title, official && t('官方插件'), installed, change || version, message?.text, phase || action].filter(Boolean).join('，'))
    trigger.setAttribute('aria-busy', String(!!phase))
    const badge = installed && h('span', { class: 'fx-market-installed', 'aria-hidden': 'true' },
      h('svg', { width: 13, height: 13, viewBox: '0 0 16 16' },
        h('path', { d: 'M3 8l3 3 7-7', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round' })))
    trigger.replaceChildren(
      h('span', { class: 'fx-market-artwork' }, tile.logo,
        phase ? h('span', { class: 'fx-market-progress', 'aria-hidden': 'true' },
          h('span', { class: 'fx-market-spinner' })) : badge),
      h('span', { class: 'fx-market-name' },
        change && h('span', { class: 'fx-market-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'fx-market-title', text: title }), official),
      h('span', { class: 'fx-market-version' + (message?.error ? ' error' : ''), text: status }))
    tile.heading.replaceChildren(...[
      h('h2', { text: title }),
      installed && h('span', { class: 'fx-market-installed-label', text: installed }),
      h('div', { class: 'fx-plugin-hint', text: [item.title && item.name, ...typesOf(item).map(typeLabel)].filter(Boolean).join(' · ') }),
    ].filter(Boolean))
    panel.setAttribute('role', owner ? 'group' : 'tooltip')
    if (tile.owner !== owner) {
      if (ownerRow.contains(document.activeElement)) trigger.focus({ preventScroll: true })
      tile.owner = owner
      ownerRow.hidden = !owner
      if (owner) renderPluginOwner(ownerRow, owner, item.name)
      else ownerRow.replaceChildren()
    }
    tile.details.replaceChildren(...[
      item.description && h('p', { text: item.description }),
      item.platforms && h('div', { class: 'fx-plugin-hint', text: item.platformError || t('支持平台 · ') + item.platforms.join('、') }),
      change && h('div', { class: 'fx-market-new', text: change }),
      source && h('div', { class: 'fx-plugin-hint', text: t('来源 · ') + source }),
      message && h('div', { class: 'fx-market-message', role: message.error ? 'alert' : 'status', text: message.text }),
    ].filter(Boolean))
    return article
  }

  // Search only detaches tiles. Reuse them when the filter is cleared, but
  // release entries that are no longer present in this repository or update list.
  function commit(rows, entries) {
    const keep = new Set(rows)
    const catalog = new Set(entries?.map(item => item.name))
    for (const [name, tile] of tiles) {
      if (keep.has(tile.article)) continue
      if (tile === open) close()
      if (!catalog.has(name)) tiles.delete(name)
      tile.article.remove()
    }
    let next = list.firstElementChild
    let batch
    // Keep existing focused rows attached and insert each new range once.
    for (const row of rows) {
      if (!row.parentNode) {
        batch ??= document.createDocumentFragment()
        batch.append(row)
        continue
      }
      if (batch) {
        list.insertBefore(batch, next)
        batch = undefined
      }
      if (next === row) next = next.nextElementSibling
      else list.insertBefore(row, next)
    }
    if (batch) list.insertBefore(batch, next)
    while (list.children.length > rows.length) list.lastChild.remove()
    position()
  }
  return { list, logo, update, commit, close }
}
