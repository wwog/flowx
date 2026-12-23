// Scene coordinates are relative to the subject, in a 1000-unit high frame.
export const tau = 2 * Math.PI
export const clamp = x => Math.max(0, Math.min(1, x))
export function smooth(a, b, t) {
  const k = clamp((t - a) / (b - a))
  return k * k * (3 - 2 * k)
}

export function random(seed) {
  return () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
}

export function layer(width, height, paint) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const g = canvas.getContext('2d')
  g.translate(width / 2, height / 2)
  paint(g)
  return canvas
}

export function glow(g, x, y, radius, color, aspect = 1) {
  g.save()
  g.translate(x, y)
  g.scale(1, aspect)
  const light = g.createRadialGradient(0, 0, 0, 0, 0, radius)
  light.addColorStop(0, color)
  light.addColorStop(1, color.slice(0, 7) + '00')
  g.fillStyle = light
  g.fillRect(-radius, -radius, 2 * radius, 2 * radius)
  g.restore()
}

export function flare(g, x, y, size, color) {
  g.save()
  g.globalCompositeOperation = 'lighter'
  glow(g, x, y, size, color + '55')
  glow(g, x, y, size * 2.6, color + '7a', .009)
  glow(g, x, y, size * .35, color)
  glow(g, x, y, size * .13, '#ffffff')
  g.restore()
}

export function line(g, points, color, width = 1) {
  g.beginPath()
  for (const [x, y] of points) g.lineTo(x, y)
  g.strokeStyle = color
  g.lineWidth = width
  g.stroke()
}
