export function recommendations(h, logo, select, signal) {
  let items = []
  let index = 0
  let queued
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const slide = h('button', {
    class: 'fx-market-slide', onClick: event => {
      const visible = event.target.closest('.fx-market-page')?.dataset.page
      select(items[visible ?? index], event.detail === 0)
    },
  })
  const dots = h('div', { class: 'fx-market-dots' })
  const root = h('div', {
    class: 'fx-market-banner', role: 'region', 'aria-label': '推荐插件', hidden: true,
  }, slide, dots)

  function page(item, i) {
    return h('span', { class: 'fx-market-page', 'data-page': i },
      h('span', { class: 'fx-market-copy' },
        h('span', { class: 'fx-market-kicker', text: '精选推荐' }),
        h('strong', {}, item.title || item.name, h('span', { 'aria-hidden': 'true', text: ' ›' })),
        h('span', { class: 'fx-market-blurb', text: item.banner })),
      h('span', { class: 'fx-market-art', 'aria-hidden': 'true' }, logo(item)))
  }

  // The progress animation is the clock. Each settled page gets three full seconds.
  function countdown() {
    if (items.length < 2 || motion?.matches || signal.aborted) return
    const bar = dots.children[index].firstChild
    bar.replaceChildren(h('span', {
      class: 'fx-market-countdown', onAnimationend: () => show((index + 1) % items.length),
    }))
  }

  function show(next) {
    const previous = slide.querySelector('.fx-market-page')
    const push = previous && next !== index && !motion?.matches
    index = next
    root.dataset.slide = index
    for (const [i, dot] of [...dots.children].entries()) {
      dot.setAttribute('aria-pressed', String(i === index))
      dot.firstChild.replaceChildren()
    }
    if (!push) {
      slide.replaceChildren(page(items[index], index))
      countdown()
      return
    }
    // Move both full backgrounds on one track so their edges always meet.
    previous.setAttribute('aria-hidden', 'true')
    const incoming = page(items[index], index)
    const track = h('span', { class: 'fx-market-track', onAnimationend: event => {
      if (event.target !== track) return
      track.replaceWith(incoming)
      if (queued !== undefined && queued !== index) show(queued)
      else countdown()
      queued = undefined
    } }, previous, incoming)
    slide.replaceChildren(track)
  }

  function reset(next) {
    if (items.length === next.length && items.every((item, i) => item === next[i])) return
    items = next
    queued = undefined
    root.hidden = !items.length
    slide.replaceChildren()
    dots.hidden = items.length < 2
    dots.replaceChildren(...items.map((item, i) => h('button', {
      'aria-label': '推荐 ' + (item.title || item.name), onClick: () => {
        if (slide.querySelector('.fx-market-track')) queued = i
        else show(i)
      },
    }, h('span', { class: 'fx-market-bar' }))))
    if (items.length) show(0)
  }

  const visibility = () => root.classList.toggle('fx-market-hidden', document.hidden)
  const preference = () => {
    queued = undefined
    if (items.length) show(index)
  }
  visibility()
  document.addEventListener('visibilitychange', visibility)
  motion?.addEventListener?.('change', preference)
  signal.addEventListener('abort', () => {
    document.removeEventListener('visibilitychange', visibility)
    motion?.removeEventListener?.('change', preference)
    reset([])
  }, { once: true })
  return { root, reset }
}
