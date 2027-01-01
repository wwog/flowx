import { hash, randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PluginStorage } from '@flowx/kernel'
import type { ServerService } from '@flowx/server'
import qrcode from 'qrcode-generator'
import { EventPolls } from './events.ts'
import { page } from './pair-page.ts'

export const heartbeat = '/api/device-link/heartbeat'
const onlineWindowMs = 60_000

function invite(origin: string) {
  const code = randomBytes(24).toString('base64url')
  const url = origin + '/pair#' + code
  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  return { code, link: { url, image: qr.createDataURL(6) } }
}

// Keep only a display label, never the full User-Agent or a device fingerprint.
function deviceName(agent = '') {
  const system = /iPhone|iPod/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad'
    : /Android/.test(agent) ? 'Android' : /Windows/.test(agent) ? 'Windows'
    : /Macintosh/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : ''
  const browser = /MicroMessenger/.test(agent) ? '微信' : /Edg(?:e|A|iOS)?\//.test(agent) ? 'Edge'
    : /Firefox|FxiOS/.test(agent) ? 'Firefox' : /Chrome|CriOS/.test(agent) ? 'Chrome'
    : /Safari/.test(agent) ? 'Safari' : ''
  return [system, browser].filter(Boolean).join(' · ') || '其他浏览器'
}

const prefix = 'device/'
export const durations = [1, 24, 168, 720, 2160, 4320, 8760]
const remoteCookie = '__Host-flowx-device'
const lanCookie = 'flowx-lan-device'

interface Device {
  id: string
  mode: 'lan' | 'remote'
  name: string
  pairedAt: number
  expiresAt: number
  lastSeenAt: number
}

interface Session {
  endpoint: Endpoint
  lifetime: AbortController
  active: Set<ServerResponse>
  present: boolean
}

interface Grant {
  device: Device
  session?: Session
}

export interface PairingEndpoint {
  readonly link: { url: string; image: string }
  handle(req: IncomingMessage, res: ServerResponse): void
  close(): void
}

interface Endpoint {
  mode: Device['mode']
  origin: string
  scope: string
  cookie: string
  current: ReturnType<typeof invite>
  events?: EventPolls
}

// Keep unrelated cookies (e.g. OAuth), but never forward device credentials
// to workbench routes. Two cookies with the same name are ambiguous.
function takeCookie(req: IncomingMessage, name: string) {
  if (!req.headers.cookie) return
  const values: string[] = []
  const rest = req.headers.cookie.split(/;\s*/).filter(item => {
    if (item.startsWith(name + '=')) values.push(item.slice(name.length + 1))
    return !item.startsWith(remoteCookie + '=') && !item.startsWith(lanCookie + '=')
  })
  if (rest.length) req.headers.cookie = rest.join('; ')
  else delete req.headers.cookie
  // Streamed routes also receive the original IncomingMessage.
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === 'cookie') req.rawHeaders[i + 1] = req.headers.cookie ?? ''
  }
  if (values.length === 1) return values[0]
}

function digest(endpoint: Endpoint, credential: string) {
  return hash('sha256', endpoint.scope + '\0' + credential)
}

// One registry per host. A durable grant is scoped to the issuing transport
// and origin, while each live session belongs to exactly one listener.
export class Pairings {
  private readonly grants = new Map<string, Grant>()
  private readonly endpoints = new Map<string, PairingEndpoint>()
  private readonly server: ServerService
  private readonly storage: PluginStorage
  private readonly changed: () => void
  private timer?: NodeJS.Timeout
  private nextExpiry = Infinity
  private hours: number

  constructor(server: ServerService, storage: PluginStorage, changed: () => void) {
    this.server = server
    this.storage = storage
    this.changed = changed
    this.hours = Number(storage.get('durationHours') ?? 720)
    for (const [key, device] of storage.entries(prefix)) {
      this.grants.set(key.slice(prefix.length), { device: device as Device })
    }
    this.schedule()
  }

  get durationHours() { return this.hours }

  set durationHours(hours: number) {
    if (hours === this.hours) return
    this.storage.set('durationHours', hours)
    this.hours = hours
    this.changed()
  }

  open(origin: string, mode: Device['mode'], provider: string): PairingEndpoint {
    const url = new URL(origin)
    if (origin !== url.origin || this.endpoints.has(origin)) throw new Error('Invalid or duplicate pairing origin')
    const entry: Endpoint = {
      origin, mode, scope: [mode, provider, origin].join('\0'),
      cookie: mode === 'remote' ? remoteCookie : lanCookie,
      current: invite(origin), events: mode === 'remote' ? new EventPolls() : undefined,
    }
    const endpoint: PairingEndpoint = {
      get link() { return entry.current.link },
      handle: (req, res) => {
        res.setHeader('cdn-cache-control', 'no-store')
        res.setHeader('referrer-policy', 'no-referrer')
        if (this.endpoints.get(origin) !== endpoint || req.headers.host !== url.host ||
            (mode === 'remote' && req.socket.remoteAddress !== '127.0.0.1')) {
          res.writeHead(403).end()
          return
        }
        this.handle(entry, req, res)
      },
      close: () => {
        if (this.endpoints.get(origin) !== endpoint) return
        this.endpoints.delete(origin)
        for (const grant of this.grants.values()) {
          if (grant.session?.endpoint === entry) this.disconnect(grant)
        }
        entry.events?.close()
        this.changed()
      },
    }
    this.endpoints.set(origin, endpoint)
    return endpoint
  }

