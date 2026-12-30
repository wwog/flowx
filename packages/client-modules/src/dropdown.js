// Shared by DOM views and React. Values are strings and change bubbles from the trigger.
let nextId = 0

export function dropdown({ label, options = [], value, className = 'fx-input', onChange, formatValue, minMenuWidth = 112 }) {
  const button = document.createElement('button')
  const doc = button.ownerDocument
  const win = doc.defaultView
  const text = document.createElement('span')
  button.type = 'button'
  button.className = className ? 'fx-dropdown ' + className : 'fx-dropdown'
  button.setAttribute('role', 'combobox')
  button.setAttribute('aria-label', label)
  button.setAttribute('aria-haspopup', 'listbox')
  button.setAttribute('aria-expanded', 'false')
  button.append(text)
  if (onChange) button.addEventListener('change', () => onChange(button.value))

  let items, list, active, listeners, observer
  let search = '', lastKey = 0

  function close() {
    if (!list) return
    listeners.abort()
    observer.disconnect()
    list.remove()
    list = null
    search = ''
    button.setAttribute('aria-expanded', 'false')
    button.removeAttribute('aria-controls')
    button.removeAttribute('aria-activedescendant')
  }

  function display(item) {
    button.value = item?.value ?? ''
    text.textContent = formatValue?.(button.value) ?? item?.label ?? ''
    button.dataset.tooltip = formatValue ? [button.getAttribute('aria-label'), item?.label].filter(Boolean).join(' · ') : text.textContent
  }

  button.setOptions = (options, value) => {
    // A third tuple element marks a disabled choice, e.g. a custom Cron expression.
    const next = Array.from(options, ([key, label, disabled]) => ({ value: String(key), label: String(label), disabled }))
    const selected = next.find(item => item.value === String(value ?? '')) ?? next.find(item => !item.disabled)
    if (list && (button.value !== selected?.value || next.length !== items.length || next.some((item, i) =>
      item.value !== items[i].value || item.label !== items[i].label || item.disabled !== items[i].disabled))) close()
    items = next
    button.disabled = !items.some(item => !item.disabled)
    display(selected)
  }
  button.setOptions(options, value)

  function choose(index) {
    const item = items[index]
    if (!item || item.disabled) return
    close()
    if (item.value === button.value) return
    display(item)
    button.dispatchEvent(new win.Event('change', { bubbles: true }))
  }

  function highlight(index, scroll = true) {
    if (!items[index] || items[index].disabled) return
    list.children[active]?.classList.remove('active')
    active = index
    const row = list.children[index]
    row.classList.add('active')
    button.setAttribute('aria-activedescendant', row.id)
    if (scroll) row.scrollIntoView?.({ block: 'nearest' })
  }

  function position() {
    const rect = button.getBoundingClientRect()
    const below = win.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const width = Math.min(Math.max(rect.width, minMenuWidth), win.innerWidth - 16)
    list.style.width = width + 'px'
    list.style.left = Math.max(8, Math.min(rect.left, win.innerWidth - width - 8)) + 'px'
    const up = below < Math.min(list.scrollHeight + 2, 272) && above > below
    list.style.maxHeight = Math.min(272, up ? above : below) + 'px'
    list.style.bottom = up ? win.innerHeight - rect.top + 4 + 'px' : 'auto'
    list.style.top = up ? 'auto' : rect.bottom + 4 + 'px'
  }

  function open() {
    if (button.disabled || list) return
    button.focus({ preventScroll: true })
    list = doc.createElement('div')
    list.className = 'fx-dropdown-list'
    list.id = 'fx-dropdown-' + ++nextId
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', button.getAttribute('aria-label'))
    items.forEach((item, i) => {
      const row = doc.createElement('div')
      row.id = list.id + '-' + i
      row.textContent = item.label
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(item.value === button.value))
      if (item.disabled) row.setAttribute('aria-disabled', 'true')
      row.onpointermove = () => highlight(i, false)
      row.onclick = () => choose(i)
      list.append(row)
    })
    // Keep focus on the combobox, including inside a modal dialog.
    list.onmousedown = event => event.preventDefault()
    const dialog = button.closest('dialog')
    ;(dialog || doc.body).append(list)
    position()
    button.setAttribute('aria-expanded', 'true')
    button.setAttribute('aria-controls', list.id)
    const selected = items.findIndex(item => item.value === button.value && !item.disabled)
    highlight(selected < 0 ? items.findIndex(item => !item.disabled) : selected)

    listeners = new win.AbortController()
    const capture = { signal: listeners.signal, capture: true }
    doc.addEventListener('pointerdown', e => {
      if (!button.contains(e.target) && !list.contains(e.target)) close()
    }, capture)
    doc.addEventListener('scroll', e => {
      if (e.target.contains(button)) close()
    }, capture)
    win.addEventListener('resize', position, capture)
    dialog?.addEventListener('close', close, capture)
    // The workbench can replace an entire panel during playback.
    observer = new win.MutationObserver(() => { if (!button.isConnected) close() })
    observer.observe(doc.body, { subtree: true, childList: true })
  }

  button.onclick = () => list ? close() : open()
  button.onblur = close
  button.onkeydown = event => {
    const key = event.key
    if (button.disabled || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    if (key === 'Escape' && !list) return
    if (key === 'Tab') return close()
    if (!['Escape', 'Enter', ' ', 'Home', 'End', 'ArrowDown', 'ArrowUp'].includes(key) && key.length !== 1) return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'Escape') return close()
    if (key === 'Enter' || key === ' ') return list ? choose(active) : open()
    const wasOpen = !!list
    open()
    if (key === 'Home') return highlight(items.findIndex(item => !item.disabled))
    if (key === 'End') return highlight(items.findLastIndex(item => !item.disabled))
    if (key.length === 1) {
      const now = Date.now()
      search = (now - lastKey < 600 ? search : '') + key.toLowerCase()
      lastKey = now
      return highlight(items.findIndex(item => !item.disabled && item.label.toLowerCase().startsWith(search)))
    }
    if (!wasOpen) return
    const step = key === 'ArrowDown' ? 1 : -1
    let index = active + step
    while (items[index]?.disabled) index += step
    highlight(index)
  }
  return button
}
