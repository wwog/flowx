import { t } from './locale.js'
import { createElement as h, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { button, icon, PreviewContext, previewImage } from './ui.js'
import { describeActivity } from './activity-summary.js'

// The provider reports start and completion only. Use elapsed time, including
// time spent disconnected, and reserve completion for the actual result.
const checkpoints = [[0, 3], [4500, 25], [24750, 58], [38250, 88], [45000, 90]]
export function estimatedProgress(ms) {
  for (let i = 1; i < checkpoints.length; i++) {
    const [end, to] = checkpoints[i]
    if (ms > end) continue
    const [start, from] = checkpoints[i - 1]
    return Math.floor(from + (to - from) * (Math.max(0, ms) - start) / (end - start))
  }
  return Math.min(99, Math.floor(100 - 10 * Math.exp((45000 - ms) / 30000)))
}

function smooth(t) {
  return t * t * (3 - 2 * t)
}

// The grid stays still. Two moving fields independently vary its intensity.
function field(reverse, reduced) {
  const sample = (lo, hi) => lo + (hi - lo) * (reduced ? .5 : Math.random())
  function wave(period, low, high, horizontal = false) {
    const duration = period * sample(1.2, 1.62)
    const phase = sample(0, 1)
    return ms => {
      const t = 1 - Math.abs(2 * ((phase + ms / duration) % 1) - 1)
      const k = horizontal ? (t < .5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3) : smooth(t)
      return low + (high - low) * k
    }
  }
  function axis(period, horizontal) {
    const low = sample(.1, .32), high = sample(.68, .9)
    return wave(period, reverse ? high : low, reverse ? low : high, horizontal)
  }
  const x = axis(reverse ? 5600 : 4500, true)
  const y = axis(reverse ? 5750 : 6330, false)
  const radius = reverse ? wave(2400, sample(.5, .62), sample(.74, .9)) : wave(3600, sample(.42, .52), sample(.62, .75))
  return ms => {
    const cx = x(ms), cy = y(ms), r = radius(ms) * .78
    return (u, v) => smooth(Math.max(0, 1 - Math.hypot(u - cx, v - cy) / r))
  }
}

function animateDots(canvas, reduced) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const first = field(false, reduced), second = field(true, reduced)
  const start = performance.now()
  let frame, previous = -Infinity, size
  function paint(time) {
    if (!reduced) frame = window.requestAnimationFrame(paint)
    if (time - previous < 1000 / 30 || !size) return
    previous = time
    const ms = reduced ? 0 : time - start
    const a = first(ms), b = second(ms)
    const { side, count, step, offset } = size
    ctx.clearRect(0, 0, side, side)
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        const u = count === 1 ? .5 : x / (count - 1)
        const v = count === 1 ? .5 : y / (count - 1)
        const alpha = Math.min(1, 1.2 * a(u, v) + .82 * b(u, v)) ** 1.18
        if (alpha <= .03) continue
        ctx.globalAlpha = alpha
        ctx.beginPath()
        ctx.arc(offset + x * step, offset + y * step, Math.max(.55, step * .08), 0, 2 * Math.PI)
        ctx.fill()
      }
    }
  }
  const resize = new ResizeObserver(([entry]) => {
    const side = Math.floor(entry.contentRect.width)
    if (!side) return
    const scale = Math.max(1, window.devicePixelRatio)
    const step = Math.max(1, 12 / scale)
    const count = Math.max(1, Math.floor(side / step))
    size = { side, count, step, offset: (side - (count - 1) * step) / 2 }
    canvas.width = canvas.height = Math.floor(side * scale)
    ctx.scale(scale, scale)
    ctx.fillStyle = getComputedStyle(canvas).color
    if (reduced) paint(0)
  })
  resize.observe(canvas)
  if (!reduced) frame = window.requestAnimationFrame(paint)
  return () => {
    resize.disconnect()
    window.cancelAnimationFrame(frame)
  }
}

