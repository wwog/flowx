import { t } from './locale.js'
import { h, officialPluginIcon } from '@flowx/client-modules/ui'

export function recommendations(logo, select, signal) {
  let items = []
  let index = 0
  let queued
  let paused = false
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const rotation = h('button', {
    type: 'button', class: 'fx-market-rotation', 'data-tooltip': '', onClick: () => setPaused(!paused),
  })
  const status = h('span', { class: 'fx-sr-only', role: 'status', 'aria-atomic': 'true' })
  const slide = h('button', {
    class: 'fx-market-slide', onClick: event => {
      const visible = event.target.closest('.fx-market-page')?.dataset.page
      select(items[visible ?? index], event.detail === 0)
    },
  })
  const dots = h('div', { class: 'fx-market-dots' })
  const root = h('div', {
    class: 'fx-market-banner', role: 'region', 'aria-roledescription': t('轮播'), 'aria-label': t('推荐插件'), hidden: true,
  }, rotation, slide, dots, status)

  function updateRotation() {
    rotation.hidden = items.length < 2 || !!motion?.matches
    rotation.setAttribute('aria-label', paused ? t('继续自动轮播') : t('暂停自动轮播'))
    rotation.classList.toggle('paused', paused)
  }

  function setPaused(value) {
    if (value === paused) return
    paused = value
    updateRotation()
    if (paused) root.querySelector('.fx-market-countdown')?.remove()
    else if (!slide.querySelector('.fx-market-track')) countdown()
  }

  root.addEventListener('focusin', event => {
    // A pointer click on Pause should not first change the button to Resume.
    if (event.target !== rotation || rotation.matches(':focus-visible')) setPaused(true)
  })
  root.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'touch') root.classList.add('fx-market-hover')
  })
  root.addEventListener('pointerleave', () => root.classList.remove('fx-market-hover'))

  function page(item, i) {
    const official = officialPluginIcon(item.owner)
    return h('span', { class: 'fx-market-page', 'data-page': i },
      h('span', { class: 'fx-market-copy' },
        h('span', { class: 'fx-market-kicker', text: t('精选推荐') }),
        h('strong', {}, h('span', { class: 'fx-market-title', text: item.title || item.name }), official,
          official && h('span', { class: 'fx-sr-only', text: t('官方插件') }),
          h('span', { 'aria-hidden': 'true', text: ' ›' })),
        h('span', { class: 'fx-market-blurb', text: item.banner })),
      h('span', { class: 'fx-market-art', 'aria-hidden': 'true' }, logo(item)))
  }

  // The progress animation is the clock. Each settled page gets three full seconds.
  function countdown() {
    if (items.length < 2 || paused || motion?.matches || signal.aborted) return
    const bar = dots.children[index].firstChild
    bar.replaceChildren(h('span', {
      class: 'fx-market-countdown', onAnimationend: event => {
        if (!paused && !motion?.matches && root.contains(event.target)) show((index + 1) % items.length)
      },
    }))
  }

  function show(next) {
    const previous = slide.querySelector('.fx-market-page')
    const push = previous && next !== index && !motion?.matches
    const announce = previous && next !== index && (paused || motion?.matches)
    index = next
    root.dataset.slide = index
    const item = items[index]
    const position = t('第 ') + (index + 1) + t(' 项，共 ') + items.length + t(' 项')
    slide.setAttribute('aria-description', position)
    function settled() {
      if (announce) status.textContent = (item.title || item.name) + '，' + position
      countdown()
    }
    for (const [i, dot] of [...dots.children].entries()) {
      dot.setAttribute('aria-pressed', String(i === index))
      dot.firstChild.replaceChildren()
    }
    if (!push) {
      slide.replaceChildren(page(items[index], index))
      settled()
      return
    }
    // Move both full backgrounds on one track so their edges always meet.
    previous.setAttribute('aria-hidden', 'true')
    const incoming = page(items[index], index)
    const track = h('span', { class: 'fx-market-track', onAnimationend: event => {
      if (event.target !== track || !slide.contains(track)) return
      track.replaceWith(incoming)
      if (queued !== undefined && queued !== index) show(queued)
      else settled()
      queued = undefined
    } }, previous, incoming)
    slide.replaceChildren(track)
  }

  function reset(next) {
    if (items.length === next.length && items.every((item, i) => item === next[i])) return
    items = next
    queued = undefined
    root.hidden = !items.length
    status.textContent = ''
    updateRotation()
    slide.replaceChildren()
    dots.hidden = items.length < 2
    dots.replaceChildren(...items.map((item, i) => h('button', {
      'aria-label': t('推荐 ') + (item.title || item.name), onClick: () => {
        if (slide.querySelector('.fx-market-track')) queued = i
        else show(i)
      },
    }, h('span', { class: 'fx-market-bar' }))))
    if (items.length) show(0)
  }

  const visibility = () => root.classList.toggle('fx-market-hidden', document.hidden)
  const preference = () => {
    queued = undefined
    updateRotation()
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
