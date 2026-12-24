// Keep the row, its icons and the surrounding scroll container stationary.
export function installTitleScroll(shell) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const listeners = new window.AbortController()
  const options = { signal: listeners.signal }
  let active, frame

  function stop() {
    if (!active) return
    window.cancelAnimationFrame(frame)
    active.text.classList.remove('fx-reading-title')
    active.text.scrollLeft = 0
    active = null
  }

  shell.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch' || event.buttons || reduced?.matches) return
    const area = event.target.closest('button, label') || event.target.closest('[data-scroll-title]')
    if (!area || area === active?.area) return
    const text = area.matches('[data-scroll-title]') ? area : area.querySelector('[data-scroll-title]')
    if (!text || text.matches('input:focus')) return
    stop()
    const distance = text.scrollWidth - text.clientWidth
    if (distance <= 0) return
    active = { area, text }
    text.classList.add('fx-reading-title')
    let start
    function advance(time) {
      if (!text.isConnected) return stop()
      start ??= time
      const offset = (time - start) * 40 / 1000
      text.scrollLeft = Math.min(distance, offset)
      if (offset < distance) frame = window.requestAnimationFrame(advance)
    }
    frame = window.requestAnimationFrame(advance)
  }, options)

  shell.addEventListener('pointerout', event => {
    if (active?.area.contains(event.target) && !active.area.contains(event.relatedTarget)) stop()
  }, options)
  shell.addEventListener('focusin', event => {
    if (event.target === active?.text) stop()
  }, options)
  window.addEventListener('blur', stop, options)
  return () => {
    listeners.abort()
    stop()
  }
}
