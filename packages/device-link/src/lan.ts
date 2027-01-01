import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { BlockList } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { PluginStorage } from '@flowx/kernel'
import type { Pairings, PairingEndpoint } from './pairing.ts'

const privateIps = new BlockList()
privateIps.addSubnet('10.0.0.0', 8)
privateIps.addSubnet('172.16.0.0', 12)
privateIps.addSubnet('192.168.0.0', 16)

interface Session {
  server: Server
  pairing: PairingEndpoint
  watch: NodeJS.Timeout
}

// A separate listener keeps the desktop origin, local-only APIs and open SSE connections intact.
export class LanAccess {
  private session?: Session
  private pending = Promise.resolve()
  private readonly pairings: Pairings
  private readonly storage: PluginStorage
  private readonly changed: () => void

  constructor(pairings: Pairings, storage: PluginStorage, changed: () => void) {
    this.pairings = pairings
    this.storage = storage
    this.changed = changed
  }

  static network(interfaces = networkInterfaces()) {
    for (const [name, entries] of Object.entries(interfaces)) {
      // Ethernet and Wi-Fi only. In particular, don't publish on a VPN or VM bridge.
      if (!/^(en|eth|wl)/.test(name)) continue
      for (const entry of entries ?? []) {
        if (entry.internal || entry.family !== 'IPv4' || !entry.cidr || !privateIps.check(entry.address)) continue
        const prefix = Number(entry.cidr.split('/')[1])
        if (prefix > 0 && prefix < 32) return { address: entry.address, prefix }
      }
    }
  }

  status() {
    return this.session?.pairing.link ?? null
  }

  // A close (including host shutdown) must also stop a bind still in progress.
  set(enabled: boolean, signal?: AbortSignal) {
    const change = this.pending.then(() => {
      signal?.throwIfAborted()
      return enabled ? this.start(signal) : this.stop()
    })
    this.pending = change.catch(() => {})
    return change
  }

  private async start(signal?: AbortSignal) {
    if (this.session) return
    const network = LanAccess.network()
    if (!network) throw new Error('未找到可用的局域网 IPv4 地址，请检查 Wi-Fi 或以太网连接。')
    const { address, prefix } = network
    const subnet = new BlockList()
    subnet.addSubnet(address, prefix)
    const server = createServer((request, response) => {
      const peer = request.socket.remoteAddress
      if (this.session?.server !== server || !peer || !subnet.check(peer)) {
        response.writeHead(403).end()
        return
      }
      this.session.pairing.handle(request, response)
    })
    const previous = this.storage.get('lan') as { address: string; prefix: number; port: number } | undefined
    const preferred = previous?.address === address && previous.prefix === prefix ? previous.port : 0
    const listen = async (port: number) => {
      server.listen(port, address)
      await once(server, 'listening')
    }
    try {
      try { await listen(preferred) }
      catch (error) {
        if (!preferred || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
        await listen(0)
      }
    } catch {
      throw new Error('无法监听局域网地址，请检查网络后重试。')
    }
    if (signal?.aborted) {
      server.close()
      signal.throwIfAborted()
    }
    const bound = server.address()
    if (!bound || typeof bound === 'string') {
      server.close()
      throw new Error('无法获取局域网端口。')
    }
    const origin = `http://${address}:${bound.port}`
    let access
    try {
      this.storage.set('lan', { address, prefix, port: bound.port })
      access = this.pairings.open(origin, 'lan', String(prefix))
    } catch {
      server.close()
      throw new Error('无法保存局域网地址或生成配对二维码，请重试。')
    }
    // Never silently move an existing grant to a different network.
    const watch = setInterval(() => {
      let current
      try { current = LanAccess.network() } catch { /* stop if interfaces cannot be read */ }
      if (current?.address !== address || current.prefix !== prefix) this.stop()
    }, 3000).unref()
    this.session = { server, pairing: access, watch }
    this.changed()
  }

  private stop() {
    if (!this.session) return
    const { server, watch, pairing } = this.session
    this.session = undefined
    pairing.close()
    clearInterval(watch)
    server.close()
    server.closeAllConnections()
  }
}
