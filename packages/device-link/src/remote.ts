import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import type { CloudflareTunnel } from '@flowx/cloudflare-tunnel'
import type { Disposer } from '@flowx/kernel'
import type { ServerService } from '@flowx/server'
import { EventPolls } from './events.ts'
import { heartbeat, pairing } from './pairing.ts'

interface Session {
  server: Server
  events: EventPolls
  ready: EventTarget
  retained: boolean
  waiters: number
  stop?: Disposer
  origin?: string
  access?: ReturnType<typeof pairing>
}

export class RemoteAccess {
  private session?: Session
  private error?: string
  private readonly server: ServerService
  private readonly changed: () => void
  private readonly provider: () => CloudflareTunnel | undefined

  constructor(server: ServerService, provider: () => CloudflareTunnel | undefined, changed: () => void) {
    this.server = server
    this.provider = provider
    this.changed = changed
  }

  status() {
    if (this.session?.access) return { state: 'running', link: this.session.access.link }
    if (this.session) return { state: 'starting' }
    const provider = this.provider()
    if (!provider) return { state: 'unavailable' }
    if (!provider.installed()) return { state: 'missing' }
    if (this.error) return { state: 'failed', error: this.error }
    return { state: 'stopped' }
  }

  devices() { return this.session?.access?.devices() ?? [] }

  revoke(id: string) {
    const session = this.session
    if (session?.access?.revoke(id)) session.events.close(id)
  }

  start() {
    const session = this.ensure()
    if (session) session.retained = true
  }

  // A tool call needs the actual invite. The desktop switch can return while
  // starting. Both share one tunnel, including when either joins a pending start.
  async invite(signal: AbortSignal) {
    signal.throwIfAborted()
    const session = this.ensure()
    if (!session) return
    session.waiters++
    try {
      if (!session.access) await once(session.ready, 'settled', { signal })
      signal.throwIfAborted()
      if (session !== this.session || !session.access) return
      session.retained = true
      return session.access.link.url
    } finally {
      session.waiters--
      // Readiness can race with cancellation. Keep the tunnel only when a
      // desktop switch or a successful invite has claimed it.
      if (!session.waiters && !session.retained && this.session === session) this.stop()
    }
  }

  private ensure() {
    if (this.session) return this.session
    const provider = this.provider()
    if (!provider?.installed()) return
    this.error = undefined
    // Never point a tunnel at the unpaired desktop port.
    const events = new EventPolls()
    const server = createServer((req, res) => {
      res.setHeader('cdn-cache-control', 'no-store')
      res.setHeader('referrer-policy', 'no-referrer')
      const { origin, access } = session
      if (this.session !== session || !origin || !access || req.socket.remoteAddress !== '127.0.0.1' ||
          req.headers.host !== new URL(origin).host) {
        res.writeHead(403).end()
        return
      }
      const device = access.authorize(req, res)
      if (!device) return
      const path = req.url ?? '/'
      const id = req.headers['x-flowx-events']
      if (typeof id === 'string' && req.method === 'GET') {
        events.resume(id, device.id, path, res)
        return
      }
      void this.server.dispatch(req, res, { origin, heartbeat, device, openEvents: () => events.open(device.id, path, res) })
    })
    const session: Session = { server, events, ready: new EventTarget(), retained: false, waiters: 0 }
    this.session = session
    this.changed()
    const fail = (message: string) => {
      if (this.session === session) this.stop(message)
    }
    const bindError = () => fail('无法为远程访问分配本地端口。')
    server.on('error', bindError)
    server.listen(0, '127.0.0.1', () => {
      if (this.session !== session) return
      const address = server.address()
      if (!address || typeof address === 'string') return bindError()
      try {
        session.stop = provider.start(address.port, origin => {
          if (this.session !== session) return
          try {
            session.origin = origin
            session.access = pairing('remote', origin, this.changed)
            session.ready.dispatchEvent(new Event('settled'))
            this.changed()
          } catch { fail('无法生成远程配对二维码。') }
        }, fail)
        if (this.session !== session) session.stop()
      } catch { fail('无法启动 Cloudflare Tunnel，请检查 cloudflared 安装。') }
    })
    return session
  }

  stop(error?: string) {
    const current = this.session
    this.session = undefined
    this.error = error
    if (current) {
      current.ready.dispatchEvent(new Event('settled'))
      current.stop?.()
      current.access?.close()
      current.events.close()
      current.server.close()
      current.server.closeAllConnections()
    }
    this.changed()
  }
}
