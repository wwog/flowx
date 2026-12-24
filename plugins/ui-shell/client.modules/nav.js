// All tabs have the same pitch. Preview with transforms so the captured button
// stays in the DOM and focus order changes only when the user commits the move.
export function installTabReorder(list, pitch, onReorder) {
  let cancel, suppressClick

  function move(button, from, to) {
    if (from === to || !list.children[to] || button !== list.children[from]) return
    const focused = button === document.activeElement
    list.insertBefore(button, list.children[to + (to > from ? 1 : 0)] ?? null)
    if (focused) button.focus({ preventScroll: true })
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    onReorder(Array.from(list.children, item => item.dataset.nav))
  }

  list.onkeydown = event => {
    if (cancel || !event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    const from = [...list.children].indexOf(event.target)
    if (from < 0) return
    event.preventDefault()
    move(event.target, from, from + (event.key === 'ArrowLeft' ? -1 : 1))
  }
  list.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return
    event.preventDefault()
    event.stopPropagation()
  }, true)

  list.onpointerdown = event => {
    if (cancel || event.button !== 0 || list.inert) return
    suppressClick = false
    const button = event.target.closest('.fx-nav-item')
    if (!button) return
    const items = [...list.children]
    const from = items.indexOf(button)
    const { pointerId, clientX: startX } = event
    const startScroll = list.scrollLeft
    const listeners = new window.AbortController()
    const options = { signal: listeners.signal }
    let to = from, x = startX, dragging = false, scrolling = false, frame, hold

    function preview() {
      const delta = x - startX + list.scrollLeft - startScroll
      const offset = Math.max(-from * pitch, Math.min(delta, (items.length - 1 - from) * pitch))
      button.style.transform = `translateX(${offset}px)`
      const next = from + Math.round(offset / pitch)
      if (to === next) return
      to = next
      items.forEach((item, i) => {
        if (i === from) return
        const shift = i >= to && i < from ? pitch : i > from && i <= to ? -pitch : 0
        item.style.transform = shift ? `translateX(${shift}px)` : ''
      })
    }

    function autoScroll() {
      frame = undefined
      if (list.scrollWidth <= list.clientWidth) return
      const { left, right } = list.getBoundingClientRect()
      const step = x < left + 24 ? -6 : x > right - 24 ? 6 : 0
      const before = list.scrollLeft
      if (!step) return
      list.scrollLeft += step
      if (list.scrollLeft === before) return
      preview()
      frame = window.requestAnimationFrame(autoScroll)
    }

    function startDrag() {
      dragging = suppressClick = true
      list.classList.add('reordering')
      button.classList.add('dragging')
    }
    // A quick swipe scrolls an overflowing bar. Holding first picks up the tab.
    if (event.pointerType === 'touch') hold = setTimeout(startDrag, 300)
    button.setPointerCapture?.(pointerId)
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return
      x = e.clientX
      if (!dragging && !scrolling) {
        if (Math.abs(x - startX) < 5) return
        if (hold) {
          clearTimeout(hold)
          scrolling = suppressClick = true
        } else startDrag()
      }
      if (scrolling) {
        list.scrollLeft = startScroll + startX - x
        return
      }
      preview()
      if (frame === undefined) autoScroll()
    }, options)

    cancel = () => {
      listeners.abort()
      cancel = undefined
      clearTimeout(hold)
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      if (button.hasPointerCapture?.(pointerId)) button.releasePointerCapture(pointerId)
      list.classList.remove('reordering')
      button.classList.remove('dragging')
      for (const item of items) item.style.transform = ''
    }
    function finish(e) {
      if (e.pointerId !== pointerId) return
      cancel()
      if (dragging && e.type === 'pointerup') move(button, from, to)
    }
    window.addEventListener('pointerup', finish, options)
    window.addEventListener('pointercancel', finish, options)
    button.addEventListener('lostpointercapture', finish, options)
    window.addEventListener('blur', cancel, options)
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') cancel()
    }, options)
  }
  return () => cancel?.()
}

// Wait out brief breakpoint crossings. While moving, keep the wide navigation
// mounted behind the page so reversing the drag can reuse the same animations.
export function installNavLayout(shell, nav, main, media, arrange) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let narrow = !!media?.matches
  let timer, motion

  function layout(compact) {
    shell.classList.toggle('fx-compact', compact)
    arrange(compact)
  }

  function clearMotion() {
    if (!motion) return
    motion.page.onfinish = null
    motion.page.cancel()
    motion.fade.cancel()
    motion = undefined
    shell.classList.remove('fx-nav-moving')
  }

  function commit() {
    if (narrow === media.matches) return
    narrow = media.matches
    if (reduced?.matches || !main.animate) {
      clearMotion()
      return layout(narrow)
    }
    if (motion) {
      motion.page.reverse()
      motion.fade.reverse()
      return
    }
    if (!narrow) layout(false)
    shell.classList.add('fx-nav-moving')
    const timing = { duration: 280, easing: 'cubic-bezier(.28,.1,.2,1)', fill: 'both' }
    const width = nav.style.getPropertyValue('--fx-nav-width')
    const wide = 'translate(' + width + ', 0)'
    const compact = 'translate(0, var(--fx-compact-header))'
    const page = main.animate({ transform: narrow ? [wide, compact] : [compact, wide] }, timing)
    const fade = nav.animate({ opacity: narrow ? [1, 0] : [0, 1] }, timing)
    motion = { page, fade }
    page.onfinish = () => {
      clearMotion()
      if (narrow) layout(true)
    }
  }

  function change() {
    clearTimeout(timer)
    if (reduced?.matches || !main.animate) commit()
    else if (narrow !== media.matches) timer = setTimeout(commit, 120)
  }

  layout(narrow)
  media?.addEventListener('change', change)
  return () => {
    clearTimeout(timer)
    clearMotion()
    media?.removeEventListener('change', change)
  }
}
