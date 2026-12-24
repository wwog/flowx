// All sprites share one timeline. Staggering lives inside each round so the
// firework trails, their bursts and the other paired effects stay in sync.
const roundMs = 2200
const gold = 'light-dark(#d58a19, #ffda81)'
const ice = 'light-dark(#669bc5, #dcf7ff)'
const repeat = (count, shape) => Array.from({ length: count }, (_, i) =>
  `<g transform="rotate(${360 * i / count} 12 12)">${shape}</g>`).join('')
const flake = repeat(6, '<path d="M12 12V1M8.8 3.5 12 6.4l3.2-2.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>')
const star = '<path d="m12 1 3.2 7.2 7.8.8-5.8 5.4 1.5 7.6-6.7-4-6.7 4 1.5-7.6L1 9l7.8-.8Z"/>'
const glint = '<path d="M12 0Q13 11 22 12Q13 13 12 24Q11 13 2 12Q11 11 12 0"/>'
const lantern = `<path fill="#eb4931" d="M3 5Q12 0 21 5L18 20H6Z"/>
  <path fill="#ff9647" d="M7 4Q12 2 17 4L15 20H9Z"/>
  <ellipse cx="12" cy="20" rx="6" ry="1.7" fill="#ffe79c"/>
  <path fill="#fff3bf" d="M12 12Q6 21 12 21Q18 21 12 12"/>`
const leaf = `<path d="M2 22Q3 3 23 1Q20 19 2 22"/>
  <path fill="#bfe582" d="M2 22Q3 3 23 1Q11 9 2 22"/>
  <path stroke="#fff6d6" fill="none" d="M1 23Q11 9 20 4"/>`

const dot = '<circle cx="12" cy="12" r="10"/>'
const petal = '<path d="M3 5 8 7 9 2Q22 5 19 21Q3 20 3 5"/><path d="M8 7Q13 14 18 20Q10 14 8 7" fill="#fff8"/>'
const ribbon = '<path d="M4 3Q19 5 14 11T19 20L16 23Q4 19 9 13T1 6Z"/>'
const redLamp = `<path stroke="#db6925" stroke-width="3" d="M8 3h8M8 18h8M12 19v5"/>
  <ellipse fill="#f4472e" cx="12" cy="10" rx="10" ry="8"/>
  <ellipse fill="#ff7831" stroke="#ffce62" cx="12" cy="10" rx="5" ry="8"/>`
const magpie = '<path d="M1 15 8 12Q6 3 2 1Q13 5 14 11Q18 6 23 11L17 12Q14 17 8 15L1 20Z"/>'
const chrysanthemum = repeat(12, '<ellipse cx="12" cy="6" rx="1.8" ry="5"/>') +
  '<circle cx="12" cy="12" r="3" fill="#ffce63"/>'
const gear = repeat(8, '<rect x="10" y="1" width="4" height="4" rx=".7"/>') +
  '<circle cx="12" cy="12" r="6" fill="none" stroke="currentColor" stroke-width="5"/>'
const wheat = '<path d="M12 24V6" stroke="currentColor"/><ellipse cx="12" cy="4" rx="2" ry="4"/>' +
  [5, 10, 15].map(y => `<path d="M12 ${y + 6}q-7 0-7-7q6 1 7 7q7 0 7-7q-6 1-7 7"/>`).join('')
const jade = 'light-dark(#36986d, #94dba9)'
const silver = 'light-dark(#768999, #d5dfe8)'
const glow = 'filter:drop-shadow(0 1px 4px #ff9d4377)'

const between = (a, b) => a + Math.random() * (b - a)
const frame = (x, y, opacity, rotation = 0, scale = 1) => ({
  opacity, transform: `translate(${x}vw,${y}vh) rotate(${rotation}deg) scale(${scale})`,
})

function breeze(shape, color, size, opacity = .64) {
  return ({ draw, side }) => {
    const fall = between(24, 56)
    const wind = side * between(1, 4)
    draw({ shape, color, size: size * between(.8, 1.25), y: -4 }, [
      frame(0, 0, 0), frame(wind, fall * .25, opacity, 58), frame(0, fall * .5, opacity * .7, 103),
      frame(-wind, fall * .75, opacity * .8, 174), frame(0, fall, 0, 221),
    ])
  }
}

