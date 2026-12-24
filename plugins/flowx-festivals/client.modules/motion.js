// The compositor moves small sprites. Only the brief opening adds extra particles.
const gold = 'light-dark(#d58a19, #ffda81)'
const ice = 'light-dark(#669bc5, #dcf7ff)'
const flake = Array.from({ length: 6 }, (_, i) =>
  `<path transform="rotate(${60 * i} 12 12)" d="M12 12V1M8.8 3.5 12 6.4l3.2-2.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`).join('')
const star = '<path d="m12 1 3.2 7.2 7.8.8-5.8 5.4 1.5 7.6-6.7-4-6.7 4 1.5-7.6L1 9l7.8-.8Z"/>'
const glint = '<path d="M12 0Q13 11 22 12Q13 13 12 24Q11 13 2 12Q11 11 12 0"/>'
const lantern = `<path fill="#eb4931" d="M3 5Q12 0 21 5L18 20H6Z"/>
  <path fill="#ff9647" d="M7 4Q12 2 17 4L15 20H9Z"/>
  <ellipse cx="12" cy="20" rx="6" ry="1.7" fill="#ffe79c"/>
  <path fill="#fff3bf" d="M12 12Q6 21 12 21Q18 21 12 12"/>`
const leaf = `<path d="M2 22Q3 3 23 1Q20 19 2 22"/>
  <path fill="#bfe582" d="M2 22Q3 3 23 1Q11 9 2 22"/>
  <path stroke="#fff6d6" fill="none" d="M1 23Q11 9 20 4"/>`

const between = (a, b) => a + Math.random() * (b - a)
const frame = (x, y, opacity, rotation = 0, scale = 1) => ({
  opacity, transform: `translate(${x}vw,${y}vh) rotate(${rotation}deg) scale(${scale})`,
})

function drift(id, count, opening, emit) {
  for (let i = 0; i < count; i++) {
    const side = i % 2 ? 1 : -1
    const inset = between(2, opening ? 26 : 12)
    const x = side > 0 ? inset : 100 - inset
    const phase = (i + Math.random()) / count
    const duration = opening ? between(2100, 3100) : between(13000, 23000)
    const timing = { duration, delay: opening ? phase * 650 : -phase * duration, iterations: opening ? 1 : Infinity }
    const float = (shape, color, size, y, frames, css = '') =>
      emit({ shape, color, size, x, y, css }, frames, timing)

    if (id === 'christmas') {
      const crystal = i % 3 === 0
      const fall = opening ? between(26, 65) : 108
      const wind = side * between(1, 4)
      float(crystal ? flake : '<circle cx="12" cy="12" r="10"/>', ice,
        (crystal ? between(9, 15) : between(3, 6)) * (opening ? 1.35 : 1), -4, [
          frame(0, 0, 0), frame(wind, fall * .25, .68, 58), frame(0, fall * .5, .48, 103),
          frame(-wind, fall * .75, .5, 174), frame(0, fall, 0, 221),
        ])
    } else if (id === 'spring') {
      const lamp = i % 3 === 0
      const lift = opening ? between(30, 64) : 105
      float(lamp ? lantern : glint, gold, lamp ? (opening ? 25 : 16) : between(5, 10), 103, [
        frame(0, 0, 0), frame(side * 2, -lift * .25, .74, -7),
        frame(side, -lift * .5, .62, 6, .88), frame(side * 4, -lift, 0, -4, .54),
      ], lamp ? 'filter:drop-shadow(0 1px 4px #ff9d4377)' : '')
    } else if (id === 'dragon-boat') {
      const water = opening ? between(26, 59) : 97
      const wind = side * between(2, 6)
      const landing = opening ? .72 : .9
      float(leaf, '#329b78', between(11, 18), -3, [
        frame(0, 0, 0), frame(wind, water * .36, .65, 81), frame(0, water * .62, .58, 26),
        { ...frame(wind, water, .52, 145), offset: landing },
        { ...frame(wind, water, 0, 145), offset: landing + .05 }, frame(wind, water, 0, 145),
      ])
      emit({
        color: 'light-dark(#2a917e, #78e4cb)', size: 60, x: x + wind, y: water - 3,
        css: 'height:12px;border:1px solid;border-radius:50%',
      }, [frame(0, 0, 0), { ...frame(0, 0, 0, 0, .1), offset: landing }, frame(0, 0, .48, 0, .45), frame(0, 0, 0)], timing)
    } else if (id === 'mid-autumn') {
      const climb = opening ? between(20, 45) : between(6, 16)
      float('', gold, between(4, 7), between(25, 98), [
        frame(0, 0, 0), frame(2, -climb * .22, .84), frame(-1, -climb * .55, .22),
        frame(1, -climb * .82, .92), frame(0, -climb, 0),
      ], 'border-radius:50%;background:#ffe795;box-shadow:0 0 4px 1px currentColor,0 0 11px 3px #ffc25466')
    } else {
      float(id === 'national' ? star : glint, gold, between(5, 11), between(3, 35), [
        frame(0, 0, 0, 0, .2), frame(0, 0, .65, 30), frame(0, 0, 0, 60, .2), frame(0, 0, 0),
      ])
    }
  }
}

