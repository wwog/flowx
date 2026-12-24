export function recommendations(h, logo, reveal, signal) {
  let items = []
  let index = 0
  let timer
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let paused = !!motion?.matches
  const slide = h('button', { class: 'fx-market-slide', onClick: () => reveal(items[index].name) })
  const dots = h('div', { class: 'fx-market-dots' })
  const pause = h('button', { onClick: () => {
    paused = !paused
    schedule()
  } })
  const navigation = h('div', { class: 'fx-market-navigation' }, dots, pause)
  const root = h('div', {
    class: 'fx-market-banner', role: 'region', 'aria-label': '推荐插件', hidden: true,
    onMouseenter: stop, onMouseleave: schedule, onFocusin: stop,
    onFocusout: event => { if (!root.contains(event.relatedTarget)) schedule() },
  }, slide, navigation)

  function stop() {
    window.clearInterval(timer)
  }

  function schedule() {
    stop()
    pause.setAttribute('aria-label', paused ? '播放推荐' : '暂停推荐')
    pause.replaceChildren(h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' },
      h('path', { fill: 'currentColor', d: paused ? 'M3 1L11 6 3 11Z' : 'M2 1h3v10H2zM7 1h3v10H7z' })))
    if (paused || items.length < 2 || signal.aborted) return
    timer = window.setInterval(() => {
      if (!document.hidden && root.isConnected && !root.matches(':hover, :focus-within')) show((index + 1) % items.length)
    }, 6000)
  }

  function show(next) {
    index = next
    const item = items[index]
    root.dataset.slide = index
    slide.replaceChildren(
      h('span', { class: 'fx-market-copy' },
        h('span', { class: 'fx-market-kicker', text: '精选推荐' }),
        h('strong', {}, item.title || item.name, h('span', { 'aria-hidden': 'true', text: ' ›' })),
        h('span', { class: 'fx-market-blurb', text: item.banner })),
      h('span', { class: 'fx-market-art', 'aria-hidden': 'true' }, logo(item)))
    for (const [i, dot] of [...dots.children].entries()) dot.setAttribute('aria-pressed', String(i === index))
  }

  function reset(next) {
    if (items.length === next.length && items.every((item, i) => item === next[i])) return
    items = next
    root.hidden = !items.length
    navigation.hidden = items.length < 2
    dots.replaceChildren(...items.map((item, i) => h('button', {
      'aria-label': '推荐 ' + (item.title || item.name), onClick: () => show(i),
    })))
    if (items.length) show(0)
    else slide.replaceChildren()
    schedule()
  }
  signal.addEventListener('abort', stop, { once: true })
  return { root, reset }
}
