import { chest } from './chest.js'
import { clamp, flare, glow, line, random, smooth, tau } from './light.js'

const palette = ['#ffbc64', '#75ecff', '#baa0ff', '#ff9072', '#90ffd6']
const glyphs = {
  graph: 'M3 3h7v7H3zM14 14h7v7h-7zM6.5 10v5q0 2.5 2.5 2.5h5',
  apps: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  agent: 'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4',
  plugins: 'M8 3v4m8-4v4M5 7h14v3a7 7 0 0 1-14 0zM12 17v4',
  plus: 'M12 4v16M4 12h16',
  import: 'M3 14v6h18v-6M12 15V3M7 8l5-5 5 5',
  play: 'M6 3l14 9-14 9z',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1.2 7M12 7v5l4 2',
  zoom: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5M8 12h8',
  settings: 'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  theme: 'M3 4h18v13H3zM8 21h8m-4-4v4',
}

function example(w, h) {
  const left = -w / 2, top = -h / 2, sidebar = Math.min(w * .26, 355)
  const items = []
  function add(kind, x, y, width, height) {
    items.push({ kind, x: left + x, y: top + y, width, height })
  }
  add('brand', 75, 45, 96, 38)
  add('theme', sidebar - 36, 45, 36, 36)
  for (const [i, kind] of ['graph','agent','apps','plugins'].entries()) add(kind, 40 + i * 59, 106, 48, 50)
  for (let i = 0; i < 3; i++) add('row', sidebar / 2, 218 + 70 * i, sidebar - 42, 58)
  add('settings', 67, h - 45, 93, 36)
  add('history', w - 218, 45, 112, 44)
  add('play', w - 84, 45, 118, 44)
  add('zoom', w / 2 + sidebar / 2, h - 52, 258, 51)
  for (let i = 0; i < 3; i++) {
    add('node', sidebar + (w - sidebar) * (i + .5) / 3, h / 2, (w - sidebar) * .23, 134)
  }
  return { items, split: left + sidebar, bar: top + 90, sample: true }
}

// Take a geometry-only snapshot. The real views keep their layout, event
// handlers and ownership. No user labels, inputs or workflow data are copied.
export function destinations(w, h, root) {
  const viewport = root?.getBoundingClientRect()
  if (!viewport?.width || !viewport.height) return example(w, h)
  const items = []
  const rect = el => {
    const r = el.getBoundingClientRect()
    const width = r.width * w / viewport.width, height = r.height * h / viewport.height
    const x = (r.left - viewport.left) * w / viewport.width + (width - w) / 2
    const y = (r.top - viewport.top) * h / viewport.height + (height - h) / 2
    return { x, y, width, height }
  }
  const main = root.querySelector('.fx-shell-main')
  if (!main) return example(w, h)
  const panel = rect(main)
  const split = panel.x - panel.width / 2
  function collect(selector, kind, limit = 1) {
    for (const el of root.querySelectorAll(selector)) {
      const area = rect(el)
      if (area.width < 8 || area.height < 8 || Math.abs(area.x) >= w / 2 || Math.abs(area.y) >= h / 2) continue
      if (kind === 'node' && area.x < split) continue
      const nav = el.getAttribute('data-nav')
      items.push({ ...area, kind: kind || (Object.hasOwn(glyphs, nav) ? nav : 'graph') })
      if (!--limit) break
    }
  }
  collect('.fx-nav-brand', 'brand')
  collect('.fx-theme-picker', 'theme')
  collect('.fx-nav-item', null, 6)
  collect('.fx-open-settings', 'settings')
  collect('[data-action="new-workflow"]', 'plus')
  collect('[data-action="import-workflow"]', 'import')
  collect('.fx-workflow-row,.fx-side-row:not(.fx-open-settings)', 'row', 4)
  collect('[data-action="toggle-runpanel"]', 'history')
  collect('[data-action="run"]', 'play')
  collect('.fx-zoom-bar', 'zoom')
  collect('.fx-node', 'node', 5)
  collect('.fx-empty-icon', 'graph')
  if (items.length < 4) return example(w, h)
  const header = main.querySelector('.fx-topbar') || root.querySelector('.fx-brand-row')
  const edge = header && rect(header)
  return { items, split, bar: edge ? edge.y + edge.height / 2 : -h / 2 }
}

