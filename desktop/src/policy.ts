export function validId(label: unknown, page = false): label is string {
  return typeof label === 'string' && label.length <= 80 &&
    (page ? /^[a-z0-9][a-z0-9_.-]*$/i : /^[a-z0-9][a-z0-9_-]*$/i).test(label)
}

export function externalLink(base: string, href: string) {
  if (!URL.canParse(href)) return false
  const { origin, protocol } = new URL(href)
  return ['mailto:', 'tel:'].includes(protocol) || (['https:', 'http:'].includes(protocol) && origin !== base)
}

export function validSize(width: number, height: number) {
  return Number.isInteger(width) && width >= 360 && width <= 8192 &&
    Number.isInteger(height) && height >= 300 && height <= 8192
}

type Rect = { x: number, y: number, width: number, height: number }

export function reachable(frame: Rect, area: Rect) {
  const visible = Math.min(frame.x + frame.width, area.x + area.width) - Math.max(frame.x, area.x)
  return Number.isInteger(frame.x) && Number.isInteger(frame.y) &&
    visible >= 96 && frame.y >= area.y && frame.y + 32 <= area.y + area.height
}

export function readyOrigin(line: string) {
  const port = Number(/^FLOWX_READY http:\/\/127\.0\.0\.1:(\d+)$/.exec(line)?.[1])
  return port > 0 && port <= 65535 ? 'http://127.0.0.1:' + port : undefined
}

export function pageURL(url: string) {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
}
