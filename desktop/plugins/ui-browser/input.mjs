// Translate only workbench input. Never accept Electron options, arbitrary
// debugger methods or commands from a remote page.
const keys = new Set(['Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete', 'Home', 'End',
  'Left', 'Right', 'Up', 'Down', 'PageUp', 'PageDown', 'Insert'])
const clamp = (value, max) => Math.max(-max, Math.min(max, Math.round(value)))

export async function userInput(web, events, check) {
  if (!Array.isArray(events) || events.length > 100) throw Error('Invalid input')
  const [width, height] = web.getOwnerBrowserWindow().getContentSize()
  for (const event of events) {
    check()
    const { type, keyCode, text } = event
    const modifiers = ['shift', 'control', 'alt', 'meta', 'leftButtonDown'].filter(key => event[key] === true)
    if (type === 'text' && typeof text === 'string' && text.length <= 65536) {
      await web.insertText(text)
    } else if (['keyDown', 'keyUp', 'char'].includes(type) && typeof keyCode === 'string' &&
        (keys.has(keyCode) || ['a', 'z', 'y', ' ', '\r'].includes(keyCode))) {
      web.sendInputEvent({ type, keyCode, modifiers })
    } else if (['mouseDown', 'mouseUp', 'mouseMove', 'mouseWheel'].includes(type) &&
        [event.x, event.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      const x = Math.min(width - 1, Math.round(event.x * width))
      const y = Math.min(height - 1, Math.round(event.y * height))
      if (type === 'mouseWheel') {
        if (![event.dx, event.dy].every(Number.isFinite)) throw Error('Invalid scroll')
        web.sendInputEvent({ type, x, y, modifiers, deltaX: clamp(-event.dx, 5000), deltaY: clamp(-event.dy, 5000), canScroll: true })
      } else {
        web.sendInputEvent({ type, x, y, modifiers, button: 'left', clickCount: event.double ? 2 : 1 })
      }
    } else throw Error('Invalid input')
  }
  return {}
}
