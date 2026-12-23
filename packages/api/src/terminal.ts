import { homedir, hostname, userInfo } from 'node:os'
import { basename, resolve } from 'node:path'
import type { Context } from '@flowx/kernel'
import type { JournalEvent } from '@flowx/runtime'
import { HttpResult, openSse, type SseStream } from '@flowx/server'

interface OutputChunk {
  runId: string
  callIndex: number
  attempt: number
  stream: 'stdout' | 'stderr'
  chunk: string
}

// Display metadata belongs to the local run view, not to the node output
// or the journal. Never send a full host path just to label a terminal.
export function terminalPrompts(events: readonly JournalEvent[]) {
  const starts = events.filter(event => event.type === 'step/started' && event.data.node === 'bash')
  if (!starts.length) return
  let identity: string, home: string, base: string
  try {
    identity = userInfo().username + '@' + hostname().split('.')[0]
    home = homedir()
    base = process.cwd()
  } catch {
    // An unavailable OS account or working directory must not hide the run.
    return
  }
  const prompts: Record<number, string> = {}
  for (const { data } of starts) {
    const cwd = (data.input as { cwd?: string } | undefined)?.cwd
    const path = typeof cwd === 'string' ? resolve(base, cwd) : base
    const folder = path === home ? '~' : basename(path) || path
    prompts[Number(data.callIndex)] = identity + ' ' + folder + ' %'
  }
  return prompts
}

// Keep a short ordered tail so a late subscriber sees output printed before
// the first run detail request. The full result belongs to step/completed.
function terminal(runId: string, callIndex: number, attempt: number) {
  const clients = new Set<SseStream>()
  const chunks: Pick<OutputChunk, 'stream' | 'chunk'>[] = []
  const snapshot = { runId, callIndex, attempt, chunks }
  let size = 0
  let timer: NodeJS.Timeout | undefined
  function flush() {
    timer = undefined
    for (const client of clients) client.send('terminal', snapshot)
  }
  return {
    subscribe(client: SseStream) {
      clients.add(client)
      client.onClose(() => clients.delete(client))
      client.send('terminal', snapshot)
    },
    append(output: OutputChunk) {
      if (output.callIndex !== callIndex || output.attempt !== attempt) return
      const { stream, chunk } = output
      const last = chunks.at(-1)
      if (last?.stream === stream) last.chunk += chunk
      else chunks.push({ stream, chunk })
      size += chunk.length
      while (chunks.length > 64 || size > 8192) {
        const first = chunks[0]!
        if (chunks.length <= 64 && first.chunk.length > size - 8192) {
          first.chunk = first.chunk.slice(size - 8192)
          size = 8192
        } else {
          size -= chunks.shift()!.chunk.length
        }
      }
      if (clients.size && !timer) timer = setTimeout(flush, 80)
    },
    close() {
      if (timer) {
        clearTimeout(timer)
        flush()
      }
      for (const client of clients) {
        client.send('end', {})
        client.close()
      }
    },
  }
}

export function registerTerminals(ctx: Context) {
  const active = new Map<string, ReturnType<typeof terminal>>()
  ctx.on('flowx/run-event', payload => {
    const { runId, event } = payload as { runId: string; event: JournalEvent }
    // There is only one in-flight call. Its next journal entry settles it,
    // including cancellation, interruption and retry.
    active.get(runId)?.close()
    active.delete(runId)
    if (event.type === 'step/started' && event.data.node === 'bash') {
      active.set(runId, terminal(runId, Number(event.data.callIndex), Number(event.data.attempt)))
    }
  })
  ctx.on('flowx/terminal-output', payload => {
    const output = payload as OutputChunk
    active.get(output.runId)?.append(output)
  })
  ctx.server.route('GET', '/api/runs/:runId/terminal', request => {
    const current = active.get(request.params.runId ?? '')
    if (!current) return new HttpResult(undefined, { status: 204 })
    current.subscribe(openSse(request))
  })
  ctx.effect(() => () => {
    for (const current of active.values()) current.close()
    active.clear()
  })
}
