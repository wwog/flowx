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
    open.trigger.setAttribute('aria-expanded', 'false')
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

  function reveal(name, focus = false) {
    const tile = tiles.get(name)
    if (!tile) return
    if (focus) {
      tile.trigger.scrollIntoView?.({ block: 'nearest' })
      tile.trigger.focus({ preventScroll: true })
    }
    if (open === tile) return
    close()
    open = tile
    tile.trigger.setAttribute('aria-expanded', 'true')
    tile.panel.hidden = false
    tile.panel.scrollTop = 0
    position()
  }

  function outside(event) {
    if (open && !open.article.contains(event.target)) close()
  }
  function escape(event) {
    if (open && event.key === 'Escape') {
      if (open.panel.contains(document.activeElement)) open.trigger.focus({ preventScroll: true })
      close()
    }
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
    const trigger = h('button', {
      class: 'fx-market-tile', 'aria-expanded': 'false',
      onClick: () => reveal(name), onFocus: () => reveal(name),
    })
    const panel = h('div', { class: 'fx-market-panel', hidden: true })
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
    const { image, phase, message, source, actions } = state
    // Keep focused controls and nested scroll positions on unrelated background updates.
    const keys = [item.title, item.version, item.description, item.updateFrom, ...typesOf(item)]
    const inputs = [image, phase, message, source, state.repository, state.revision, state.current, state.locked, state.busy, ...keys]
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
    trigger.setAttribute('aria-label', [title, change || version, phase || message?.text].filter(Boolean).join('，'))
    trigger.replaceChildren(tile.logo,
      h('span', { class: 'fx-market-name' },
        change && h('span', { class: 'fx-market-dot', 'aria-hidden': 'true' }),
        h('span', { text: title })),
      h('span', { class: 'fx-market-version' + (message?.error ? ' error' : '') },
        phase && h('span', { class: 'fx-market-spinner', 'aria-hidden': 'true' }), status))
    if (panel.contains(document.activeElement)) trigger.focus({ preventScroll: true })
    panel.replaceChildren(...[
      h('h2', { text: title }),
      h('div', { class: 'fx-plugin-hint', text: [item.title && item.name, ...typesOf(item)].filter(Boolean).join(' · ') }),
      item.description && h('p', { text: item.description }),
      change && h('div', { class: 'fx-market-new', text: change }),
      source && h('div', { class: 'fx-plugin-hint', text: '来源 · ' + source }),
      message && h('div', { class: 'fx-market-message', role: message.error ? 'alert' : 'status', text: message.text }),
      actions(),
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
  return { list, logo, reveal, update, commit }
}
