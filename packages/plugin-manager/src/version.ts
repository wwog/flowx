// Market versions accept abbreviated numeric releases (1, 1.2) and SemVer.
function parse(value?: string) {
  const match = value?.match(/^v?(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/)
  if (!match) return
  const pre = match[4]?.split('.') ?? []
  if (pre.some(id => /^0\d+$/.test(id))) return
  return { release: [match[1], match[2] ?? '0', match[3] ?? '0'], pre }
}

function compare(a: string, b: string) {
  const numericA = /^\d+$/.test(a)
  const numericB = /^\d+$/.test(b)
  if (numericA !== numericB) return numericA ? -1 : 1
  if (numericA && a.length !== b.length) return a.length - b.length
  return a === b ? 0 : a < b ? -1 : 1
}

export function isNewer(candidate: string | undefined, current: string) {
  const a = parse(candidate)
  const b = parse(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    const diff = compare(a.release[i], b.release[i])
    if (diff) return diff > 0
  }
  if (!a.pre.length || !b.pre.length) return !a.pre.length && !!b.pre.length
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const diff = compare(a.pre[i], b.pre[i])
    if (diff) return diff > 0
  }
  return a.pre.length > b.pre.length
}