function arrange(items, w, h) {
  const outer = Math.ceil(items.length * .6)
  // Route the higher destinations over the outside of the fan so the two
  // rows can open out without having to travel through each other.
  const byHeight = items.toSorted((a, b) => a.y - b.y)
  const leftToRight = (a, b) => a.x - b.x
  const rings = [...byHeight.slice(0, outer).sort(leftToRight), ...byHeight.slice(outer).sort(leftToRight)]
  return rings.map((item, index) => {
    const far = index < outer
    const slot = far ? index : index - outer
    const count = far ? outer : items.length - outer
    const angle = ((slot + .5) / count - .5) * (far ? 3.14 : 2.75)
    const x = Math.sin(angle) * Math.min(w, 1960) * (far ? .434 : .31)
    const y = 114 - Math.cos(angle) * (far ? 479 : 307) - (Math.min(440, h - 1000) * .19)
    const color = palette[(index * 3 + slot % 2) % palette.length]
    return { ...item, index, color, x1: x, y1: y, depth: far ? -156 : 80, widthLimit: w / 2,
      clearance: clamp((h / 2 + item.y - 30) / 220),
      launch: .226 + (index * 7 % 13) * .009, land: .79 + (index * 5 % 13) * .012 }
  })
}

// The two flights share a near-stationary apex. Perspective is evaluated
// at each sampled time, so the trail follows the same path at any frame rate.
function flight(item, time) {
  const { x, y, x1, y1, depth, index, launch, land } = item
  const a = clamp((time - launch) / (.55 - launch))
  const b = smooth(.523 + (index % 4) * .012, land, time)
  const e = 1 - (1 - a) ** 2.3
  const lift = (4 * a * (1 - a)) ** 1.6
  const curve = 4 * b * (1 - b)
  const z = depth * e * (1 - b) + 195 * lift + (46 + 82 * item.clearance) * curve
  const lens = 1700 / (1700 - z)
  const edge = x / item.widthLimit
  const swing = Math.sin(index * 4) * (1 - edge * edge) * 74 - edge * 46
  const px = x1 * e * e * (1 - b) + x * b + Math.sin(index * 4) * lift * 40 + curve * swing
  const py = (147 + (y1 - 147) * e - lift * 51) * (1 - b) + y * b - curve * 57 * item.clearance
  return { x: px * lens, y: py * lens, lens, a, b }
}

function ribbon(g, item, time, point) {
  const { color, launch } = item
  const amount = smooth(launch, launch + .05, time) * (1 - smooth(item.land - .06, item.land + .055, time))
  if (!amount) return
  g.save()
  g.globalCompositeOperation = 'lighter'
  const tail = []
  for (let i = 0; i <= 25; i++) {
    const p = flight(item, Math.max(launch, time - .215 * i / 25))
    tail.push([p.x, p.y])
  }
  const [x, y] = tail.at(-1)
  const light = g.createLinearGradient(x, y, point.x, point.y)
  light.addColorStop(0, color + '00')
  light.addColorStop(.56, color + '83')
  light.addColorStop(1, '#fff6dd')
  for (const [width, alpha] of [[19,.052], [7,.13], [1.7,.9]]) {
    g.globalAlpha = alpha * amount
    line(g, tail, light, width)
  }
  g.fillStyle = color
  for (const [i, [px, py]] of tail.entries()) {
    const r = i / 25
    g.globalAlpha = (1 - r) * amount
    const size = 1.2 + Math.sin(i * 4) ** 2 * 2.3
    g.fillRect(px + Math.sin(i * 312) * 28 * r, py + Math.cos(i * 99) * 32 * r, size, size)
  }
  g.restore()
}