function fireworks(national, radius, emit) {
  const colors = national ? ['#f3493d', gold, '#ff9150'] : [gold, '#f8b551', 'light-dark(#9f834d, #fff5d4)']
  for (const [x, y, launch] of [[13, 24, 0], [87, 18, 460], [19, 15, 980]]) {
    emit({ x, y, size: 2, color: gold, css: 'height:32px;background:linear-gradient(currentColor,transparent)' },
      [frame(0, 32, 0), frame(0, 9, .96), frame(0, 0, 0)], { duration: 480, delay: launch })
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12
      const speed = radius * between(.63, 1)
      const vx = Math.cos(angle) * speed
      const vy = Math.sin(angle) * speed
      const spark = i % 3 === 0
      // Radial expansion slows as gravity bends each trail towards the ground.
      const frames = [0, .2, .4, .6, .8, 1].map(t => {
        const distance = t * (2 - t)
        const dx = vx * distance
        const dy = vy * distance + radius * .38 * t * t
        const tilt = Math.atan2(vy * (1 - t) + radius * .38 * t, vx * (1 - t))
        const rotation = vx < 0 && tilt < 0 ? tilt + 2 * Math.PI : tilt
        return {
          opacity: t === 0 ? 0 : Math.min(1, 1.8 * (1 - t)),
          transform: `translate(${dx}px,${dy}px) rotate(${rotation}rad) scale(${1.2 - t})`,
        }
      })
      emit({
        x, y, color: colors[i % 3], size: spark ? 11 : 21, shape: spark && (national ? star : glint),
        css: spark ? '' : 'height:2px;background:linear-gradient(90deg,transparent,currentColor)',
      }, frames, { duration: between(930, 1440), delay: launch + 425 })
    }
  }
}

export function mountMotion(container, id) {
  const doc = container.ownerDocument
  const win = doc.defaultView
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)')
  const particles = new Map()
  let disposed = false
  function emit({ shape, color, size, x, y, css }, frames, timing) {
    const node = doc.createElement('span')
    node.style.cssText = `position:absolute;opacity:0;left:${x}%;top:${y}%;translate:-50% -50%;
      color:${color};width:${size}px;height:${size}px;${css}`
    if (shape) node.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" style="display:block">${shape}</svg>`
    container.append(node)
    const animation = node.animate(frames, timing)
    particles.set(animation, { node, loop: timing.iterations === Infinity })
    animation.onfinish = () => {
      node.remove()
      particles.delete(animation)
    }
    if (doc.hidden) animation.pause()
  }
  function visibility() {
    for (const animation of particles.keys()) doc.hidden ? animation.pause() : animation.play()
  }
  function clear(introOnly = false) {
    for (const [animation, { node, loop }] of particles) {
      if (introOnly && loop) continue
      animation.cancel()
      node.remove()
      particles.delete(animation)
    }
  }
  const enabled = () => !disposed && !reduced?.matches && typeof container.animate === 'function'
  function ambient() {
    clear()
    if (!enabled()) return
    const count = id === 'christmas' ? 28 : id === 'dragon-boat' ? 6 : 12
    drift(id, win.innerWidth < 680 ? count / 2 : count, false, emit)
  }
  ambient()
  reduced?.addEventListener?.('change', ambient)
  doc.addEventListener('visibilitychange', visibility)
  return {
    enabled,
    intro() {
      if (!enabled()) return
      clear(true)
      if (id === 'new-year' || id === 'national') {
        fireworks(id === 'national', Math.min(145, win.innerWidth * .13, win.innerHeight * .18), emit)
      } else drift(id, id === 'christmas' ? 36 : 15, true, emit)
    },
    dispose() {
      disposed = true
      reduced?.removeEventListener?.('change', ambient)
      doc.removeEventListener('visibilitychange', visibility)
      clear()
    },
  }
}
