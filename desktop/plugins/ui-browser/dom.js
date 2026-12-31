// Evaluated only in the tab's isolated world. Never accept script or selectors.
export function inspectPage({ op, target, value, text, state, locator, url }) {
  if (op === 'viewport') return { width: innerWidth, height: innerHeight }
  const unavailable = { error: 'Element unavailable. Refresh the snapshot.' }
  const visible = element => {
    const bounds = element.getBoundingClientRect()
    return bounds.width && bounds.height && getComputedStyle(element).visibility === 'visible'
  }
  const sensitive = el => el?.matches('input[type=password],input[type=file],[autocomplete*=password i],[autocomplete*=one-time-code i],[autocomplete*="cc-" i]')
  function newTabLink(element) {
    const a = element.closest('a[href]')
    if (a instanceof HTMLAnchorElement && a.target.toLowerCase() === '_blank' && !a.hasAttribute('download') &&
        /^https?:/.test(a.href) && a.href.length <= 8192 && !a.username && !a.password) return a.href
  }
  const fields = 'a[href],button,input,select,textarea,summary,[role],[contenteditable=true],[tabindex]'
  function labelFor(el) {
    const ids = el.getAttribute('aria-labelledby')?.split(/\s+/)
    return String(ids?.map(id => document.getElementById(id)?.textContent).join(' ').trim() || el.getAttribute('aria-label') ||
      el.labels?.[0]?.innerText || el.placeholder || (el.matches('input[type=submit],input[type=button]') && el.value) ||
      el.title || el.alt || el.innerText || '')
  }
  function roleOf(el) {
    return el.getAttribute('role') || (el.localName === 'input' ? el.type : el.localName)
  }
  function disabled(el) { return el.matches(':disabled,[aria-disabled=true]') }
  if (op === 'annotate') {
    const x = target.x * innerWidth, y = target.y * innerHeight
    const el = document.elementFromPoint(x, y)
    if (!el || sensitive(el)) return unavailable
    const selected = getSelection()
    if (selected?.rangeCount && !selected.isCollapsed && selected.containsNode(el, true)) {
      return { kind: 'text', text: selected.toString().slice(0, 1500) }
    }
    const { top, left, width, height } = el.getBoundingClientRect()
    return { kind: 'element', role: roleOf(el), label: labelFor(el).trim().slice(0, 180),
      bounds: [left, top, width, height].map(Math.round) }
  }
  if (op === 'wait' && !locator) {
    const matched = state === 'url' ? location.href === url : state === 'loaded' ? document.readyState === 'complete'
      : state === 'interactive' ? document.readyState !== 'loading'
        : !!document.body?.innerText.includes(text) !== (state === 'hidden')
    if (!matched) return { matched: false }
    op = 'snapshot'
  }
  if (op === 'snapshot' || op === 'locate' || op === 'wait') {
    // Waiting polls the same document. Preserve handles only for elements
    // that are still present in the immediately preceding snapshot.
    const previous = new Map(Array.from(globalThis.flowxRefs ?? [], ([ref, el]) => [el, ref]))
    const refs = locator ? new Map(globalThis.flowxRefs) : new Map()
    const elements = []
    let optionsLeft = 160
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(16)
    const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
    const match = (value, expected) => !expected || (locator.exact ? normalize(value) === normalize(expected)
      : normalize(value).includes(normalize(expected)))
    const roles = { a: 'link', text: 'textbox', email: 'textbox', tel: 'textbox', textarea: 'textbox', url: 'textbox',
      search: 'searchbox', number: 'spinbutton', select: 'combobox', submit: 'button', reset: 'button', img: 'img',
      h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading' }
    let count = 0, matched = false
    const candidates = locator ? document.querySelectorAll('body *') : document.querySelectorAll(fields)
    for (const el of candidates) {
      if (el.matches('script,style,noscript,template')) continue
      const shown = visible(el) && !el.closest('[inert],[aria-hidden=true]')
      if (locator) {
        const role = roleOf(el)
        if (locator.role && ![role, roles[role]].includes(locator.role)) continue
        if (locator.testId && el.getAttribute('data-testid') !== locator.testId) continue
        if (!match(el.placeholder, locator.placeholder)) continue
        if (locator.label && !match(el.labels?.[0]?.innerText || el.getAttribute('aria-label'), locator.label)) continue
        if (locator.name && !match(labelFor(el), locator.name)) continue
        if (locator.text && (!match(el.textContent, locator.text) || (!locator.role && !locator.testId &&
            Array.from(el.children).some(child => match(child.textContent, locator.text))))) continue
        if (locator.index != null && locator.index !== count++) continue
        if (state === 'enabled' && disabled(el) || state === 'disabled' && !disabled(el)) continue
        if (state === 'detached' || state === 'attached' || shown) matched = true
      }
      if (!shown || elements.length >= 160) continue
      const ref = previous.get(el) ?? prefix + '-' + (refs.size + 1)
      refs.delete(ref)
      refs.set(ref, el)
      const label = labelFor(el)
      const role = roleOf(el)
      const options = el.localName === 'select' ? Array.from(el.options).slice(0, Math.min(40, optionsLeft)) : undefined
      optionsLeft -= options?.length ?? 0
      elements.push({ ref, role, opensNewTab: !!newTabLink(el) || undefined, label: label.trim().slice(0, 160), disabled: disabled(el) || undefined,
        requiresUser: sensitive(el) || undefined,
        checked: ['checkbox', 'radio'].includes(el.type) ? el.checked : undefined,
        options: options?.map(o => [o.value.slice(0, 100), o.text.slice(0, 100)]) })
      if (elements.length === 160 && op !== 'wait') break
    }
    if (locator && ['detached','hidden'].includes(state)) matched = !matched
    if (op === 'wait' && !matched) return { matched: false }
    while (refs.size > 640) refs.delete(refs.keys().next().value)
    globalThis.flowxRefs = refs
    return { matched: locator ? matched : undefined, overflow: document.documentElement.scrollWidth > innerWidth + 1,
      title: document.title.slice(0, 200), url: location.href.slice(0, 2048), ready: document.readyState,
      width: innerWidth, height: innerHeight, scrollX, scrollY, text: document.body?.innerText.slice(0, 12000), elements }
  }
  if (op === 'checkKey') {
    if (sensitive(document.activeElement) || document.activeElement?.localName === 'iframe') return { error: 'Ask the user to take over' }
    return { ok: true }
  }
  if (op === 'scroll' && !target?.ref) return { x: innerWidth / 2, y: innerHeight / 2 }
  const el = target?.ref ? globalThis.flowxRefs?.get(target.ref) : document.elementFromPoint(target.x, target.y)
  if (!el?.isConnected || !visible(el) || el.matches(':disabled,[aria-disabled=true]')) return unavailable
  if (op === 'upload') {
    if (!el.matches('input[type=file]')) throw Error('Select a file input')
  } else if (sensitive(el) || sensitive(el.closest('label')?.control)) return { error: 'Ask the user to take over' }
  if (op === 'download' && !el.closest('a[href],button,[role=button]')) return unavailable
  if (op === 'select') {
    if (el.localName !== 'select' || !Array.from(el.options).some(o => o.value === value && !o.disabled)) return unavailable
    el.value = value
    for (const name of ['input', 'change']) el.dispatchEvent(new Event(name, { bubbles: true }))
    return { ok: true }
  }
  let { x, y } = target
  if (target.ref) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const box = el.getBoundingClientRect()
    x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2
    y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2
    if (!el.contains(document.elementFromPoint(x, y))) return unavailable
  }
  if (op === 'fill') {
    // Focus without synthesizing a click. Focus/select handlers may replace
    // the target or redirect focus to a different field.
    if (el.readOnly || !(el.matches('textarea') || el.isContentEditable ||
        el.localName === 'input' && ['text', 'search', 'url', 'email', 'tel', 'number'].includes(el.type))) return unavailable
    el.focus({ preventScroll: true })
    if (document.activeElement !== el || sensitive(el)) return unavailable
    if (el.isContentEditable) getSelection().selectAllChildren(el)
    else el.select()
    if (!el.isConnected || document.activeElement !== el || sensitive(el) || el.readOnly) return unavailable
    // Use Chromium's editor in the target frame. Input.insertText can silently
    // drop text when an embedded guest is not the window's focused view.
    if (!document.execCommand('insertText', false, text)) return unavailable
  }
  return { x, y, width: innerWidth, height: innerHeight }
}
