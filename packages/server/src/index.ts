import { readFileSync, statSync } from 'node:fs'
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
    return new HttpResult(body, {
      ...init,
      headers: { 'content-type': 'application/json; charset=utf-8', ...(init.headers ?? {}) },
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

export interface ServerAddress {
  host: string
  port: number
  url: string
}

/** Stable identity shared by successive revisions of a hot plugin. */
export const routeGroup = Symbol('flowx.routeGroup')

export interface RouteOptions {
  [routeGroup]?: object
  /** Skip plugin access checks for endpoints that handle their own credentials. */
  public?: boolean
}

export interface ServerService {
  readonly host: string
  readonly port: number
  readonly ready: Promise<ServerAddress>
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
  dispose: () => void
  public: boolean
}

// Plugin-folder uploads use base64 JSON bodies; keep enough headroom for a
// reasonably sized plugin while still bounding ordinary API requests.
const MAX_BODY_BYTES = 24 * 1024 * 1024

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1)
  return pathname
}

function safeDecodePart(value: string): string | undefined {
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

function matchRoute(route: RouteRecord, pathname: string): Record<string, string> | undefined {
  const parts = normalizePath(pathname)
    .split('/')
    .filter((part) => part.length > 0)
  const params: Record<string, string> = {}
  const segments = route.segments
  const hasWildcard = segments[segments.length - 1] === '*'
  const fixedLength = hasWildcard ? segments.length - 1 : segments.length
  if (hasWildcard ? parts.length < fixedLength : parts.length !== segments.length) return undefined
  for (let index = 0; index < fixedLength; index += 1) {
    const expected = segments[index]!
    const actual = parts[index]!
    if (expected.startsWith(':')) {
      const decoded = safeDecodePart(actual)
      if (decoded === undefined) return undefined
      params[expected.slice(1)] = decoded
    } else if (expected !== actual) {
      return undefined
    }
  }
  if (hasWildcard) {
    const decoded: string[] = []
    for (const part of parts.slice(fixedLength)) {
      const value = safeDecodePart(part)
      if (value === undefined) return undefined
      decoded.push(value)
    }
    params['*'] = decoded.join('/')
  }
  return params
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
  readonly ready: Promise<ServerAddress>

  private readonly ctx: Context
  private readonly publicOrigin?: URL
  private readonly preferredPort?: number
  private readonly server: Server
  private readonly routes: RouteRecord[] = []
  private readonly groupOrders = new WeakMap<object, number>()
  private nextOrder = 0
  private readonly accessChecks: AccessCheck[] = []
  private readyResolve!: (address: ServerAddress) => void
  private readyReject!: (error: unknown) => void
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
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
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
    const caller = this.ctx.kernel.currentFiber
    if (!caller || caller.state !== 'applying') {
      throw new Error('ctx.server.route must be called from a plugin apply()')
    }
    const normalizedMethod = method.toUpperCase()
    const normalizedPath = normalizePath(path.startsWith('/') ? path : `/${path}`)
    if (
      this.routes.some(
        (route) => route.method === normalizedMethod && route.pattern === normalizedPath,
      )
    ) {
      throw new Error(`HTTP route ${normalizedMethod} ${normalizedPath} is already registered`)
    }
    const group = options[routeGroup]
    const order = (group && this.groupOrders.get(group)) ?? this.nextOrder++
    if (group) this.groupOrders.set(group, order)
    const record: RouteRecord = {
      order,
      method: normalizedMethod,
      pattern: normalizedPath,
      segments: normalizedPath.split('/').filter((part) => part.length > 0),
      handler,
      dispose: () => undefined,
      public: options.public === true,
    }
    const dispose = caller.ctx.effect(() => {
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
    record.dispose = dispose
    return dispose
  }

  addAccessCheck(check: AccessCheck): Disposer {
    const caller = this.ctx.kernel.currentFiber
    if (!caller || caller.state !== 'applying') {
      throw new Error('ctx.server.addAccessCheck must be called from a plugin apply()')
    }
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
      const target = resolve(root, relative)
      if (target !== root && !target.startsWith(`${root}${sep}`)) {
        throw new HttpError(404, 'NOT_FOUND', 'static file was not found')
      }
      let isFile = false
      try {
        isFile = statSync(target).isFile()
      } catch {
        isFile = false
      }
      if (!isFile) throw new HttpError(404, 'NOT_FOUND', 'static file was not found')
      return new HttpResult(readFileSync(target), {
        headers: {
          'content-type': MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        },
      })
    })
  }

  async start(): Promise<ServerAddress> {
    if (this.started) return this.ready
    this.started = true
    try {
      await new Promise<void>((resolve, reject) => {
        const preferred = this.port === 0 && this.preferredPort
        const onError = (error: NodeJS.ErrnoException) => {
          if (preferred && error.code === 'EADDRINUSE') {
            this.server.once('error', reject)
            this.server.listen(0, this.host)
          } else reject(error)
        }
        this.server.once('error', onError)
        this.server.once('listening', () => {
          this.server.off('error', onError)
          this.server.off('error', reject)
          resolve()
        })
        this.server.listen(preferred || this.port, this.host)
      })
      const address = this.server.address()
      if (!address || typeof address === 'string') {
        throw new Error('HTTP server did not return a TCP address')
      }
      this.listeningPort = address.port
      this.readyResolve({
        host: this.host,
        port: address.port,
        url: `http://${this.host.includes(':') ? `[${this.host}]` : this.host}:${address.port}`,
      })
      return this.ready
    } catch (error) {
      this.readyReject(error)
      throw error
    }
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
    if (!this.started) return
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections?.()
    })
  }

  private async readBody(request: IncomingMessage): Promise<unknown> {
    if (request.method === 'GET' || request.method === 'HEAD') return undefined
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      total += buffer.length
      if (total > MAX_BODY_BYTES) {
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

  private checkBrowserRequest({ headers, method }: FlowxRequest): void {
    // A local workflow can run commands. Only serve the loopback UI under
    // local names or the explicitly configured reverse proxy's host.
    const host = headers.host?.toLowerCase() ?? ''
    const local = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)
    if (isLoopbackHost(this.host) && !local && host !== this.publicOrigin?.host) {
      throw new HttpError(403, 'INVALID_HOST', 'unexpected host for local server')
    }
    if (method === 'GET' || method === 'HEAD') return
    const { origin } = headers
    const site = headers['sec-fetch-site']
    const foreignOrigin = origin !== undefined && origin !== `http://${host}` && origin !== this.publicOrigin?.origin
    if (site === 'cross-site' || site === 'same-site' || foreignOrigin) {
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

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (this.ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) {
        throw new HttpError(503, 'HOST_NOT_READY', 'Host is starting or stopping')
      }
      const rawUrl = request.url ?? '/'
      const url = new URL(rawUrl, 'http://flowx.local')
      const method = (request.method ?? 'GET').toUpperCase()
      const pathname = normalizePath(url.pathname)

      if (method === 'GET' && pathname === '/healthz') {
        this.sendJson(response, 200, { ok: true })
        return
      }

      const body = await this.readBody(request)
      const abortController = new AbortController()
      response.once('close', () => abortController.abort())
      const flowxRequest: FlowxRequest = {
        method,
        pathname,
        url,
        params: {},
        query: url.searchParams,
        headers: request.headers,
        body,
        response,
        signal: abortController.signal,
      }

      let matched: { route: RouteRecord; params: Record<string, string> } | undefined
      for (const route of this.routes) {
        if (route.method !== method) continue
        const params = matchRoute(route, pathname)
        if (params) {
          matched = { route, params }
          break
        }
      }
      if (matched) flowxRequest.params = matched.params

      if (!matched?.route.public) {
        this.checkBrowserRequest(flowxRequest)
        if (!(await this.isAuthorized(flowxRequest))) {
          throw new HttpError(401, 'UNAUTHORIZED', 'access denied by server plugin')
        }
      }
      if (!matched) {
        this.sendJson(response, 404, {
          error: { code: 'NOT_FOUND', message: `no route for ${method} ${pathname}` },
        })
        return
      }

      const result = await matched.route.handler(flowxRequest)
      if (response.writableEnded) return
      if (response.headersSent) return
      if (result instanceof HttpResult) {
        this.sendResult(response, result)
        return
      }
      if (result === undefined) {
        response.writeHead(204)
        response.end()
        return
      }
      this.sendJson(response, 200, result)
    } catch (error) {
      if (response.writableEnded) return
      if (response.headersSent) {
        response.end()
        return
      }
      if (error instanceof HttpError) {
        this.sendJson(response, error.status, {
          error: { code: error.code, message: error.message },
        })
        return
      }
      console.error('[flowx] HTTP handler failed:', error)
      this.sendJson(response, 500, {
        error: {
          code: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : String(error),
        },
      })
    }
  }

  private sendJson(response: ServerResponse, status: number, body: unknown): void {
    if (response.writableEnded) return
    const payload = JSON.stringify(body)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    response.end(payload)
  }

  private sendResult(response: ServerResponse, result: HttpResult): void {
    if (response.writableEnded) return
    const body = result.body
    if (body === undefined || body === null) {
      response.writeHead(result.status, result.headers)
      response.end()
      return
    }
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      response.writeHead(result.status, result.headers)
      response.end(body)
      return
    }
    if (typeof body === 'string') {
      response.writeHead(result.status, result.headers)
      response.end(body)
      return
    }
    response.writeHead(result.status, {
      'content-type': 'application/json; charset=utf-8',
      ...result.headers,
    })
    response.end(JSON.stringify(body))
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