function rise(shape, color, size, css = '') {
  return ({ draw, side }) => {
    const lift = between(30, 54)
    draw({ shape, color, size, y: 103, css }, [
      frame(0, 0, 0), frame(side * 2, -lift * .25, .72, -7),
      frame(side, -lift * .5, .6, 6, .88), frame(side * 4, -lift, 0, -4, .54),
    ])
  }
}

function fireflies({ draw }) {
  const climb = between(20, 45)
  draw({ color: gold, size: between(4, 7), y: between(25, 98),
    css: 'border-radius:50%;background:currentColor;box-shadow:0 0 4px 1px currentColor,0 0 11px 3px #ffc25466' }, [
    frame(0, 0, 0), frame(2, -climb * .22, .84), frame(-1, -climb * .55, .22),
    frame(1, -climb * .82, .92), frame(0, -climb, 0),
  ])
}

// Start the ring at the instant its leaf or droplet touches the surface.
function ripple(draw, x, y, color, offset) {
  draw({ color, size: 60, x, y, css: 'height:12px;border:1px solid;border-radius:50%' }, [
    frame(0, 0, 0), { ...frame(0, 0, 0, 0, .1), offset }, frame(0, 0, .44, 0, .45), frame(0, 0, 0),
  ])
}

function landing({ draw, x, side }) {
  const height = between(26, 52)
  const wind = side * between(2, 6)
  draw({ shape: leaf, color: jade, size: between(11, 18), y: -3 }, [
    frame(0, 0, 0), frame(wind, height * .36, .65, 81), frame(0, height * .62, .58, 26),
    { ...frame(wind, height, .52, 145), offset: .72 },
    { ...frame(wind, height, 0, 145), offset: .77 }, frame(wind, height, 0, 145),
  ])
  ripple(draw, x + wind, height - 3, jade, .72)
}

function rain({ draw, x }) {
  const y = between(12, 87)
  draw({ size: 1, color: silver, y, css: 'height:21px;background:linear-gradient(transparent,currentColor)' }, [
    frame(2, -18, 0, 10), frame(1, -9, .5, 10), { ...frame(0, 0, 0, 10), offset: .5 }, frame(0, 0, 0, 10),
  ])
  ripple(draw, x, y, silver, .5)
}

function bridge({ draw, index, count, side }) {
  const t = Math.floor(index / 2) * 2 / count
  const x = 50 - side * (47 - t * 46)
  const y = 6 + 18 * (1 - t) ** 2
  draw({ x, y, shape: glint, color: index % 3 ? 'light-dark(#9564c7, #ebc2ff)' : gold, size: between(6, 12) }, [
    frame(0, 2, 0, 0, .2), frame(0, 0, .85, 28), frame(0, 0, .45, 55), frame(0, -1, 0, 90, .2),
  ])
  if (index < 2) {
    draw({ x, y, shape: `<g transform="translate(12) scale(${side} 1) translate(-12)">${magpie}</g>`,
      color: 'light-dark(#464671, #c2c8ff)', size: 22 }, [
      frame(0, 0, 0), frame(side * 16, -11, .86), frame(side * 32, -16, .86),
      frame(side * 45, -18, .86), frame(side * 45, -19, 0),
    ], .05, .97)
  }
}

// Interleave motifs in pairs at the two edges of the view.
function scatter(amount, ...effects) {
  return (win, emit) => {
    const count = win.innerWidth < 680 ? 2 * Math.ceil(amount / 3) : amount
    for (let index = 0; index < count; index++) {
      const side = index % 2 ? -1 : 1
      const inset = between(2, 20)
      const x = side > 0 ? inset : 100 - inset
      const start = (index + Math.random()) / count * .24
      const end = between(.78, 1)
      const draw = (sprite, frames, from = start, to = end) => emit({ x, ...sprite }, frames, from, to)
      effects[Math.floor(index / 2) % effects.length]({ draw, index, count, side, x })
    }
  }
}

