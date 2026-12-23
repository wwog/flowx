import { smooth, glow } from './light.js'
import { assembly } from './assembly.js'
import { earth } from './earth.js'
import { eclipse } from './eclipse.js'

const scenes = { assembly, world: earth, universe: eclipse }
export const duration = 4800

export function renderer(canvas, id, live = false) {
  const g = canvas.getContext('2d', { alpha: false })
  const scene = typeof id === 'string' && Object.hasOwn(scenes, id) ? scenes[id] : assembly
  const view = scene(live)
  function draw(time, poster = false) {
    const w = canvas.clientWidth || 320, h = canvas.clientHeight || 180
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(2600000 / (w * h)))
    const width = Math.round(w * ratio), height = Math.round(h * ratio)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const scale = Math.min(width / 1020, height / 1000)
    g.setTransform(scale, 0, 0, scale, width / 2, height / 2)
    const sx = width / scale, sy = height / scale
    g.fillStyle = '#04060d'
    g.fillRect(-sx / 2, -sy / 2, sx, sy)
    g.save()
    view.draw(g, time, sx, sy)
    if (!poster && scene !== assembly) {
      const fade = smooth(.36, .62, time)
      const y = 345 + (1 - fade) * 24
      g.globalAlpha = fade
      glow(g, 0, y, 350, '#04060dd9', .36)
      g.font = '550 78px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
      g.letterSpacing = '-3px'
      g.textAlign = 'center'
      g.fillStyle = '#f6f8ff'
      g.fillText('Flowx', 0, y + 25)
    }
    g.restore()
  }
  draw.dispose = () => view.dispose?.()
  draw.still = poster => draw(scene === assembly ? .535 : .72, poster)
  return draw
}

export function poster(canvas, value, small = false) {
  const draw = renderer(canvas, value)
  try { draw.still(small) } finally { draw.dispose() }
}

export function play({ container, value, signal }) {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
  canvas.setAttribute('aria-hidden', 'true')
  container.replaceChildren(canvas)
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const draw = renderer(canvas, value, container.id === 'flowx-splash')
  return new Promise((resolve, reject) => {
    let frame, timer, start
    function tick(now) {
      try {
        if (now !== undefined) start ??= now
        const t = start === undefined ? 0 : Math.min(1, (now - start) / duration)
        if (reduce) {
          draw.still()
          timer = window.setTimeout(resolve, 550)
          return
        }
        draw(t)
        if (t === 1) resolve()
        else frame = window.requestAnimationFrame(tick)
      } catch (error) {
        reject(error)
      }
    }
    signal.addEventListener('abort', () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      resolve()
    }, { once: true })
    tick()
  }).finally(draw.dispose)
}
