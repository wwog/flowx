import { t } from './locale.js'
import { focus, h, icon, tool, urlFor } from './ui.js'
import { visitRow } from './history.js'

function destination(value) {
  const text = value.trim()
  if (!text) return
  const url = urlFor(text) || (/^[^\s/:]+:\d+(?:\/|$)/.test(text) && urlFor(text, true))
  if (url) return { url }
  if (/^[\w+.-]+:|^[/\\]/.test(text)) return
  return { url: 'https://www.google.com/search?q=' + encodeURIComponent(text), search: true }
}

export function addressBar(tab, session, submit, siteInfo, layout) {
  const input = h('input', { type: 'text', 'aria-label': t('地址栏'), autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', placeholder: t('搜索或输入网址'), role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false' })
  const list = h('div', { class: 'rb-suggestions rb-scroll fx-scroll', role: 'listbox', 'aria-label': t('地址建议'),
    id: tab.id + '-suggestions', hidden: true })
  input.setAttribute('aria-controls', list.id)
  const site = tool('site', t('查看网站信息'), siteInfo)
  const external = h('a', { class: 'rb-tool', 'data-tooltip': '', 'aria-label': t('在外部浏览器中打开'),
    target: '_blank', rel: 'noopener noreferrer' }, icon('diagonal', 16))
  const field = h('div', { class: 'rb-field rb-address' }, site, input, external)
  let url, active = -1, editing = false, typing = false
  function display() {
    return !url ? '' : editing ? url : new URL(url).host.replace(/^www\./i, '')
  }
  function state(next) {
    url = next
    site.hidden = external.hidden = !url
    if (!url) return
    external.href = url
    if (!typing) input.value = display()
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
    input.value = display()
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
    const dest = destination(text)
    if (dest) list.append(h('div', { class: 'rb-row', role: 'option', dataset: { url: dest.url },
      onClick: () => go(dest.url) }, icon(dest.search ? 'search' : 'globe'),
      h('span', {}, dest.search ? t('在网上搜索“') + text + '”' : dest.url)))
    for (const item of session.recent(text, url)) {
      if (item.url !== dest?.url) list.append(visitRow(item, go, href => session.remove(href).catch(console.error)))
    }
    Array.from(list.children).forEach((row, i) => { row.id = list.id + '-' + i })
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
  input.onfocus = () => { editing = true; input.value = display(); input.select() }
  input.onclick = () => {
    if (!editing) { editing = true; input.value = display(); input.select() }
    if (!typing) suggestions()
  }
  input.onblur = finish
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.shiftKey && event.key === 'Delete' && list.children[active]?.classList.contains('rb-visit')) {
      event.preventDefault()
      list.children[active].querySelector('button').click()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      go(active < 0 ? destination(input.value)?.url : list.children[active]?.dataset.url)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      finish()
      editing = true
      input.value = display()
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
    translate() {
      input.setAttribute('aria-label', t('地址栏'))
      input.placeholder = t('搜索或输入网址')
      list.setAttribute('aria-label', t('地址建议'))
      site.setAttribute('aria-label', t('查看网站信息'))
      external.setAttribute('aria-label', t('在外部浏览器中打开'))
    },
    refresh() { if (!list.hidden) suggestions() },
    focus() { focus(input); editing = true; input.value = display(); input.select(); suggestions() } }
}
