import { t } from './locale.js'
import { dropdown } from '@flowx/client-modules/dropdown'
import { h } from '@flowx/client-modules/ui'

export function hiddenViewSettings({ node, inner }, navigate, setHidden) {
  let label = t('选择要隐藏的视图')
  const picker = dropdown({
    label, className: 'fx-btn fx-hide-view',
    onChange: id => setHidden(id, true),
  })
  const list = h('ul', { class: 'fx-pref-group fx-hidden-views', role: 'list', 'aria-label': t('已隐藏的视图') })
  const empty = h('div', { class: 'fx-empty' }, t('暂无隐藏视图'))
  inner.prepend(picker)
  inner.append(list, empty)
  const rows = new Map()

  function createRow({ id, label, icon }) {
    const action = (text, onClick) => h('button', {
      type: 'button', class: 'fx-btn', 'aria-label': text + label, onClick,
    }, text)
    return h('li', { class: 'fx-pref-row', 'data-view': id },
      h('strong', {}, h('span', { class: 'fx-nav-item-icon', 'aria-hidden': 'true' },
        icon.node.cloneNode?.(true) ?? icon.node), label),
      action(t('访问'), () => navigate(id)),
      action(t('恢复'), () => setHidden(id, false)))
  }

  return (pages, hidden) => {
    const scroll = node.scrollTop
    const focused = document.activeElement
    const localeChanged = label !== t('选择要隐藏的视图')
    if (localeChanged) {
      label = t('选择要隐藏的视图')
      picker.setAttribute('aria-label', label)
      list.setAttribute('aria-label', t('已隐藏的视图'))
      empty.textContent = t('暂无隐藏视图')
      inner.querySelector('h1').textContent = t('隐藏视图')
      inner.querySelector('p').textContent = t('隐藏不影响插件和工作流节点。点击「访问」可临时打开视图，点击「恢复」可将它放回导航栏。')
    }
    for (const [page, row] of rows) {
      const text = row.querySelector('strong').lastChild
      if (!localeChanged && text.data === page.label) continue
      text.data = page.label
      row.querySelectorAll('button').forEach((control, i) => {
        control.textContent = i ? t('恢复') : t('访问')
        control.setAttribute('aria-label', control.textContent + page.label)
      })
    }
    const index = Array.from(list.children).findIndex(row => row.contains(focused))
    const options = [['', label, true]]
    const selected = new Set()
    for (const page of pages) {
      if (hidden.has(page.id)) selected.add(page)
      else options.push([page.id, page.label])
    }
    picker.setOptions(options, '')
    // Remove stale rows first so restoring a view leaves every other control in place.
    for (const [page, row] of rows) {
      if (selected.has(page)) continue
      row.remove()
      rows.delete(page)
    }
    let i = 0
    for (const page of selected) {
      if (!rows.has(page)) rows.set(page, createRow(page))
      const row = rows.get(page)
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] ?? null)
      i++
    }
    list.hidden = !selected.size
    empty.hidden = !!selected.size
    if (focused === picker && picker.disabled) {
      list.querySelector('button')?.focus({ preventScroll: true })
    } else if (index >= 0 && focused !== document.activeElement) {
      const row = list.children[index] ?? list.lastElementChild
      const next = focused.isConnected ? focused : row?.lastElementChild ?? picker
      next.focus({ preventScroll: true })
    }
    node.scrollTop = scroll
  }
}