function GenerationProgress({ startedAt }) {
  const canvas = useRef(null)
  const [start] = useState(() => startedAt ?? Date.now())
  const [percent, update] = useState(() => estimatedProgress(Date.now() - start))
  useEffect(() => {
    const el = canvas.current
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)')
    let visible = !window.IntersectionObserver, timer, stop
    function tick() {
      const value = estimatedProgress(Date.now() - start)
      update(value)
      if (value === 99) clearInterval(timer)
      return value
    }
    function pause() {
      clearInterval(timer)
      stop?.()
      stop = null
    }
    function sync() {
      pause()
      if (!visible || document.hidden) return
      if (tick() < 99) timer = setInterval(tick, 500)
      if (window.ResizeObserver) stop = animateDots(el, reduced?.matches)
    }
    const viewport = window.IntersectionObserver && new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    viewport?.observe(el)
    document.addEventListener('visibilitychange', sync)
    reduced?.addEventListener('change', sync)
    sync()
    return () => {
      pause()
      viewport?.disconnect()
      document.removeEventListener('visibilitychange', sync)
      reduced?.removeEventListener('change', sync)
    }
  }, [start])
  const estimate = t('预计进度 ') + percent + '%'
  return h('div', { className: 'ag-generation ag-generating' },
    h('progress', { max: 100, value: percent, 'aria-label': t('正在生成图像'), 'aria-valuetext': estimate }),
    h('canvas', { className: 'ag-generation-dots', ref: canvas, 'aria-hidden': true }),
    h('span', { className: 'ag-generation-percent', 'aria-hidden': true }, percent + '%'))
}

function Results({ turn, items, followTail }) {
  const Preview = useContext(PreviewContext)
  const [selected, select] = useState(null)
  const [loaded, setLoaded] = useState(new Map())
  const current = items.find(item => item.id === selected) ?? items[0]
  const ratio = loaded.get(current.id)?.ratio
  useLayoutEffect(() => {
    if (ratio) followTail?.()
  }, [ratio, followTail])
  if (!Preview) return h('small', null, t('启用「媒体预览」插件可查看生成的图像'))
  const images = items.map(({ id }, index) => ({
    ...previewImage(turn.chat, 'tool-image', { turn: turn.id, item: id }, t('生成的图像') + (items.length > 1 ? ' ' + (index + 1) : '')),
    key: JSON.stringify([turn.chat, turn.id, id]),
  }))
  // Measure decoded images once and reuse the preview service's URL for the
  // side strip. Selecting a different thumbnail never reloads the original.
  function renderThumbnail(thumb, index) {
    const { id } = items[index]
    return h('div', { key: id, hidden: id !== current.id, onLoad: e => {
      const { naturalWidth, naturalHeight, src } = e.target
      if (!naturalWidth || !naturalHeight) return
      setLoaded(previous => new Map(previous).set(id, { src, ratio: naturalWidth / naturalHeight }))
    } }, thumb)
  }
  const maxWidth = ratio >= 2 ? '100%' : ratio >= 1.01 ? '30rem' : '25rem'
  return h('div', { className: 'ag-generation ag-generated', style: { maxWidth, aspectRatio: ratio || 1 } },
    h(Preview, { images, renderThumbnail }),
    items.length > 1 && h('div', { className: 'ag-generation-strip fx-scroll' }, items.map(({ id }, index) => {
      const src = loaded.get(id)?.src
      return button(t('查看第 ') + (index + 1) + t(' 张生成的图像'), () => select(id),
        src ? h('img', { src, alt: '' }) : icon('image', 16), { key: id, 'aria-pressed': current.id === id })
    })))
}

export function GeneratedImages({ turn, items, followTail }) {
  const results = items.filter(item => item.status === 'completed')
  const rows = results.length ? [h(Results, { key: 'results', turn, items: results, followTail })] : []
  for (const item of items) {
    if (item.status === 'completed') continue
    const row = describeActivity(item, turn.status === 'running', false)
    rows.push(row.active ? h(GenerationProgress, { key: item.id, startedAt: item.action.startedAt })
      : h('div', { key: item.id, className: 'ag-activity-group ag-activity-row', role: 'status' },
        icon(row.glyph, 16), h('span', null, row.label)))
  }
  return rows
}