function tile(g, item, p, time) {
  const { kind, color, index, land } = item
  const { a, b } = p
  const align = smooth(.42, 1, b)
  const spin = (1 - b) * (1 - a) ** 2
  const tilt = (1 - b) * (.24 * Math.sin(index * 1.8 + time * 4) + spin * 1.1)
  const pitch = Math.cos(index * 19) * (1 - b) * .42 + spin * 1.36
  const yaw = (1 - b) * (spin * 2.5 + Math.sin(index * 2.5) * .53)
  const scale = p.lens * smooth(0, .29, a)
  const w = (kind === 'brand' || kind === 'row' || kind === 'node' ? 119 : 80) * (1 - align) + item.width * align
  const h = 77 * (1 - align) + item.height * align
  g.save()
  g.translate(p.x, p.y)
  g.scale(scale, scale)
  g.rotate(tilt)
  g.transform(Math.cos(yaw), Math.sin(yaw) * Math.sin(pitch), 0, Math.cos(pitch), 0, 0)
  const r = Math.min(h / 3, w / 3, 16)
  const pulse = Math.exp(-((time - land) ** 2) / .0009)
  g.globalAlpha = .21 + pulse * .25
  glow(g, 0, 0, 88 + 62 * pulse, color)
  g.globalAlpha = 1
  const face = g.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2)
  face.addColorStop(0, color + '88')
  face.addColorStop(.28, '#20334bf8')
  face.addColorStop(.78, '#0c1528fd')
  face.addColorStop(1, color + '57')
  for (const depth of [1, 0]) {
    const thickness = (1 - align) * depth * 7
    g.beginPath()
    g.roundRect(-w / 2 - thickness * Math.sin(yaw), -h / 2 + thickness, w, h, r)
    g.fillStyle = depth ? '#131c2e' : face
    g.fill()
    g.strokeStyle = depth ? color + '88' : color
    g.lineWidth = depth ? 1.5 : 1 + 2 * (1 - align)
    g.stroke()
  }
  g.fillStyle = '#f7faff'
  if (kind === 'brand') {
    g.textAlign = 'center'
    g.font = '620 ' + Math.min(h * .59, w / 3.38) + 'px system-ui'
    g.textBaseline = 'middle'
    g.fillText('Flowx', 0, 0)
  } else {
    const card = kind === 'row' || kind === 'node'
    const size = Math.min(h, w) * (card ? .44 : .55)
    if (card) {
      g.fillStyle = color
      g.fillRect(-w * .04, -h * .13, w * .41, 3.5)
      g.fillStyle = '#e8f3ff99'
      g.fillRect(-w * .04, h * .07, w * .28, 3)
      g.translate(-w * .27, 0)
    } else if (w > h * 1.7) {
      // Leave room for labels as the wide toolbar buttons settle into place.
      const left = -w / 2 + h * .5
      g.fillStyle = '#e8f3ff99'
      g.fillRect(left + h * .42, -1.6, Math.min(w - h * 1.3, h * 1.26) * align, 3.2)
      g.translate(left * align, 0)
    }
    g.scale(size / 24, size / 24)
    g.translate(-12, -12)
    g.strokeStyle = '#fff9f0'
    g.lineWidth = 1.8
    g.lineJoin = g.lineCap = 'round'
    const icon = new Path2D(glyphs[kind] || glyphs.graph)
    if (kind === 'play') g.fill(icon)
    else g.stroke(icon)
  }
  g.restore()
}

function desk(g, t, layout, w, h) {
  const { split, bar } = layout
  const progress = smooth(.62, .93, t)
  if (!progress) return
  g.save()
  g.globalAlpha = progress
  g.fillStyle = '#22315167'
  g.fillRect(-w / 2, -h / 2, split + w / 2, h)
  line(g, [[split, -h / 2], [split, h / 2]], '#8daed55e')
  line(g, [[split, bar],[w / 2, bar]], '#8daed55e')
  g.fillStyle = '#83beff45'
  for (let x = split + 14; x < w / 2; x += 28) {
    for (let y = bar + 14; y < h / 2; y += 28) g.fillRect(x, y, 1.7, 1.7)
  }
  if (layout.sample) {
    const nodes = layout.items.filter(item => item.kind === 'node')
    const link = smooth(.87, .985, t)
    for (let i = 1; i < nodes.length; i++) {
      const start = nodes[i - 1].x + nodes[i - 1].width / 2
      const end = nodes[i].x - nodes[i].width / 2
      g.globalAlpha = link
      line(g, [[start, 0], [start + (end - start) * link, 0]], '#9ad7ff', 2)
      for (const x of [start, end]) glow(g, x, 0, 15, '#9bdbff')
    }
  }
  g.restore()
}

export function assembly(live) {
  const body = chest()
  const rand = random(733)
  const dust = Array.from({ length: 380 }, () => [rand(), rand(), rand()])
  let layout, flights
  return {
    dispose: body.dispose,
    draw(g, t, w, h) {
      body.draw(g, t, w, h)
      if (t < .19) return
      if (!layout || layout.w !== w || layout.h !== h) {
        const root = live && document.getElementById('flowx-root')
        layout = { ...destinations(w, h, root || null), w, h }
        flights = arrange(layout.items, w, h)
      }
      desk(g, t, layout, w, h)
      const burst = smooth(.19, .36, t) * (1 - smooth(.63, .89, t))
      g.save()
      g.globalCompositeOperation = 'lighter'
      g.fillStyle = '#ffe2b0'
      for (const [age, speed, phase] of dust) {
        const f = (age + t * (speed + .25)) % 1
        const depth = Math.cos(phase * tau + t * 5)
        const x = Math.sin(phase * tau + t * 5) * (70 + 420 * f) * speed
        const y = 160 - f * (300 + 380 * speed)
        g.globalAlpha = burst * Math.sin(f * Math.PI) * (.54 + depth * .4)
        const d = .7 + speed ** 5 * 3.3
        g.fillRect(x, y, d, d)
        if (speed > .88) glow(g, x, y, d * 3, '#ff9b3379')
      }
      g.restore()
      if (burst) flare(g, 0, 152, 103 * burst, '#ffae56')
      const moving = flights.filter(i => t > i.launch).map(i => [i, flight(i, t)])
      for (const [item, p] of moving) ribbon(g, item, t, p)
      moving.sort((a, b) => a[1].lens - b[1].lens)
      for (const [item, p] of moving) tile(g, item, p, t)
    },
  }
}
