export const typesOf = item => item.types?.length ? item.types : ['其他']
const versionLabel = version => version.startsWith('v') ? version : 'v' + version

export function marketGrid(h, icon, scrollContainer, signal) {
  const list = h('div', { class: 'fx-market-list' })
  const tiles = new Map()
  let open

  function logo(item) {
    const container = h('span', { class: 'fx-market-icon' })
    const fallback = () => container.replaceChildren(icon('box', 26))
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
    if (event.key === 'Escape') close()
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
    const panel = h('div', { class: 'fx-market-panel', id, role: 'tooltip', hidden: true })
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
    return { article, trigger, panel }
  }

  function update(item, state) {
    let tile = tiles.get(item.name)
    if (!tile) tiles.set(item.name, tile = createTile(item.name))
    const { trigger, panel, article } = tile
    const { image, phase, message, source, current, action, disabled, activate } = state
    // Always act on the latest revision, even when the displayed metadata hasn't changed.
    trigger.onclick = activate
    trigger.disabled = disabled
    if (disabled && tile === open) close()
    const inputs = [image, phase, message, source, current, action,
      item.title, item.version, item.description, item.updateFrom, ...typesOf(item)]
    if (tile.inputs?.length === inputs.length && inputs.every((value, i) => value === tile.inputs[i])) return article
    tile.inputs = inputs
    const title = item.title || item.name
    const version = item.version && versionLabel(item.version)
    const change = item.updateFrom && '可更新 · ' + versionLabel(item.updateFrom) + ' → ' + version
    const status = phase || (message?.error ? '操作失败' : message?.text) || version
    if (!tile.logo || tile.image !== image) {
      tile.image = image
      tile.logo = logo({ image })
    }
    const installed = current === 'system' ? '系统内置' : current === 'external' ? '外部目录'
      : current || item.updateFrom ? '已安装' : ''
    trigger.setAttribute('aria-label', [title, installed, change || version, message?.text, phase || action].filter(Boolean).join('，'))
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
        h('span', { text: title })),
      h('span', { class: 'fx-market-version' + (message?.error ? ' error' : ''), text: status }))
    panel.replaceChildren(...[
      h('h2', { text: title }),
      installed && h('span', { class: 'fx-market-installed-label', text: installed }),
      h('div', { class: 'fx-plugin-hint', text: [item.title && item.name, ...typesOf(item)].filter(Boolean).join(' · ') }),
      item.description && h('p', { text: item.description }),
      change && h('div', { class: 'fx-market-new', text: change }),
      source && h('div', { class: 'fx-plugin-hint', text: '来源 · ' + source }),
      message && h('div', { class: 'fx-market-message', role: message.error ? 'alert' : 'status', text: message.text }),
    ].filter(Boolean))
    return article
  }

  function commit(rows) {
    const keep = new Set(rows)
    for (const [name, tile] of tiles) {
      if (keep.has(tile.article)) continue
      if (tile === open) close()
      tiles.delete(name)
      tile.article.remove()
    }
    for (const [i, row] of rows.entries()) {
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null)
    }
    while (list.children.length > rows.length) list.lastChild.remove()
    position()
  }
  return { list, logo, update, commit }
}
