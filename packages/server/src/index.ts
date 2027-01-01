import { once } from 'node:events'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { Context, Disposer } from '@flowx/kernel'

export interface FlowxRequest {
  method: string
  pathname: string
  url: URL
  params: Record<string, string>
  query: URLSearchParams
  headers: IncomingHttpHeaders
  body: unknown
  /** Transport options for an authenticated, additional listener. */
  listener?: SharedListener
  /** Available only to a streaming handler, after access checks. */
  stream?: AsyncIterable<Uint8Array>
  /** Raw response, available for SSE / streaming handlers. */
  response: ServerResponse
  /** Aborted when the client connection closes. */
  signal: AbortSignal
}

export interface HttpResultInit {
  status?: number
  headers?: Record<string, string>
}

export class HttpResult {
  status: number
  headers: Record<string, string>
  body: unknown

  constructor(body: unknown, init: HttpResultInit = {}) {
    this.body = body
    this.status = init.status ?? 200
    this.headers = { ...(init.headers ?? {}) }
  }

  static json(body: unknown, init: HttpResultInit = {}): HttpResult {
    return new HttpResult(JSON.stringify(body), {
      status: init.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...init.headers },
    })
  }

  static text(body: string, init: HttpResultInit = {}): HttpResult {
    return new HttpResult(body, {
      ...init,
      headers: { 'content-type': 'text/plain; charset=utf-8', ...(init.headers ?? {}) },
    })
  }

  static html(body: string, init: HttpResultInit = {}): HttpResult {
    return new HttpResult(body, {
      ...init,
      headers: { 'content-type': 'text/html; charset=utf-8', ...(init.headers ?? {}) },
    })
  }

  static redirect(location: string, status = 302): HttpResult {
    return new HttpResult(undefined, { status, headers: { location } })
  }
}

export class HttpError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

// Opening a directory can block indefinitely on macOS. All first-party
// directory readers share this budget with each other, leaving workers in
// libuv's default pool of four for DNS lookups and other host requests.
let reading = 0
const waiting = new Set<() => void>()
export async function directoryRead<T>(read: () => Promise<T>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (reading < 2) reading++
  else await new Promise<void>((resolve, reject) => {
    const resume = () => {
      waiting.delete(resume)
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      resolve()
    }
    const cancel = () => {
      waiting.delete(resume)
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      reject(signal?.reason ?? new HttpError(503, 'DIRECTORY_BUSY', '目录读取繁忙，请稍后再试'))
    }
    const timeout = setTimeout(cancel, 10000)
    waiting.add(resume)
    signal?.addEventListener('abort', cancel, { once: true })
  })
  try {
    signal?.throwIfAborted()
    return await read()
  } finally {
    const next = waiting.values().next().value
    if (next) next()
    else reading--
  }
}

export function objectBody(value: unknown, message = 'request body must be a JSON object', code = 'BAD_REQUEST') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, code, message)
  return value as Record<string, unknown>
}

export type RouteHandler = (request: FlowxRequest) => unknown | Promise<unknown>
export type AccessCheck = (request: FlowxRequest) => boolean | Promise<boolean>

export interface SseStream {
  readonly closed: boolean
  /** Write one named SSE event. Data is JSON-encoded. */
  send(event: string, data: unknown, id?: string): void
  comment(text: string): void
  close(): void
  onClose(listener: () => void): void
}

/**
 * Turn a GET route into a Server-Sent Events stream.  The calling route
 * handler returns undefined after calling this; the server notices the
 * response has already started and leaves the connection open.
 */
