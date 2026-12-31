import { t } from './locale.js'
import { h, icon, focus, tool } from './ui.js'

export const mac = () => /Mac|iPhone|iPad/.test(window.navigator.platform)
export const shortcut = key => (mac() ? '⌘' : 'Ctrl+') + key

export function command(symbol, text, action, keys, disabled = false) {
  return h('button', { type: 'button', class: 'rb-row', disabled, 'aria-label': text, onClick: action },
    typeof symbol === 'string' ? icon(symbol) : symbol, h('span', {}, text), keys && h('kbd', {}, keys))
}

export function popup(tab, name) {
  const menu = h('div', { class: 'rb-popup rb-scroll fx-scroll', role: 'menu', 'aria-label': name, popover: 'manual' })
  if (!menu.showPopover) menu.removeAttribute('popover')
  const items = () => [...menu.querySelectorAll('button:enabled,a[href]')]
  let owner, life
  function close(restore = true) {
    if (!life) return
    life.abort()
    life = null
    menu.remove()
    owner?.setAttribute('aria-expanded', 'false')
    if (restore && owner?.isConnected) focus(owner)
    owner = null
  }
  function show(button, rows, point) {
    if (life && button === owner && !point) return close()
    close(false)
    const { signal } = life = new window.AbortController()
    owner = button
    owner.setAttribute('aria-expanded', 'true')
    menu.replaceChildren(...rows.filter(Boolean))
    for (const item of menu.querySelectorAll('button,a')) {
      item.tabIndex = -1
      item.setAttribute('role', item.hasAttribute('aria-checked') ? 'menuitemradio' : 'menuitem')
    }
    tab.head.closest('.rb-panel').append(menu)
    menu.showPopover?.()
    const anchor = button.getBoundingClientRect()
    const x = point?.clientX || anchor.right - menu.offsetWidth
    const y = point?.clientY || (menu.classList.contains('rb-stream-menu')
      ? anchor.top - menu.offsetHeight - 6 : anchor.bottom + 6)
    menu.style.left = Math.max(6, Math.min(x, window.innerWidth - menu.offsetWidth - 6)) + 'px'
    menu.style.top = Math.max(6, Math.min(y, window.innerHeight - menu.offsetHeight - 6)) + 'px'
    focus(items()[0])
    const outside = e => {
      if (!menu.contains(e.target) && !button.contains(e.target)) close(false)
    }
    document.addEventListener('pointerdown', outside, { signal, capture: true })
    document.addEventListener('focusin', outside, { signal })
    window.addEventListener('resize', () => close(), { signal })
    window.addEventListener('scroll', e => {
      if (e.target !== menu && !menu.contains(e.target) && e.target?.contains?.(button)) close()
    }, { signal, capture: true })
  }
  menu.addEventListener('click', e => {
    const item = e.target.closest('button,a')
    if (item && !item.closest('[data-stay]')) close()
  }, true)
  menu.onkeydown = e => {
    const rows = items()
    const index = rows.indexOf(document.activeElement)
    const target = { ArrowUp: rows.at(index - 1), ArrowDown: rows[(index + 1) % rows.length],
      Home: rows[0], End: rows.at(-1) }[e.key]
    if (target) {
      e.preventDefault()
      focus(target)
      target.scrollIntoView?.({ block: 'nearest' })
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault()
      close()
    }
  }
  return { show, close, menu }
}

export function finder(name, search, onClose) {
  const input = h('input', { type: 'text', placeholder: name + '…', 'aria-label': name, spellcheck: 'false' })
  const counter = h('span', { role: 'status' })
  const previous = tool('up', t('上一个结果'), () => run(-1))
  const next = tool('down', t('下一个结果'), () => run(1))
  const dismiss = tool('close', t('关闭查找'), close)
  const node = h('div', { class: 'rb-find', role: 'search', hidden: true }, icon('search'), input, counter,
    previous, next, dismiss)
  function translate(title) {
    input.placeholder = title + '…'
    input.setAttribute('aria-label', title)
    previous.setAttribute('aria-label', t('上一个结果'))
    next.setAttribute('aria-label', t('下一个结果'))
    dismiss.setAttribute('aria-label', t('关闭查找'))
  }
  function run(direction = 0) {
    previous.disabled = next.disabled = !input.value
    counter.textContent = ''
    search(input.value, direction)
  }
  function show() {
    node.hidden = false
    focus(input)
    input.select()
    run()
  }
  function close() {
    node.hidden = true
    search('', 0)
    onClose()
  }
  input.oninput = e => { if (!e.isComposing) run() }
  node.onkeydown = e => {
    if (e.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); close() }
    if (e.key === 'Enter' && e.target === input) { e.preventDefault(); run(e.shiftKey ? -1 : 1) }
  }
  return { node, input, show, close, translate, result(value) { counter.textContent = input.value ? value : '' } }
}

export function notice() {
  const node = h('div', { class: 'rb-toast', hidden: true, role: 'status' })
  let timer
  function show(text) {
    clearTimeout(timer)
    node.textContent = text
    node.hidden = false
    timer = setTimeout(() => { node.hidden = true }, 2300)
  }
  async function copy(value) {
    try { await navigator.clipboard.writeText(value); show(t('已复制到剪贴板')) }
    catch { show(t('无法访问剪贴板')) }
  }
  return { node, show, copy, dispose() { clearTimeout(timer) } }
}
