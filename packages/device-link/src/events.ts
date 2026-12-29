import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { SseStream } from '@flowx/server'

interface Channel {
  owner: string
  path: string
  poll(response: ServerResponse): void
  dispose(): void
}

// Quick Tunnels don't carry SSE. Keep the underlying subscription alive between
// requests so that updates sent while the browser fetches the next batch survive.
export class EventPolls {
  private channels = new Map<string, Channel>()

  resume(id: string, owner: string, path: string, response: ServerResponse) {
    const channel = this.channels.get(id)
    if (!channel || channel.owner !== owner || channel.path !== path) {
      response.writeHead(410).end()
      return
    }
    channel.poll(response)
  }

  open(owner: string, path: string, response: ServerResponse): SseStream {
    const id = randomUUID()
    const listeners: Array<() => void> = []
    const events: Array<[string, string]> = []
    let size = 0
    let closed = false
    let waiting: ServerResponse | undefined
    let timer: NodeJS.Timeout
    const close = () => {
      closed = true
      for (const listener of listeners.splice(0)) {
        try { listener() } catch { /* best effort, as for SSE */ }
      }
    }
    const dispose = () => {
      this.channels.delete(id)
      clearTimeout(timer)
      waiting?.end()
      waiting = undefined
      close()
    }
    function flush() {
      if (!waiting) return
      clearTimeout(timer)
      waiting.end(JSON.stringify({ id, events, closed }))
      waiting = undefined
      events.length = size = 0
      if (closed) dispose()
      else timer = setTimeout(dispose, 30_000).unref()
    }
    function poll(res: ServerResponse) {
      if (waiting) {
        res.writeHead(409).end()
        return
      }
      clearTimeout(timer)
      waiting = res
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.once('close', () => { if (waiting === res) dispose() })
      if (events.length || closed) flush()
      else timer = setTimeout(flush, 12_000).unref()
    }
    this.channels.set(id, { owner, path, poll, dispose })
    poll(response)
    return {
      get closed() { return closed },
      send(event, data) {
        if (closed) return
        const payload = JSON.stringify(data) ?? 'null'
        size += payload.length
        if (events.length >= 256 || (events.length && size > 2_000_000)) {
          // Reconnect with a fresh snapshot instead of accumulating a stale backlog.
          dispose()
          return
        }
        events.push([event, payload])
        if (waiting && events.length === 1) queueMicrotask(flush)
      },
      comment() {},
      close() { close(); flush() },
      onClose(listener) { if (closed) listener(); else listeners.push(listener) },
    }
  }

  close(owner?: string) {
    for (const channel of this.channels.values()) {
      if (owner === undefined || channel.owner === owner) channel.dispose()
    }
  }
}