export function openSse(request: FlowxRequest): SseStream {
  if (request.listener?.openEvents) return request.listener.openEvents()
  const response = request.response
  if (response.headersSent) throw new Error('SSE headers were already sent for this response')
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  response.write(': connected\n\n')
  let closed = response.writableEnded || response.destroyed
  const listeners: Array<() => void> = []
  const markClosed = (): void => {
    if (closed) return
    closed = true
    for (const listener of listeners.splice(0)) {
      try {
        listener()
      } catch {
        // closing is best effort
      }
    }
  }
  response.once('close', markClosed)
  request.signal.addEventListener('abort', markClosed, { once: true })
  const write = (chunk: string): void => {
    if (closed || response.writableEnded) return
    try {
      response.write(chunk)
    } catch {
      markClosed()
    }
  }
  const stream: SseStream = {
    get closed() {
      return closed
    },
    send(event, data, id) {
      if (closed) return
      let payload: string
      try {
        payload = JSON.stringify(data)
      } catch (error) {
        payload = JSON.stringify({ error: `cannot serialize SSE data: ${String(error)}` })
      }
      if (payload === undefined) payload = 'null'
      let chunk = ''
      if (id !== undefined) chunk += `id: ${id}\n`
      chunk += `event: ${event}\ndata: ${payload}\n\n`
      write(chunk)
    },
    comment(text) {
      write(`: ${text.replaceAll('\n', ' ')}\n\n`)
    },
    close() {
      if (closed) return
      try {
        response.end()
      } catch {
        // ignore
      }
      markClosed()
    },
    onClose(listener) {
      if (closed) {
        listener()
      } else {
        listeners.push(listener)
      }
    },
  }
  return stream
}

// The plugin owns the broadcast route and heartbeat. Connections only
// subscribe to this stream, never directly to the kernel's event bus.
export function eventStream(ctx: Context, path: string, hello: () => unknown) {
  const streams = new Set<SseStream>()
  let heartbeat: NodeJS.Timeout
  ctx.server.route('GET', path, request => {
    const initial = hello()
    const stream = openSse(request)
    if (!streams.size) {
      heartbeat = setInterval(() => {
        for (const client of streams) client.comment('ping')
      }, 15_000).unref()
    }
    streams.add(stream)
    stream.onClose(() => {
      streams.delete(stream)
      if (!streams.size) clearInterval(heartbeat)
    })
    stream.send('hello', initial)
  })
  ctx.effect(() => () => {
    for (const stream of streams) stream.close()
  })
  return (event: string, data: unknown = {}) => {
    for (const stream of streams) stream.send(event, data)
  }
}

export interface ServerAddress {
  host: string
  port: number
  url: string
}

/** Stable identity shared by successive revisions of a hot plugin. */
export const routeGroup = Symbol('flowx.routeGroup')

export interface RouteOptions {
  [routeGroup]?: object
  /** Receive the raw request stream instead of a buffered body. The route must enforce its own size limit. */
  streamBody?: boolean
  /** Maximum size of a buffered request. Defaults to 24 MiB. */
  maxBodyBytes?: number
  /** Skip plugin access checks for endpoints that handle their own credentials. */
  public?: boolean
}

export interface SharedListener {
  /** Authenticated pairing lifetime, supplied by the listener, never by a request header. */
  device?: { id: string; signal: AbortSignal; expiresAt: number }
  origin: string
  heartbeat?: string
  openEvents?: () => SseStream
}

export interface ServerService {
  readonly host: string
  readonly port: number
  readonly ready: Promise<ServerAddress>
  /** Dispatch an authenticated request on an additional, exact-origin listener. */
  dispatch(request: IncomingMessage, response: ServerResponse, listener: SharedListener): Promise<void>
  route(method: string, path: string, handler: RouteHandler, options?: RouteOptions): Disposer
  /** Serve files from `directory` under a URL prefix (GET only). */
  static(prefix: string, directory: string): Disposer
  addAccessCheck(check: AccessCheck): Disposer
  address(): ServerAddress | undefined
  url(): string | undefined
  close(): Promise<void>
}

interface RouteRecord {
  order: number
  method: string
  pattern: string
  segments: string[]
  handler: RouteHandler
  streamBody: boolean
  maxBodyBytes: number
  public: boolean
}

const DEFAULT_BODY_BYTES = 24 * 1024 * 1024

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1)
  return pathname
}

