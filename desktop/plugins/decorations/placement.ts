type Rect = { x: number, y: number, width: number, height: number }

export function pieces(name: string) {
  if (name === 'spring') return ['spring-left', 'spring-right', 'spring-top']
  if (['christmas', 'national', 'labour', 'new-year'].includes(name)) return [name]
  throw Error('Unknown decoration view')
}

export function placement(piece: string, owner: Rect, screen: Rect): Rect | undefined {
  const above = owner.y - screen.y, left = owner.x - screen.x
  const edge = owner.x + owner.width, right = screen.x + screen.width - edge
  const middle = owner.x + Math.floor(owner.width / 2)
  let x, y, width, height
  if (piece === 'spring-left' || piece === 'spring-right') {
    width = Math.min(left + 4, right + 4, Math.floor(owner.height / 9), 52)
    if (width < 30) return
    height = Math.floor(width * 280 / 48)
    x = piece === 'spring-left' ? owner.x - width + 4 : edge - 4
    y = owner.y + Math.floor((owner.height - height) / 3)
  } else if (piece === 'spring-top') {
    height = Math.min(above + 12, 72)
    if (height < 36) return
    width = Math.floor(height * 240 / 72)
    x = middle - Math.floor(width / 2)
    y = owner.y - height + 12
  } else if (piece === 'christmas') {
    if (Math.max(above, right) < 20) return
    const inset = Math.max(32, Math.min(above, 80))
    width = height = Math.ceil(inset * 1.5)
    x = edge - Math.max(4, Math.min(above, inset))
    y = owner.y - inset
  } else if (above >= 30) {
    const [max, band] = piece === 'national' ? [472, 324] : piece === 'labour' ? [326, 372] : [360, 299]
    width = Math.min(max, owner.width - 24, Math.floor((above + 3) * 1536 / band))
    height = Math.floor(width * band / 1536)
    x = piece === 'national' ? middle - Math.floor(width / 2) : piece === 'labour' ? owner.x + 6 : edge - width - 18
    y = owner.y - height + 3
  } else {
    width = height = Math.min(Math.max(right, left) + 6, 76)
    if (width < 40) return
    x = right >= left ? edge - 6 : owner.x - width + 6
    y = owner.y + 8
  }
  if (width > screen.width || height > screen.height) return
  const px = Math.max(screen.x, Math.min(x, screen.x + screen.width - width))
  const py = Math.max(screen.y, Math.min(y, screen.y + screen.height - height))
  if (Math.abs(px - x) > width / 2 || Math.abs(py - y) > height * 2 / 3) return
  return { x: px, y: py, width, height }
}
