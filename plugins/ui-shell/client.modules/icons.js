import { h } from '@flowx/client-modules/ui'

function path(d, attrs) {
  return h('path', { d, ...attrs })
}

function svg(...parts) {
  return h('svg', {
    viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': 'true',
    fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8,
    'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  }, parts)
}

export function navIcon(d) {
  return svg(path(d))
}

function agentIcon() {
  const bubble = path('M8 3h8a5 5 0 0 1 5 5v7a5 5 0 0 1-5 5H8l-5 2V8a5 5 0 0 1 5-5Z')
  const prompt = path('M8 9l3 3-3 3m5 0h3')
  const output = path('M8 10h8M8 14h5', { opacity: 0 })
  return {
    node: svg(bubble, prompt, output),
    play: () => [
      prompt.animate([
        { transform: 'none', opacity: 1 },
        { transform: 'translateY(-4px)', opacity: 0, offset: .32 },
        { transform: 'translateY(4px)', opacity: 0, offset: .62 },
        { transform: 'none', opacity: 1 },
      ], 600),
      output.animate([
        { transform: 'translateY(4px)', opacity: 0 },
        { transform: 'none', opacity: 1 },
        { transform: 'translateY(-4px)', opacity: 0 },
      ], { duration: 380, delay: 90 }),
    ],
  }
}

export function workflowIcon() {
  const link = 'V15a3 3 0 0 0 3 3H14'
  const nodes = path('M3 3h7v6H3zM14 15h7v6h-7z')
  // A round dash follows the same curve as the wire, from node to node.
  const pulse = path('M6.5 6' + link + 'H17.5', {
    opacity: 0, stroke: 'var(--fx-accent)', 'stroke-width': 5, 'stroke-dasharray': '0.1 32',
  })
  return {
    node: svg(nodes, path('M6.5 9' + link), pulse),
    play: () => [pulse.animate([
      { strokeDashoffset: '0', opacity: 0 },
      { strokeDashoffset: '-2', opacity: 1, offset: .16 },
      { strokeDashoffset: '-19.7', opacity: 1, offset: .84 },
      { strokeDashoffset: '-21.7', opacity: 0 },
    ], 620)],
  }
}

function appsIcon() {
  const tiles = ['M3 3', 'M14 3', 'M14 14', 'M3 14'].map(start =>
    path(start + 'h7v7h-7z', {
      fill: 'currentColor', 'fill-opacity': 0, style: { transformBox: 'fill-box', transformOrigin: 'center' },
    }))
  return {
    node: svg(tiles),
    play: () => tiles.map((tile, index) => tile.animate([
      { transform: 'scale(1)', fillOpacity: 0 },
      { transform: 'scale(.68)', fillOpacity: .9 },
      { transform: 'scale(1.18)', fillOpacity: .35 },
      { transform: 'scale(1)', fillOpacity: 0 },
    ], { duration: 340, delay: index * 70, easing: 'ease-in-out' })),
  }
}

function deviceLinkIcon() {
  const display = path('M9 16H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v1M8 16v4m-3 0h5', {
    style: { transformOrigin: '8px 20px' },
  })
  const phone = path('M14 9h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm2 9h2', {
    fill: 'currentColor', 'fill-opacity': 0, style: { transformOrigin: '17px 15px' },
  })
  // Send two pulses from the monitor into the phone, then light up its screen.
  const signals = [0, 1].map(() => path('M6 8C13 8 10 14 17 14', {
    opacity: 0, 'stroke-width': 3, 'stroke-dasharray': '1 24',
  }))
  return {
    node: svg(display, phone, signals),
    play: () => [
      display.animate([
        { transform: 'none' },
        { transform: 'scale(.85)', offset: .32 },
        { transform: 'scale(1.07)', offset: .64 },
        { transform: 'none' },
      ], { duration: 360, easing: 'ease-in-out' }),
      ...signals.map((signal, i) => signal.animate([
        { strokeDashoffset: '0', opacity: 0 },
        { strokeDashoffset: '-1', opacity: 1, offset: .14 },
        { strokeDashoffset: '-11', opacity: 1, offset: .85 },
        { strokeDashoffset: '-13', opacity: 0 },
      ], { duration: 360, delay: 150 + 115 * i })),
      phone.animate([
        { transform: 'none', fillOpacity: 0 },
        { transform: 'translateY(-1.8px) rotate(8deg)', fillOpacity: .5, offset: .35 },
        { transform: 'rotate(-5deg)', fillOpacity: .22, offset: .66 },
        { transform: 'none', fillOpacity: 0 },
      ], { duration: 410, delay: 440, easing: 'ease-in-out' }),
    ],
  }
}

export function pluginsIcon() {
  // Straight sides and curved sides share cubic segments. A zero-radius SVG
  // arc can truncate the square in WebKit before it draws the first corner.
  const square = [
    'M3 5H6C8 5 10 5 11.5 5S15 5 17 5H19Q19 5 19 5',
    'V7C19 9 19 11 19 12.5S19 16 19 18V21Q19 21 19 21',
    'H17C15 21 13 21 11.5 21S8 21 6 21H3Q3 21 3 21',
    'V18C3 16 3 14 3 12.5S3 9 3 7V5Q3 5 3 5Z',
  ].join('')
  // Round the corners during the initial pull, then pin them through release.
  const outline = (top, right, bottom, left) =>
    `M5 5${top}H17Q19 5 19 7${right}V19Q19 21 17 21${bottom}H5Q3 21 3 19${left}V7Q3 5 5 5Z`
  // Start with a broad bend before the pull concentrates at each midpoint.
  const bow = outline(
    'H6C8 5 9 3 11.5 3S15 5 17 5',
    'V7C19 9 21 10 21 12.5S19 16 19 18',
    'H17C15 21 14 22 11.5 22S8 21 6 21',
    'V18C3 16 2 15 2 12.5S3 9 3 7',
  )
  const stretch = outline(
    'H7C9.5 5 10 1 11.5 1S13.5 5 16 5',
    'V8C19 10.5 23 11 23 12.5S19 14.5 19 17',
    'H16C13.5 21 13 23 11.5 23S9.5 21 7 21',
    'V17C3 14.5 1 14 1 12.5S3 10.5 3 8',
  )
  // All four sides spring out together: the tabs extend as the sockets flatten.
  const puzzle = displacement => {
    const tab = 2.5 + displacement
    const socket = 2.5 - displacement
    return outline(
      `H9C9 ${5 - tab * .55} 10.1 ${5 - tab} 11.5 ${5 - tab}S14 ${5 - tab * .55} 14 5`,
      `V10C${19 + tab * .55} 10 ${19 + tab} 11.1 ${19 + tab} 12.5S${19 + tab * .55} 15 19 15`,
      `H14C14 ${21 - socket * .55} 12.9 ${21 - socket} 11.5 ${21 - socket}S9 ${21 - socket * .55} 9 21`,
      `V15C${3 + socket * .55} 15 ${3 + socket} 13.9 ${3 + socket} 12.5S${3 + socket * .55} 10 3 10`,
    )
  }
  const rest = puzzle(0)
  const piece = path(rest)
  const duration = 1320
  const frames = [
    { offset: 0, d: square, spline: '.32 0 .67 .54' },
    { offset: .19, d: bow, spline: '.33 .46 .68 1' },
    { offset: .38, d: stretch },
    { offset: .41, d: stretch },
    { offset: .51, d: puzzle(-2.35) },
    { offset: .61, d: puzzle(1.45) },
    { offset: .70, d: puzzle(-1) },
    { offset: .78, d: puzzle(.7) },
    { offset: .86, d: puzzle(-.44) },
    { offset: .93, d: puzzle(.26) },
    { offset: 1, d: rest },
  ]
  const morph = document.createElementNS(piece.namespaceURI, 'animate')
  morph.setAttribute('attributeName', 'd')
  morph.setAttribute('begin', 'indefinite')
  morph.setAttribute('dur', duration + 'ms')
  morph.setAttribute('calcMode', 'spline')
  morph.setAttribute('keyTimes', frames.map(frame => frame.offset).join(';'))
  morph.setAttribute('keySplines', frames.slice(0, -1).map(frame => frame.spline || '.42 0 .58 1').join(';'))
  morph.setAttribute('values', frames.map(frame => frame.d).join(';'))
  return {
    node: svg(piece),
    play() {
      piece.append(morph)
      morph.beginElement?.()
      return [{ cancel: () => morph.remove() }]
    },
  }
}

export function settingsIcon() {
  const node = navIcon('M10 3h4l.6 2.2 2 .9 2-1.1 2.3 3.5-1.7 1.7v3.6l1.7 1.7-2.3 3.5-2-1.1-2 .9L14 21h-4l-.6-2.2-2-.9-2 1.1-2.3-3.5 1.7-1.7v-3.6L3.1 8.5 5.4 5l2 1.1 2-.9ZM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0')
  return {
    node,
    play: () => [node.animate({ transform: ['rotate(0deg)', 'rotate(360deg)'] },
      { duration: 650, easing: 'cubic-bezier(.4, 0, .18, 1)' })],
  }
}

function weatherIcon(iconPath) {
  const sun = path(iconPath, { style: { transformOrigin: 'center' } })
  const cloud = path('M7 15a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 7a4 4 0 0 1 0 8Z', {
    opacity: 0, style: { transformOrigin: 'center' },
  })
  const rain = [8, 13, 18].map(x => path(`M${x} 18l-1.5 3`, { opacity: 0, stroke: 'var(--fx-blue)' }))
  return {
    node: svg(sun, cloud, rain),
    play: () => [
      sun.animate([
        { transform: 'none', opacity: 1 },
        { transform: 'translate(4px, -4px) scale(.48)', opacity: 0, offset: .23 },
        { transform: 'translate(-4px, 2px) scale(.48)', opacity: 0, offset: .67 },
        { transform: 'rotate(35deg) scale(1.07)', opacity: 1, stroke: 'var(--fx-accent)', offset: .88 },
        { transform: 'rotate(45deg)', opacity: 1 },
      ], 1050),
      cloud.animate([
        { transform: 'translateX(-5px) scale(.58)', opacity: 0 },
        { transform: 'translateX(-.75px)', opacity: 1, offset: .25 },
        { transform: 'translateX(.75px)', opacity: 1, offset: .75 },
        { transform: 'translateX(5px) scale(.58)', opacity: 0 },
      ], { duration: 740, delay: 70 }),
      ...rain.map((drop, i) => drop.animate([
        { transform: 'translate(1px, -3px)', opacity: 0 },
        { transform: 'none', opacity: 1, offset: .4 },
        { transform: 'translate(-1px, 2px)', opacity: 0 },
      ], { duration: 320, delay: 240 + i * 70 })),
    ],
  }
}

function rssIcon() {
  const dot = path('M6 18a1 1 0 1 1-2 0 1 1 0 1 1 2 0', { style: { transformOrigin: '5px 18px' } })
  const waves = [9, 15].map(r => path(`M4 ${20 - r}a${r} ${r} 0 0 1 ${r} ${r}`, {
    style: { transformOrigin: '4px 20px' },
  }))
  return {
    node: svg(dot, waves),
    play: () => [
      dot.animate({ transform: ['none', 'scale(1.55)', 'none'] }, 300),
      ...waves.map((wave, i) => wave.animate([
        { transform: i ? 'scale(.68)' : 'scale(.35)', opacity: 0 },
        { transform: 'scale(1.08)', opacity: 1, offset: .75 },
        { transform: 'scale(1)', opacity: 1 },
      ], { duration: 430, delay: 65 + i * 115, fill: 'backwards', easing: 'ease-out' })),
    ],
  }
}

function packageIcon() {
  const base = { transformOrigin: '12px 22px' }
  const box = path('M3 7v10l9 5 9-5V7l-9 5-9-5M12 12v10', { style: base })
  const seal = path('M3 7l9-5 9 5M7.5 4.5l9 5v4', { style: base })
  const flaps = path('M4.8 10 1.3 4 8.5 8 12 14 15.5 8 22.7 4 19.2 10', {
    opacity: 0, style: { transformOrigin: '12px 14px' },
  })
  const parcel = path('M12 0l4 2.25-4 2.25-4-2.25ZM7.6 3.2l3.9 2.2V10L7.6 7.8ZM16.4 3.2l-3.9 2.2V10l3.9-2.2Z', {
    fill: 'var(--fx-accent)', stroke: 'none', opacity: 0, style: { transformOrigin: '12px 5px' },
  })
  // Reverse the opening sequence so the parcel settles before the flaps close.
  const timing = { duration: 440, iterations: 2, direction: 'alternate' }
  return {
    node: svg(parcel, box, seal, flaps),
    play: () => [
      box.animate([
        { transform: 'none', easing: 'ease-out' },
        { transform: 'scale(.8)', offset: .45 },
        { transform: 'scale(.8)' },
      ], timing),
      seal.animate([
        { transform: 'none', opacity: 1 },
        { transform: 'scale(.85)', opacity: 0, offset: .28 },
        { opacity: 0 },
      ], timing),
      flaps.animate([
        { transform: 'translateY(-1px) scaleX(.65)', opacity: 0, offset: .12, easing: 'ease-out' },
        { transform: 'none', opacity: 1, offset: .5 },
        { transform: 'none', opacity: 1 },
      ], timing),
      parcel.animate([
        { transform: 'translateY(6px) scale(.55)', opacity: 0, offset: .32, easing: 'ease-out' },
        { transform: 'none', opacity: 1, offset: .9 },
        { transform: 'none', opacity: 1 },
      ], timing),
    ],
  }
}

export function pageIcon(owner, id, iconPath, icon) {
  if (owner === 'flowx-agent' && id === 'agent') return agentIcon()
  if (owner === 'flowx-apps' && id === 'apps') return appsIcon()
  if (owner === 'flowx-device-link' && id === 'device-link') return deviceLinkIcon()
  if (owner === 'flowx-city-weather' && id === 'city-weather' && iconPath) return weatherIcon(iconPath)
  if (owner === 'flowx-rss' && id === 'rss') return rssIcon()
  if (owner === 'flowx-package-viewer' && id === 'package-viewer') return packageIcon()
  return { node: iconPath ? navIcon(iconPath) : icon }
}