  devices() {
    const now = Date.now()
    if (now >= this.nextExpiry) this.expire(now)
    return Array.from(this.grants.values())
      .map(({ device, session }) => ({
        ...device, online: !!session?.present && now - device.lastSeenAt < onlineWindowMs,
      })).sort((a, b) => a.pairedAt - b.pairedAt)
  }

  private disconnect(grant: Grant) {
    const session = grant.session
    if (!session) return
    grant.session = undefined
    session.lifetime.abort()
    for (const response of session.active) response.destroy()
    session.endpoint.events?.close(grant.device.id)
  }

  revoke(ids: ReadonlySet<string>) {
    const before = this.grants.size
    try {
      for (const [key, grant] of this.grants) {
        if (!ids.has(grant.device.id)) continue
        this.storage.delete(prefix + key)
        this.grants.delete(key)
        this.disconnect(grant)
      }
    } finally {
      if (before !== this.grants.size) {
        this.schedule()
        this.changed()
      }
    }
  }

  private expire(now: number) {
    const before = this.grants.size
    for (const [key, grant] of this.grants) {
      if (grant.device.expiresAt > now) continue
      this.grants.delete(key)
      this.disconnect(grant)
      try { this.storage.delete(prefix + key) }
      catch { /* Expired records are denied even if storage cleanup fails. */ }
    }
    this.schedule()
    if (before !== this.grants.size) this.changed()
  }

  // Timers can lag the wall clock after sleep. Bound the wait for idle streams
  // and recheck on traffic, even if the browser already discarded its cookie.
  private schedule() {
    clearTimeout(this.timer)
    this.nextExpiry = Infinity
    if (!this.grants.size) return
    for (const { device } of this.grants.values()) this.nextExpiry = Math.min(this.nextExpiry, device.expiresAt)
    const delay = Math.max(0, Math.min(60_000, this.nextExpiry - Date.now()))
    this.timer = setTimeout(() => this.expire(Date.now()), delay).unref()
  }

  close() {
    clearTimeout(this.timer)
    for (const endpoint of this.endpoints.values()) endpoint.close()
  }

  private exchange(entry: Endpoint, req: IncomingMessage, res: ServerResponse) {
    const next = invite(entry.origin)
    const secret = randomBytes(32).toString('base64url')
    const key = digest(entry, secret)
    const pairedAt = Date.now()
    const seconds = this.hours * 3600
    const device: Device = { id: randomUUID(), mode: entry.mode, name: deviceName(req.headers['user-agent']),
      pairedAt, lastSeenAt: pairedAt, expiresAt: pairedAt + seconds * 1000 }
    // Commit before consuming the invite. Concurrent redemptions cannot both win.
    this.storage.set(prefix + key, device)
    entry.current = next
    const session = { endpoint: entry, lifetime: new AbortController(), active: new Set<ServerResponse>(), present: true }
    this.grants.set(key, { device, session })
    this.schedule()
    const secure = entry.mode === 'remote' ? '; Secure' : ''
    res.writeHead(204, { 'set-cookie': entry.cookie + '=' + secret +
      '; Path=/' + secure + '; HttpOnly; SameSite=Strict; Max-Age=' + seconds }).end()
    this.changed()
  }

  private handle(entry: Endpoint, req: IncomingMessage, res: ServerResponse) {
    const { origin, events } = entry
    res.setHeader('content-security-policy', "frame-ancestors 'none'")
    res.setHeader('cache-control', 'no-store')
    const credential = takeCookie(req, entry.cookie)
    delete req.headers.authorization
    const key = credential ? digest(entry, credential) : ''
    const now = Date.now()
    if (now >= this.nextExpiry) this.expire(now)
    const grant = this.grants.get(key)
    const path = req.url?.split('?', 1)[0]
    if (req.method === 'GET' && (path === '/pair' || (!grant && path === '/' && req.headers.accept?.includes('text/html')))) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      }).end(page)
      return
    }
    if (path === '/pair' && req.method === 'POST') {
      const code = req.headers['x-flowx-pair']
      if (req.headers.origin !== origin) res.writeHead(403).end()
      else if (grant) res.writeHead(204).end()
      else if (!code) res.writeHead(credential ? 410 : 401).end()
      else if (code !== entry.current.code) res.writeHead(410).end()
      else {
        try { this.exchange(entry, req, res) }
        catch { if (!res.headersSent) res.writeHead(503).end() }
      }
      return
    }
    if (!grant) {
      res.writeHead(401, { 'x-flowx-pair': 'required' }).end()
      return
    }
    if (path === '/session' && req.method === 'GET') {
      res.writeHead(204).end()
      return
    }
    const session = grant.session ??= { endpoint: entry, lifetime: new AbortController(), active: new Set(), present: false }
    if (path === heartbeat && req.method === 'POST') {
      if (req.headers.origin !== origin) {
        res.writeHead(403).end()
        return
      }
      // Loading an asset or retrying a subscription must not revive presence.
      const device = { ...grant.device, lastSeenAt: Date.now() }
      try { this.storage.set(prefix + key, device) }
      catch { res.writeHead(503).end(); return }
      grant.device = device
      session.present = true
      res.writeHead(204).end()
      return
    }
    session.active.add(res)
    res.once('close', () => session.active.delete(res))
    const device = { id: grant.device.id, signal: session.lifetime.signal, expiresAt: grant.device.expiresAt }
    const eventId = req.headers['x-flowx-events']
    if (events && typeof eventId === 'string' && req.method === 'GET') {
      events.resume(eventId, device.id, req.url!, res)
      return
    }
    const openEvents = events && (() => events.open(device.id, req.url!, res))
    void this.server.dispatch(req, res, { origin, heartbeat, device, openEvents })
  }
}