function fireworks(national, win, emit) {
  const radius = Math.min(130, win.innerWidth * .13, win.innerHeight * .18)
  const colors = national ? ['#f3493d', gold, '#ff9150'] : [gold, '#f8b551', 'light-dark(#9f834d, #fff5d4)']
  for (const [x, y, launch] of [[13, 24, 0], [87, 18, .26]]) {
    emit({ x, y, size: 2, color: gold, css: 'height:32px;background:linear-gradient(currentColor,transparent)' },
      [frame(0, 32, 0), frame(0, 9, .9), frame(0, 0, 0)], launch, launch + .2)
    for (let i = 0; i < 18; i++) {
      const angle = i * Math.PI / 9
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
          opacity: t === 0 ? 0 : Math.min(.9, 1.8 * (1 - t)),
          transform: `translate(${dx}px,${dy}px) rotate(${rotation}rad) scale(${1.2 - t})`,
        }
      })
      emit({
        x, y, color: colors[i % 3], size: spark ? 11 : 21, shape: spark && (national ? star : glint),
        css: spark ? '' : 'height:2px;background:linear-gradient(90deg,transparent,currentColor)',
      }, frames, launch + .18, launch + between(.61, .74))
    }
  }
}

const spark = rise(glint, gold, 10)
const paper = breeze(ribbon, '#ef533c', 12)
const scenes = {
  'new-year': (win, emit) => fireworks(false, win, emit),
  spring: scatter(14, rise(lantern, gold, 24, glow), spark, spark),
  labour: scatter(14, breeze(gear, 'light-dark(#4f7796, #a1d6fc)', 16), rise(wheat, gold, 18), paper),
  national: (win, emit) => fireworks(true, win, emit),
  christmas: scatter(26, breeze(flake, ice, 15), breeze(dot, ice, 5), breeze(dot, ice, 4)),
  eve: scatter(16, rise(redLamp, gold, 22, glow), paper, spark),
  lantern: scatter(14, rise(redLamp, gold, 25, glow), fireflies),
  qingming: scatter(10, rain, rain, breeze(leaf, jade, 13, .4)),
  'dragon-boat': scatter(10, landing),
  qixi: scatter(30, bridge),
  'mid-autumn': scatter(14, fireflies),
  chongyang: scatter(12, breeze(chrysanthemum, gold, 18), breeze(petal, '#e49832', 10)),
}

export function mountMotion(container, id) {
  const doc = container.ownerDocument
  const win = doc.defaultView
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)')
  const particles = new Map()
  let disposed = false
  const enabled = () => !disposed && Object.hasOwn(scenes, id) && !reduced?.matches && typeof container.animate === 'function'
  function emit({ shape, color, size, x, y, css = '' }, frames, from, to) {
    const node = doc.createElement('span')
    node.style.cssText = `position:absolute;pointer-events:none;opacity:0;left:${x}%;top:${y}%;translate:-50% -50%;
      color:${color};width:${size}px;height:${size}px;${css}`
    if (shape) node.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" style="display:block">${shape}</svg>`
    container.append(node)
    // Unspecified interior offsets are interpolated between their neighbours.
    frames[0].offset = 0
    frames.at(-1).offset = 1
    for (const f of frames) if (f.offset !== undefined) f.offset = from + (to - from) * f.offset
    const animation = node.animate(frames, { duration: roundMs, iterations: 3 })
    particles.set(animation, node)
    animation.onfinish = () => {
      node.remove()
      particles.delete(animation)
      if (!particles.size) stop()
    }
    if (doc.hidden) animation.pause()
  }
  function visibility() {
    for (const animation of particles.keys()) {
      if (animation.playState === 'finished') continue
      if (doc.hidden) animation.pause()
      else if (animation.playState === 'paused') animation.play()
    }
  }
  function stop() {
    reduced?.removeEventListener?.('change', stop)
    doc.removeEventListener('visibilitychange', visibility)
    for (const [animation, node] of particles) {
      animation.cancel()
      node.remove()
    }
    particles.clear()
  }
  return {
    enabled,
    intro() {
      stop()
      if (!enabled()) return
      reduced?.addEventListener?.('change', stop)
      doc.addEventListener('visibilitychange', visibility)
      scenes[id](win, emit)
    },
    dispose() {
      disposed = true
      stop()
    },
  }
}