function matchRoute({ segments }: RouteRecord, parts: string[]): Record<string, string> | undefined {
  const wildcard = segments.at(-1) === '*'
  const count = wildcard ? segments.length - 1 : segments.length
  if (wildcard ? parts.length < count : parts.length !== count) return
  const params: Record<string, string> = {}
  try {
    for (let i = 0; i < count; i++) {
      const segment = segments[i]!
      if (segment.startsWith(':')) params[segment.slice(1)] = decodeURIComponent(parts[i]!)
      else if (segment !== parts[i]) return
    }
    if (wildcard) params['*'] = decodeURIComponent(parts.slice(count).join('/'))
    return params
  } catch {
    // Invalid URL encoding never matches a parameter.
    return
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

export interface ServerPluginConfig {
  host?: string
  port?: number
  /** Try to keep the same browser origin when an ephemeral port is requested. */
  preferredPort?: number
  /** Browser origin when a reverse proxy fronts the local server. */
  publicOrigin?: string
}

export class FlowxHttpServer implements ServerService {
  readonly host: string
  readonly port: number
  private readonly binding = Promise.withResolvers<ServerAddress>()
  readonly ready = this.binding.promise

  private readonly ctx: Context
  private readonly publicOrigin?: URL
  private readonly preferredPort?: number
  private readonly server: Server
  private readonly routes: RouteRecord[] = []
  private readonly groupOrders = new WeakMap<object, number>()
  private nextOrder = 0
  private readonly accessChecks: AccessCheck[] = []
  private started = false
  private closed = false
  private listeningPort: number | undefined

  constructor(ctx: Context, config: ServerPluginConfig = {}) {
    this.ctx = ctx
    this.host = config.host ?? '127.0.0.1'
    this.port = config.port ?? 8787
    this.preferredPort = config.preferredPort
    if (config.publicOrigin) {
      this.publicOrigin = new URL(config.publicOrigin)
      if (this.publicOrigin.protocol !== 'http:' && this.publicOrigin.protocol !== 'https:') {
        throw new Error('flowx-server: publicOrigin must be an HTTP or HTTPS origin')
      }
    }
    // Binding may fail while the host is still preflighting plugins. The
    // original promise remains rejected for the host's eventual await.
    void this.ready.catch(() => {})
    this.server = createServer((request, response) => {
      void this.handle(request, response)
    })
  }

  route(
    method: string,
    path: string,
    handler: RouteHandler,
    options: RouteOptions = {},
  ): Disposer {
    const caller = this.ctx.kernel.applyingFiber('ctx.server.route')
    method = method.toUpperCase()
    const pattern = normalizePath(path.startsWith('/') ? path : '/' + path)
    if (this.routes.some(route => route.method === method && route.pattern === pattern)) {
      throw new Error(`HTTP route ${method} ${pattern} is already registered`)
    }
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_BODY_BYTES
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0) throw new Error('Invalid maxBodyBytes')
    const group = options[routeGroup]
    const order = (group && this.groupOrders.get(group)) ?? this.nextOrder++
    if (group) this.groupOrders.set(group, order)
    const record: RouteRecord = {
      order,
      method, pattern, segments: pattern.split('/').filter(Boolean),
      handler,
      streamBody: options.streamBody === true,
      maxBodyBytes,
      public: options.public === true,
    }
    return caller.ctx.effect(() => {
      // The router uses first match. Keep the plugin's original position,
      // including when rolling back, and registration order within the group.
      const after = this.routes.findIndex(route => route.order > order)
      if (after < 0) this.routes.push(record)
      else this.routes.splice(after, 0, record)
      return () => {
        const index = this.routes.indexOf(record)
        if (index >= 0) this.routes.splice(index, 1)
      }
    })
  }

  addAccessCheck(check: AccessCheck): Disposer {
    const caller = this.ctx.kernel.applyingFiber('ctx.server.addAccessCheck')
    return caller.ctx.effect(() => {
      this.accessChecks.push(check)
      return () => {
        const index = this.accessChecks.indexOf(check)
        if (index >= 0) this.accessChecks.splice(index, 1)
      }
    })
  }

  static(prefix: string, directory: string): Disposer {
    const normalized = normalizePath(prefix.startsWith('/') ? prefix : `/${prefix}`)
    const root = resolve(directory)
    const pattern = normalized === '/' ? '/*' : `${normalized}/*`
    return this.route('GET', pattern, (request) => {
      let relative = request.params['*'] ?? ''
      if (relative === '' || relative.endsWith('/')) relative = `${relative}index.html`
      let target: string
      try {
        const base = realpathSync(root)
        target = realpathSync(resolve(base, relative))
        if (!target.startsWith(base.endsWith(sep) ? base : base + sep) || !statSync(target).isFile()) {
          throw new Error('Not a file under the static root')
        }
      } catch {
        throw new HttpError(404, 'NOT_FOUND', 'static file was not found')
      }
      return new HttpResult(readFileSync(target), {
        headers: {
          'content-type': MIME_TYPES[extname(relative).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        },
      })
    })
  }

  start(): Promise<ServerAddress> {
    if (!this.started) {
      this.started = true
      this.binding.resolve(this.listen())
    }
    return this.ready
  }

  private async listen(): Promise<ServerAddress> {
    const preferred = this.port === 0 && this.preferredPort
    try {
      this.server.listen(preferred || this.port, this.host)
      await once(this.server, 'listening')
    } catch (error) {
      if (!preferred || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      this.server.listen(0, this.host)
      await once(this.server, 'listening')
    }
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('HTTP server did not return a TCP address')
    this.listeningPort = address.port
    return this.address()!
  }

  address(): ServerAddress | undefined {
    if (this.listeningPort === undefined) return undefined
    return {
      host: this.host,
      port: this.listeningPort,
      url: `http://${this.host.includes(':') ? `[${this.host}]` : this.host}:${this.listeningPort}`,
    }
  }

  url(): string | undefined {
    return this.address()?.url
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.ctx.emit('flowx/server-closing')
    if (!this.started) return
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections?.()
    })
  }

  private async readBody(request: IncomingMessage, limit = DEFAULT_BODY_BYTES): Promise<unknown> {
    if (request.method === 'GET' || request.method === 'HEAD') return undefined
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      total += buffer.length
      if (total > limit) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'request body is too large')
      }
      chunks.push(buffer)
    }
    if (total === 0) return undefined
    const text = Buffer.concat(chunks).toString('utf8')
    const contentType = String(request.headers['content-type'] ?? '')
    if (contentType.includes('application/json')) {
      try {
        return JSON.parse(text) as unknown
      } catch {
        throw new HttpError(400, 'BAD_REQUEST', 'request body is not valid JSON')
      }
    }
    return text
  }

  private checkBrowserRequest({ headers, method }: FlowxRequest, listener?: SharedListener): void {
    // A local workflow can run commands. Only serve the loopback UI under
    // local names or the explicitly configured reverse proxy's host.
    const host = headers.host?.toLowerCase() ?? ''
    const local = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)
    if (!listener && isLoopbackHost(this.host) && !local && host !== this.publicOrigin?.host) {
      throw new HttpError(403, 'INVALID_HOST', 'unexpected host for local server')
    }
    if (method === 'GET' || method === 'HEAD') return
    const { origin } = headers
    const site = headers['sec-fetch-site']
    const invalidOrigin = listener ? origin !== listener.origin
      : origin !== undefined && origin !== `http://${host}` && origin !== this.publicOrigin?.origin
    if (site === 'cross-site' || site === 'same-site' || invalidOrigin) {
      throw new HttpError(403, 'INVALID_ORIGIN', 'cross-origin write denied')
    }
  }

  private async isAuthorized(request: FlowxRequest): Promise<boolean> {
    if (this.accessChecks.length === 0) return true
    for (const check of [...this.accessChecks]) {
      try {
        if (await check(request)) return true
      } catch (error) {
        console.error('[flowx] access check failed:', error)
      }
    }
    return false
  }

  async dispatch(request: IncomingMessage, response: ServerResponse, listener: SharedListener): Promise<void> {
    if (this.closed || request.headers.host !== new URL(listener.origin).host) {
      response.writeHead(403).end()
      return
    }
    await this.handle(request, response, listener)
  }

  private async handle(request: IncomingMessage, response: ServerResponse, listener?: SharedListener): Promise<void> {
    try {
      if (this.ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) {
        throw new HttpError(503, 'HOST_NOT_READY', 'Host is starting or stopping')
      }
      const rawUrl = request.url ?? '/'
      const url = new URL(rawUrl, 'http://flowx.local')
      const method = (request.method ?? 'GET').toUpperCase()
      const pathname = normalizePath(url.pathname)

      if (method === 'GET' && pathname === '/healthz') {
        this.send(response, HttpResult.json({ ok: true }))
        return
      }

      const abortController = new AbortController()
      response.once('close', () => abortController.abort())
      const flowxRequest: FlowxRequest = {
        method,
        pathname,
        url,
        params: {},
        query: url.searchParams,
        headers: request.headers,
        listener,
        body: undefined,
        response,
        signal: abortController.signal,
      }

      const parts = pathname.split('/').filter(Boolean)
      let matched: RouteRecord | undefined
      for (const route of this.routes) {
        if (route.method !== method) continue
        const params = matchRoute(route, parts)
        if (!params) continue
        flowxRequest.params = params
        matched = route
        break
      }

      if (listener || !matched?.public) this.checkBrowserRequest(flowxRequest, listener)
      if (!matched?.streamBody) flowxRequest.body = await this.readBody(request, matched?.maxBodyBytes)
      if (!matched?.public) {
        if (!(await this.isAuthorized(flowxRequest))) {
          throw new HttpError(401, 'UNAUTHORIZED', 'access denied by server plugin')
        }
      }
      // Revoking a device destroys its responses. It may have happened while
      // reading the body or awaiting an access check, before the close event.
      if (listener && (this.closed || response.destroyed || response.socket?.destroyed || flowxRequest.signal.aborted)) return
      // A timer may still be pending after sleep or a long event-loop stall.
      const device = listener?.device
      if (device && (device.signal.aborted || Date.now() >= device.expiresAt)) {
        response.setHeader('x-flowx-pair', 'required')
        throw new HttpError(401, 'PAIRING_EXPIRED', 'Device pairing is no longer valid')
      }
      if (!matched) throw new HttpError(404, 'NOT_FOUND', `no route for ${method} ${pathname}`)
      if (matched.streamBody) flowxRequest.stream = request
      const result = await matched.handler(flowxRequest)
      if (response.writableEnded || response.headersSent) return
      if (result instanceof HttpResult) this.send(response, result)
      else if (result !== undefined) this.send(response, HttpResult.json(result))
      else response.writeHead(204).end()
    } catch (error) {
      if (response.writableEnded) return
      if (response.headersSent) {
        response.end()
        return
      }
      const known = error instanceof HttpError
      if (!known) console.error('[flowx] HTTP handler failed:', error)
      const code = known ? error.code : 'INTERNAL_ERROR'
      const message = error instanceof Error ? error.message : String(error)
      this.send(response, HttpResult.json({ error: { code, message } }, { status: known ? error.status : 500 }))
    }
  }

  private send(response: ServerResponse, result: HttpResult) {
    const { body, headers, status } = result
    // Serialize before sending headers so a bad plugin result can still return a 500.
    if (body == null || typeof body === 'string' || body instanceof Uint8Array) {
      response.writeHead(status, headers).end(body ?? undefined)
    } else {
      const json = HttpResult.json(body, { status, headers })
      response.writeHead(status, json.headers).end(json.body)
    }
  }
}

declare module '@flowx/kernel' {
  interface Context {
    server: ServerService
  }
}

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as ServerPluginConfig
  const server = new FlowxHttpServer(ctx, config)
  ctx.provide('server', server)
  ctx.effect(() => () => {
    void server.close()
  })
  void server.start().catch((error) => {
    console.error('[flowx] HTTP server failed to start:', error)
  })
}

export const inject: string[] = []
