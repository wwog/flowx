import { focus, h, icon, tool, urlFor } from './ui.js'

export function webSession(ctx) {
  const marks = new Map()
  const visits = new Map()
  const listeners = new Set()
  const key = 'bookmarks'
  let ready
  async function load() {
    const entries = await ctx.storage.get(key)
    marks.clear()
    if (Array.isArray(entries)) {
      for (const item of entries) if (typeof item?.url === 'string' && urlFor(item.url)) marks.set(item.url, item.title)
    }
    for (const render of listeners) render()
  }
  ctx.storage.onChange?.(changed => {
    if (ready && (!changed || changed === key)) ready = load().catch(() => {})
  })
  return {
    marks, visits,
    subscribe(render) {
      listeners.add(render)
      ready ??= load().catch(() => {})
      render()
      return () => listeners.delete(render)
    },
    async bookmark(url, title) {
      await ready
      const items = new Map(marks)
      if (items.has(url)) items.delete(url)
      else items.set(url, title)
      await ctx.storage.set(key, Array.from(items, ([url, title]) => ({ url, title })))
      ready = load()
      await ready
    },
    visit(url, title) {
      visits.delete(url)
      visits.set(url, title)
      if (visits.size > 100) visits.delete(visits.keys().next().value)
    },
  }
}

function destination(value) {
  const text = value.trim()
  if (!text) return
  const url = urlFor(text) || (/^[^\s/:]+:\d+(?:\/|$)/.test(text) && urlFor(text, true))
  if (url) return { url }
  if (/^[\w+.-]+:|^[/\\]/.test(text)) return
  return { url: 'https://www.google.com/search?q=' + encodeURIComponent(text), search: true }
}

export function addressBar(tab, session, submit, siteInfo, toggleBookmark, layout) {
  const input = h('input', { type: 'text', 'aria-label': '地址栏', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', placeholder: '搜索或输入网址', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false' })
  const list = h('div', { class: 'rb-suggestions rb-scroll fx-scroll', role: 'listbox', 'aria-label': '地址建议',
    id: tab.id + '-suggestions', hidden: true })
  input.setAttribute('aria-controls', list.id)
  const site = tool('site', '查看网站信息', siteInfo)
  const bookmark = tool('bookmark', '为此页面添加书签', toggleBookmark)
  const external = h('a', { class: 'rb-tool', 'aria-label': '在外部浏览器中打开',
    target: '_blank', rel: 'noopener noreferrer' }, icon('external', 16))
  const field = h('div', { class: 'rb-field rb-address' }, icon('search', 18), site, input, bookmark, external)
  let url, active = -1, editing = false, typing = false
  function state(next) {
    url = next
    site.hidden = bookmark.hidden = external.hidden = !url
    if (!url) return
    external.href = url
    const saved = session.marks.has(url)
    bookmark.setAttribute('aria-pressed', String(saved))
    bookmark.setAttribute('aria-label', saved ? '移除书签' : '为此页面添加书签')
    if (!typing && input.value !== url) input.value = url
  }
  function close() {
    list.hidden = true
    active = -1
    input.removeAttribute('aria-activedescendant')
    input.setAttribute('aria-expanded', 'false')
    layout()
  }
  function finish() {
    editing = typing = false
    input.value = url || ''
    close()
  }
  function select(index) {
    const rows = [...list.children]
    rows[active]?.setAttribute('aria-selected', 'false')
    active = index
    const row = rows[index]
    if (row) {
      input.setAttribute('aria-activedescendant', row.id)
      row.setAttribute('aria-selected', 'true')
      row.scrollIntoView?.({ block: 'nearest' })
    }
  }
  function suggestions() {
    list.replaceChildren()
    active = -1
    input.removeAttribute('aria-activedescendant')
    const text = typing ? input.value.trim() : ''
    const seen = new Set()
    function add(symbol, name, href, remove) {
      if (!href || seen.has(href) || list.children.length >= 8) return
      seen.add(href)
      const row = h('div', { class: 'rb-row', role: 'option', id: list.id + '-' + list.children.length,
        dataset: { url: href }, onClick: () => go(href) }, icon(symbol), h('span', {}, name),
        name !== href && symbol !== 'search' && h('small', {}, new URL(href).host))
      if (remove) row.append(tool('close', '移除建议', e => { e.stopPropagation(); session.visits.delete(href); suggestions() }))
      list.append(row)
    }
    const dest = destination(text)
    if (dest) add(dest.search ? 'search' : 'globe', dest.search ? '在网上搜索“' + text + '”' : dest.url, dest.url)
    for (const [collection, symbol] of [[session.marks, 'bookmark'], [session.visits, 'history']]) {
      for (const [href, title] of [...collection].reverse()) {
        if (href !== url && (href + ' ' + title).toLowerCase().includes(text.toLowerCase())) {
          add(symbol, title || href, href, collection === session.visits)
        }
      }
    }
    list.hidden = list.childElementCount === 0
    input.setAttribute('aria-expanded', String(!list.hidden))
    layout()
  }
  function go(target) {
    if (!target) return submit()
    typing = editing = false
    input.value = target
    close()
    submit(target)
  }
  list.onmousedown = e => e.preventDefault()
  input.oninput = e => {
    typing = editing = true
    if (!e.isComposing) suggestions()
  }
  input.onfocus = () => { editing = true; input.select() }
  input.onclick = () => {
    if (!editing) { input.select(); editing = true }
    if (!typing) suggestions()
  }
  input.onblur = finish
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      go(active < 0 ? destination(input.value)?.url : list.children[active]?.dataset.url)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      finish()
      input.select()
    } else if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault()
      if (list.hidden) suggestions()
      const count = list.childElementCount
      if (count) select(event.key === 'ArrowDown' ? (active + 1) % count : (active < 1 ? count - 1 : active - 1))
    }
  }
  state()
  return { input, field, list, site, external, state, finish,
    focus() { focus(input); input.select(); suggestions() } }
}
