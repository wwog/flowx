import { randomBytes, timingSafeEqual } from 'node:crypto'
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

export interface RouteOptions {
  /**
   * A public route skips both the built-in access token gate and the
   * addAccessCheck hooks.  Use it only for endpoints that do their own
   * authentication (for example webhook triggers or a login endpoint).
   */
  public?: boolean
}

export interface ServerService {
  readonly host: string
  readonly port: number
  readonly accessToken: string
  readonly ready: Promise<ServerAddress>
  route(method: string, path: string, handler: RouteHandler, options?: RouteOptions): Disposer
  /** Serve files from `directory` under a URL prefix (GET only). */
  static(prefix: string, directory: string): Disposer
  addAccessCheck(check: AccessCheck): Disposer
  address(): ServerAddress | undefined
  url(token?: boolean): string | undefined
  close(): Promise<void>
}

interface RouteRecord {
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

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const equals = part.indexOf('=')
    if (equals < 0) continue
    const name = part.slice(0, equals).trim()
    const value = part.slice(equals + 1).trim()
    try {
      result[name] = decodeURIComponent(value)
    } catch {
      result[name] = value
    }
  }
  return result
}

function tokenEquals(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

export interface ServerPluginConfig {
  host?: string
  port?: number
  /** Pin a token; otherwise a fresh per-launch token is generated. */
  token?: string
  /**
   * Skip the built-in token gate.  Requests are then authorised only by
   * access-check plugins; with no checks registered every request is allowed
   * (e.g. when a reverse proxy handles auth).
   */
  tokenRequired?: boolean
  /** Alias for `tokenRequired: false`. */
  trustProxy?: boolean
}

export class FlowxHttpServer implements ServerService {
  readonly host: string
  readonly port: number
  readonly accessToken: string
  readonly ready: Promise<ServerAddress>

  private readonly ctx: Context
  private readonly tokenRequired: boolean
  private readonly server: Server
  private readonly routes: RouteRecord[] = []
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
    this.accessToken = config.token ?? randomBytes(24).toString('hex')
    this.tokenRequired = config.tokenRequired ?? config.trustProxy !== true
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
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
    const record: RouteRecord = {
      method: normalizedMethod,
      pattern: normalizedPath,
      segments: normalizedPath.split('/').filter((part) => part.length > 0),
      handler,
      dispose: () => undefined,
      public: options.public === true,
    }
    const dispose = caller.ctx.effect(() => {
      this.routes.push(record)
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
        this.server.once('error', reject)
        this.server.listen(this.port, this.host, () => {
          this.server.off('error', reject)
          resolve()
        })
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

  url(token = true): string | undefined {
    const address = this.address()
    if (!address) return undefined
    if (!token || !this.tokenRequired) return address.url
    return `${address.url}/?flowx_token=${encodeURIComponent(this.accessToken)}`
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

  private authorizedByToken(request: FlowxRequest, rawRequest: IncomingMessage): boolean {
    const authorization = rawRequest.headers.authorization
    if (authorization?.startsWith('Bearer ')) {
      const token = authorization.slice('Bearer '.length).trim()
      if (tokenEquals(token, this.accessToken)) return true
    }
    const cookie = parseCookies(rawRequest.headers.cookie).flowx_token
    return cookie !== undefined && tokenEquals(cookie, this.accessToken)
  }

  private async isAuthorized(request: FlowxRequest, rawRequest: IncomingMessage): Promise<boolean> {
    if (this.tokenRequired && this.authorizedByToken(request, rawRequest)) return true
    for (const check of [...this.accessChecks]) {
      try {
        if (await check(request)) return true
      } catch (error) {
        console.error('[flowx] access check failed:', error)
      }
    }
    // No token gate and no access-check plugin: the deployment trusts its
    // reverse proxy (or is intentionally open).
    if (!this.tokenRequired && this.accessChecks.length === 0) return true
    return false
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const rawUrl = request.url ?? '/'
      const url = new URL(rawUrl, 'http://flowx.local')
      const method = (request.method ?? 'GET').toUpperCase()
      const pathname = normalizePath(url.pathname)

      if (method === 'GET' && pathname === '/healthz') {
        this.sendJson(response, 200, { ok: true })
        return
      }

      // A browser launch URL carries the token once; turn it into an
      // HttpOnly same-site cookie and remove it from the address bar.
      if (this.tokenRequired && url.searchParams.has('flowx_token')) {
        const candidate = url.searchParams.get('flowx_token') ?? ''
        if (!tokenEquals(candidate, this.accessToken)) {
          this.sendJson(response, 401, {
            error: { code: 'UNAUTHORIZED', message: 'invalid access token' },
          })
          return
        }
        url.searchParams.delete('flowx_token')
        const location = `${url.pathname}${url.searchParams.size > 0 ? `?${url.searchParams.toString()}` : ''}`
        this.sendJson(response, 303, undefined, {
          location,
          'set-cookie': `flowx_token=${encodeURIComponent(this.accessToken)}; Path=/; HttpOnly; SameSite=Strict`,
        })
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

      const isPublic = matched?.route.public === true
      if (!isPublic && !(await this.isAuthorized(flowxRequest, request))) {
        this.sendJson(response, 401, {
          error: { code: 'UNAUTHORIZED', message: 'a flowx access token is required' },
        })
        return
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

  private sendJson(
    response: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): void {
    if (response.writableEnded) return
    const payload = body === undefined ? '' : JSON.stringify(body)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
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
