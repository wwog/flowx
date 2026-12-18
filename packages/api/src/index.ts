import type { Context } from '@flowx/kernel'
import { FlowxError } from '@flowx/sdk'
import { HttpError, openSse, type FlowxRequest, type ServerService, type SseStream } from '@flowx/server'

function fail(error: unknown): never {
  if (error instanceof HttpError) throw error
  if (error instanceof FlowxError) {
    const notFound = new Set(['DEFINITION_NOT_FOUND', 'RUN_NOT_FOUND', 'WAIT_NOT_FOUND'])
    const conflict = new Set(['INVALID_STATE', 'WAIT_ALREADY_RESOLVED'])
    const status = notFound.has(error.code) ? 404 : conflict.has(error.code) ? 409 : 400
    throw new HttpError(status, error.code, error.message)
  }
  throw error
}

function objectBody(request: FlowxRequest, required = true): Record<string, unknown> {
  const body = request.body
  if (body === undefined && !required) return {}
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'BAD_REQUEST', 'request body must be a JSON object')
  }
  return body as Record<string, unknown>
}

export function apply(ctx: Context): void {
  const server: ServerService = ctx.server
  const workflows = ctx.workflows
  const definitions = ctx.definitions
  const activeStreams = new Set<SseStream>()
  ctx.effect(() => () => {
    for (const stream of activeStreams) stream.close()
    activeStreams.clear()
  })

  const add = (
    method: string,
    path: string,
    handler: (request: FlowxRequest) => unknown | Promise<unknown>,
  ): void => {
    server.route(method, path, async (request) => {
      try {
        return await handler(request)
      } catch (error) {
        fail(error)
      }
    })
  }

  add('GET', '/api/definitions', () => ({ definitions: definitions.list() }))

  add('GET', '/api/triggers', () => {
    const triggers = ctx.get<{ list(): unknown[] }>('triggers')
    return { triggers: triggers?.list() ?? [] }
  })

  // Server-Sent Events: a lightweight "something changed" notification.  The
  // full run snapshot is always fetched from the normal JSON API; clients
  // should also keep a polling fallback.  There is no replay (no Last-Event-ID
  // buffer): a reconnecting client fetches a fresh snapshot.
  add('GET', '/api/events', (request) => {
    const stream = openSse(request)
    activeStreams.add(stream)
    stream.send('hello', { now: new Date().toISOString() })
    const unsubscribe = ctx.on('flowx/run-event', (payload: unknown) => {
      const { runId, event } = payload as {
        runId: string
        event: { seq: number; ts: string; type: string; data?: Record<string, unknown> }
      }
      stream.send('run-event', {
        runId,
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        callIndex: event.data?.callIndex,
        node: event.data?.node,
      })
    })
    const heartbeat = setInterval(() => {
      if (stream.closed) return
      stream.comment('ping')
    }, 15000)
    heartbeat.unref?.()
    stream.onClose(() => {
      clearInterval(heartbeat)
      unsubscribe()
      activeStreams.delete(stream)
    })
    return undefined
  })

  add('POST', '/api/runs', async (request) => {
    const body = objectBody(request)
    if (typeof body.definitionId !== 'string' || body.definitionId.length === 0) {
      throw new HttpError(400, 'BAD_REQUEST', 'definitionId is required')
    }
    return workflows.start(body.definitionId, body.input, {
      trigger: { source: 'http' },
    })
  })

  add('GET', '/api/runs', async (request) => {
    const status = request.query.get('status') ?? undefined
    const definitionId = request.query.get('definitionId') ?? undefined
    return {
      runs: await workflows.list({
        status: status as never,
        definitionId,
      }),
    }
  })

  add('GET', '/api/runs/:runId', async (request) => {
    const runId = request.params.runId ?? ''
    const run = await workflows.get(runId)
    if (!run) throw new HttpError(404, 'RUN_NOT_FOUND', `run "${runId}" was not found`)
    return { run, events: await workflows.getEvents(runId) }
  })

  add('POST', '/api/runs/:runId/cancel', async (request) => {
    const body = objectBody(request, false)
    const reason = typeof body.reason === 'string' ? body.reason : undefined
    await workflows.cancel(request.params.runId ?? '', reason)
    return { ok: true }
  })

  add('POST', '/api/runs/:runId/retry', async (request) => {
    await workflows.retry(request.params.runId ?? '')
    return { ok: true }
  })

  add('GET', '/api/waits', async (request) => {
    const onlyOpen = request.query.get('onlyOpen') === '1'
    const runId = request.query.get('runId') ?? undefined
    return {
      waits: await workflows.listWaits({ onlyOpen, runId }),
    }
  })

  add('GET', '/api/waits/:waitId', async (request) => {
    const wait = await workflows.getWait(request.params.waitId ?? '')
    if (!wait) {
      throw new HttpError(404, 'WAIT_NOT_FOUND', `wait "${request.params.waitId}" was not found`)
    }
    return { wait }
  })

  add('POST', '/api/waits/:waitId/resume', async (request) => {
    const body = objectBody(request)
    if (!('payload' in body)) {
      throw new HttpError(400, 'BAD_REQUEST', 'payload is required')
    }
    return workflows.resume(request.params.waitId ?? '', body.payload)
  })
}

export const inject = ['server', 'workflows', 'definitions']
