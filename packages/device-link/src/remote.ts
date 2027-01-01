import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import type { CloudflareTunnel } from '@flowx/cloudflare-tunnel'
import type { Disposer } from '@flowx/kernel'
import type { Pairings, PairingEndpoint } from './pairing.ts'

interface Session {
  server: Server
  ready: EventTarget
  retained: boolean
  waiters: number
  stop?: Disposer
  access?: PairingEndpoint
}

export class RemoteAccess {
  private session?: Session
  private error?: string
  private readonly changed: () => void
  private readonly provider: () => CloudflareTunnel | undefined
  private readonly pairings: Pairings

  constructor(pairings: Pairings, provider: () => CloudflareTunnel | undefined, changed: () => void) {
    this.pairings = pairings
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
    const server = createServer((req, res) => {
      if (this.session !== session || !session.access) res.writeHead(403).end()
      else session.access.handle(req, res)
    })
    const session: Session = { server, ready: new EventTarget(), retained: false, waiters: 0 }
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
            session.access = this.pairings.open(origin, 'remote', 'cloudflare')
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
      current.server.close()
      current.server.closeAllConnections()
    }
    if (!current?.access) this.changed()
  }
}
