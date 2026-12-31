// The controls and annotation overlay belong to the trusted workbench.
export function browserControls(node, onToggle, t) {
  const status = document.createElement('div')
  status.className = 'rb-agent-bar'
  const label = document.createElement('span')
  const toggle = document.createElement('button')
  toggle.type = 'button'
  status.append(label, toggle)
  node.firstElementChild.after(status)
  const cursor = document.createElement('span')
  cursor.className = 'rb-agent-cursor'
  cursor.hidden = true
  node.querySelector('.rb-viewport').append(cursor)
  toggle.onclick = onToggle
  return {
    render({ running, paused, title, pointer }) {
      status.hidden = !running
      status.classList.toggle('rb-agent-live', !!running)
      status.classList.toggle('rb-agent-paused', paused)
      label.textContent = paused ? t('你正在控制浏览器', 'You’re in control') : title
      toggle.textContent = paused ? t('交还控制', 'Return control') : t('接管', 'Take over')
      cursor.hidden = !pointer
      if (pointer) Object.assign(cursor.style, pointer)
    },
    remove() { status.remove(); cursor.remove() },
  }
}

// The selection layer belongs to the workbench. Guest content cannot submit
// an annotation. Nothing is attached or sent until the user makes a selection.
export function annotatePage(page, cancelled, native, t) {
  const area = page.view.node.querySelector('.rb-viewport')
  const overlay = document.createElement('div')
  overlay.className = 'rb-annotate'
  overlay.tabIndex = 0
  const hint = document.createElement('span')
  hint.textContent = t('点击元素或拖选区域，Esc 取消', 'Click an element or drag an area. Esc to cancel')
  const rect = document.createElement('div')
  overlay.append(hint, rect)
  area.append(overlay)
  overlay.focus({ preventScroll: true })
  const stop = new AbortController()
  const signal = stop.signal
  for (const source of [cancelled, page.view.signal]) {
    if (source.aborted) stop.abort()
    else source.addEventListener('abort', () => stop.abort(), { once: true, signal })
  }
  return new Promise((resolve, reject) => {
    function done(value, error) {
      overlay.remove()
      if (error) reject(error)
      else resolve(value)
      stop.abort()
    }
    if (signal.aborted) return done()
    signal.addEventListener('abort', () => { overlay.remove(); resolve() }, { once: true })
    document.addEventListener('keydown', e => { if (e.key === 'Escape') done() }, { signal })
    document.addEventListener('pointerdown', e => { if (!overlay.contains(e.target)) done() }, { signal, capture: true })
    overlay.onpointerdown = event => {
      if (event.button !== 0) return
      event.preventDefault()
      const bounds = overlay.getBoundingClientRect()
      const x = event.clientX - bounds.x, y = event.clientY - bounds.y
      overlay.setPointerCapture(event.pointerId)
      const draw = e => {
        const a = Math.min(bounds.width, Math.max(0, e.clientX - bounds.x))
        const b = Math.min(bounds.height, Math.max(0, e.clientY - bounds.y))
        const left = Math.min(x, a), top = Math.min(y, b), width = Math.abs(x - a), height = Math.abs(y - b)
        Object.assign(rect.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' })
        return width > 5 && height > 5 && { x: left / bounds.width, y: top / bounds.height,
          width: width / bounds.width, height: height / bounds.height }
      }
      overlay.onpointermove = draw
      overlay.onpointercancel = () => done()
      overlay.onpointerup = async e => {
        try {
          const region = draw(e)
          if (region) {
            const { data } = await native({ page }, { type: 'capture', region })
            done({ text: t('网页选区', 'Page region'), image: 'data:image/jpeg;base64,' + data })
          } else {
            const hit = await native({ page }, { type: 'annotate', target: { x: x / bounds.width, y: y / bounds.height } })
            done({ text: t('网页批注', 'Page annotation') + ' ' + JSON.stringify(hit) })
          }
        } catch (e) { done(null, e) }
      }
    }
  })
}
