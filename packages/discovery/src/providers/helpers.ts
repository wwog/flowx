import { serialize } from '../privacy.ts'

export function id(value: unknown, key: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('Invalid or missing ' + key)
  return value
}

export function index(value: unknown, fallback = 0) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Expected a nonnegative integer')
  return value
}

export function fields(args: Record<string, unknown>, ...allowed: string[]) {
  const bad = Object.keys(args).find(k => !allowed.includes(k))
  if (bad !== undefined) throw new Error('Unsupported argument ' + bad)
}

export function page<T>(rows: T[], start: number, size: number) {
  return { total: rows.length, items: rows.slice(start, start + size),
    nextOffset: start + size < rows.length ? start + size : undefined }
}

export function preview(value: unknown, max = 1024) {
  if (value === undefined) return
  const text = serialize(value)
  return text.length <= max ? value : { truncated: true, preview: text.slice(0, max) }
}

// A partial page is not an answer. Show a small sample and the exact continuation.
export function runOutput(runId: string, value: unknown, max = 1024) {
  if (value === undefined) return
  const text = serialize(value)
  if (text.length <= max) return value
  return { truncated: true, preview: text.slice(0, 384),
    next: { id: 'action:run.inspect', args: { runId, outputOffset: 0 } } }
}
