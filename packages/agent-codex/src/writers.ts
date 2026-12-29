import type { Connection, Payload } from './rpc.ts'

const inactiveMs = 3 * 60 * 60_000
const viewExpiry = 150_000
const maxInactive = 10

interface Writer {
  rpc: Connection
  model: string
  modelProvider: string
  plan: boolean
  turnId: string
  unhold(): void
  views: Map<string, number>
  inactiveSince: number
}

// A persistent thread is still closing after unsubscribe succeeds. Don't
// resume it with a new turn's permissions and MCP endpoint until it is gone.
export async function unload(rpc: Connection, threadId: string) {
  const closed = Promise.withResolvers<void>()
  const off = rpc.listen(threadId, event => {
    if (event.method === 'thread/closed') closed.resolve()
    if (event.id != null) rpc.unsupported(event.id)
  }, () => closed.resolve())
  const failure = new Error('Codex 未释放会话，请重试')
  let timer: NodeJS.Timeout | undefined
  try {
    const result = await rpc.call('thread/unsubscribe', { threadId }, 2500)
    if (result.status === 'notLoaded') return
    if (result.status !== 'unsubscribed') throw failure
    timer = setTimeout(() => closed.reject(failure), 2500)
    await closed.promise
  } catch {
    rpc.retire(failure)
    throw failure
  } finally {
    clearTimeout(timer)
    off()
  }
}

export function projectWriters() {
  const held = new Map<string, Writer>()
  const closing = new Map<string, Promise<void>>()
  const watching = new WeakSet<Connection>()
  let timer: NodeJS.Timeout | undefined

  function release(id: string): Promise<void> {
    const entry = held.get(id)
    if (!entry) return closing.get(id) ?? Promise.resolve()
    held.delete(id)
    const result = unload(entry.rpc, id).finally(() => {
      entry.unhold()
      closing.delete(id)
    })
    closing.set(id, result)
    return result
  }

  // Match the desktop client's inactive conversation limit and TTL. A
  // vanished window eventually stops protecting its last selected thread.
  function schedule() {
    clearTimeout(timer)
    const now = Date.now()
    let next = Infinity
    const inactive: [string, Writer][] = []
    for (const [id, entry] of held) {
      for (const [key, expires] of entry.views) {
        if (expires <= now) entry.views.delete(key)
        else next = Math.min(next, expires)
      }
      if (!entry.views.size) inactive.push([id, entry])
    }
    inactive.sort((a, b) => a[1].inactiveSince - b[1].inactiveSince)
    inactive.forEach(([id, entry], index) => {
      const end = entry.inactiveSince + inactiveMs
      if (end <= now || index < inactive.length - maxInactive) void release(id).catch(() => {})
      else next = Math.min(next, end)
    })
    if (Number.isFinite(next)) timer = setTimeout(schedule, next - now).unref()
  }

  function retain(rpc: Connection, result: Payload, turnId: string) {
    const id = result.thread.id
    if (!rpc.reusable || held.has(id)) return
    if (!watching.has(rpc)) {
      watching.add(rpc)
      void rpc.ended.then(() => {
        for (const [id, entry] of held) {
          if (entry.rpc !== rpc) continue
          entry.unhold()
          held.delete(id)
        }
        schedule()
      })
    }
    held.set(id, { rpc, turnId, model: result.model, modelProvider: result.modelProvider,
      plan: result.collaborationMode?.mode === 'plan', unhold: rpc.hold(), views: new Map(), inactiveSince: Date.now() })
    schedule()
  }

  function view(id: string, key: string, visible: boolean) {
    const entry = held.get(id)
    if (!entry) return
    if (visible) entry.views.set(key, Date.now() + viewExpiry)
    else if (!entry.views.delete(key)) return
    entry.inactiveSince = Date.now()
    schedule()
  }

  return { retain, release, view, get: (id: string) => held.get(id), closing: (id: string) => closing.get(id) }
}

export type ProjectWriters = ReturnType<typeof projectWriters>
