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

export function pluginsIcon() {
  const piece = path('M5 5h4a2.5 2.5 0 1 1 5 0h3a2 2 0 0 1 2 2v3a2.5 2.5 0 1 1 0 5v4a2 2 0 0 1-2 2h-3a2.5 2.5 0 1 0-5 0H5a2 2 0 0 1-2-2v-4a2.5 2.5 0 1 0 0-5V7a2 2 0 0 1 2-2Z')
  const node = svg(piece)
  return {
    node,
    play: () => [node.animate([
      { transform: 'none' },
      { transform: 'translate(2px, -2px) rotate(20deg) scale(.88)', offset: .36 },
      { transform: 'rotate(-5deg) scale(1.09)', offset: .72 },
      { transform: 'none' },
    ], { duration: 480, easing: 'ease-in-out' })],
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

function githubIcon() {
  const trunk = path('M6 8v8M9 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0m0 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0')
  const branch = path('M6 14c0-6 12-1 12-6', { 'stroke-dasharray': 20 })
  const commit = path('M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0', { style: { transformOrigin: '18px 5px' } })
  return {
    node: svg(trunk, branch, commit),
    play: () => [
      branch.animate({ strokeDashoffset: [20, 0] }, { duration: 380, easing: 'ease-in-out' }),
      commit.animate({ transform: ['scale(0)', 'scale(1.3)', 'scale(1)'] },
        { duration: 300, delay: 290, fill: 'backwards', easing: 'ease-out' }),
    ],
  }
}

export function pageIcon(owner, id, iconPath, icon) {
  if (owner === 'flowx-agent' && id === 'agent') return agentIcon()
  if (owner === 'flowx-apps' && id === 'apps') return appsIcon()
  if (owner === 'flowx-city-weather' && id === 'city-weather' && iconPath) return weatherIcon(iconPath)
  if (owner === 'flowx-rss' && id === 'rss') return rssIcon()
  if (owner === 'flowx-github' && id === 'github') return githubIcon()
  return { node: iconPath ? navIcon(iconPath) : icon }
}
