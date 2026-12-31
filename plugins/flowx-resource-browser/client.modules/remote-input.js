import { h, focus } from './ui.js'
import { t } from './locale.js'

// Keep the real input on this device for IME, soft keyboards and paste.
// Only committed text and normalized input coordinates cross the connection.
export function remoteInput(surface, send, fail, signal) {
  const image = h('img', { alt: '', draggable: 'false', class: 'rb-remote-image' })
  const keyboard = h('textarea', { class: 'rb-remote-keyboard', rows: 1, autocomplete: 'off', autocapitalize: 'off',
    spellcheck: false, 'aria-label': t('网页内容') })
  const target = h('div', { class: 'rb-remote' }, image, keyboard)
  surface.replaceChildren(target)
  let sending = false, scheduled = false, pointer, last, composing = false
  const queue = []
  async function flush() {
    scheduled = false
    if (sending || signal.aborted || !queue.length) return
    sending = true
    try { await send(queue.splice(0, 100)) }
    catch (error) {
      queue.length = 0
      if (!signal.aborted) fail(error.message)
    } finally {
      sending = false
      if (queue.length) void flush()
    }
  }
  function enqueue(event) {
    const prev = queue.at(-1)
    if (prev?.type === 'mouseMove' && event.type === 'mouseMove') queue.pop()
    if (prev?.type === 'mouseWheel' && event.type === 'mouseWheel') {
      event.dx += prev.dx
      event.dy += prev.dy
      queue.pop()
    }
    queue.push(event)
    if (event.type !== 'mouseMove' && event.type !== 'mouseWheel') queueMicrotask(flush)
    else if (!scheduled && !sending) { scheduled = true; requestAnimationFrame(flush) }
  }
  const unit = value => Math.min(1, Math.max(0, value))
  function point(e) {
    const bounds = target.getBoundingClientRect()
    return { x: unit((e.clientX - bounds.left) / bounds.width), y: unit((e.clientY - bounds.top) / bounds.height),
      shift: e.shiftKey, control: e.ctrlKey, alt: e.altKey, meta: e.metaKey }
  }
  function wheel(e, dx, dy) { enqueue({ type: 'mouseWheel', ...point(e), dx, dy }) }
  target.addEventListener('wheel', e => {
    e.preventDefault()
    const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? target.clientHeight : 1
    wheel(e, e.deltaX * step, e.deltaY * step)
  }, { passive: false })
  target.onpointerdown = e => {
    if (e.button || pointer) return
    e.preventDefault()
    const touch = e.pointerType === 'touch'
    const double = last && e.timeStamp - last.time < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6
    pointer = { id: e.pointerId, touch, double, x: e.clientX, y: e.clientY }
    target.setPointerCapture(e.pointerId)
    if (!touch) {
      focus(keyboard)
      enqueue({ ...point(e), type: 'mouseDown', double })
    }
  }
  target.onpointermove = e => {
    if (pointer && pointer.id !== e.pointerId) return
    if (pointer?.touch) {
      const dx = pointer.x - e.clientX, dy = pointer.y - e.clientY
      if (!pointer.moved && Math.hypot(dx, dy) < 5) return
      pointer.moved = true
      wheel(e, dx, dy)
      pointer.x = e.clientX
      pointer.y = e.clientY
    } else enqueue({ ...point(e), type: 'mouseMove', leftButtonDown: !!pointer })
  }
  target.onlostpointercapture = target.onpointerup = e => {
    if (pointer?.id !== e.pointerId) return
    const { moved, touch, double } = pointer
    pointer = null
    if (touch && (moved || e.type !== 'pointerup')) return
    last = { time: e.timeStamp, x: e.clientX, y: e.clientY }
    if (touch) {
      focus(keyboard)
      enqueue({ ...point(e), type: 'mouseDown', double })
    }
    enqueue({ ...point(e), type: 'mouseUp', double })
  }
  function commit() {
    if (composing || !keyboard.value) return
    enqueue({ type: 'text', text: keyboard.value })
    keyboard.value = ''
  }
  keyboard.oncompositionstart = () => { composing = true }
  keyboard.oncompositionend = () => { composing = false; queueMicrotask(commit) }
  keyboard.oninput = commit
  keyboard.onbeforeinput = event => {
    if (composing || event.isComposing) return
    const key = { deleteContentBackward: 'Backspace', deleteContentForward: 'Delete', insertLineBreak: 'Enter' }[event.inputType]
    if (key) { event.preventDefault(); press(key, {}) }
  }
  function press(keyCode, modifiers) {
    enqueue({ type: 'keyDown', keyCode, ...modifiers })
    if (keyCode === 'Enter' || keyCode === 'Space') enqueue({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : ' ', ...modifiers })
    enqueue({ type: 'keyUp', keyCode, ...modifiers })
  }
  keyboard.onkeydown = event => {
    if (event.isComposing || composing || event.keyCode === 229) return
    if (event.key === 'Escape' && event.shiftKey) {
      event.preventDefault()
      focus(surface.closest('.rb-page'))
      return
    }
    const key = event.key.replace(/^Arrow/, '')
    const shortcut = event.metaKey || event.ctrlKey
    if (shortcut && !['a', 'z', 'y'].includes(key.toLowerCase())) return
    if (!shortcut && !['Enter','Backspace','Delete','Escape','Tab','Up','Down','Left','Right','PageUp','PageDown','Home','End'].includes(key)) return
    event.preventDefault()
    press(shortcut ? key.toLowerCase() : key, { meta: shortcut, shift: event.shiftKey, alt: event.altKey })
  }
  return { image, keyboard, target }
}
