export function stable(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
}

export function compare(a: string, b: string) {
  const x = a.split('.').map(BigInt), y = b.split('.').map(BigInt)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1
  return 0
}

export function newer(a?: string, b?: string) {
  return !a ? b : !b || compare(a, b) >= 0 ? a : b
}

type Release = { tag_name: string, body: string | null, draft: boolean, prerelease: boolean }
export function releasePage(items: Release[], marker: string) {
  let latest: { version: string, notes: string } | undefined
  let floor: string | undefined
  for (const item of items) {
    const version = item.tag_name?.slice(1)
    if (item.draft || item.prerelease || !item.tag_name?.startsWith('v') || !stable(version)) continue
    const notes = item.body || ''
    if (!latest || compare(version, latest.version) > 0) latest = { version, notes }
    if (notes.split('\n').some(line => line.trim() === marker)) floor = newer(floor, version)
  }
  return { latest, floor }
}
