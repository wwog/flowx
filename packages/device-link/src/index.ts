import type { Context } from '@flowx/kernel'
import type { CloudflareTunnel } from '@flowx/cloudflare-tunnel'
import { HttpError, objectBody, type FlowxRequest } from '@flowx/server'
import { LanAccess } from './lan.ts'
import { durations, Pairings, type PairingEndpoint } from './pairing.ts'
import { RemoteAccess } from './remote.ts'

export const inject = ['server']

export interface DeviceLinkService {
  /** For an HTTPS tunnel plugin's dedicated loopback listener. Close when the tunnel stops. */
  openTunnel(owner: Context, origin: string): PairingEndpoint
  status(): { lan: boolean; remote: string; durationHours: number }
  /** For delivery by the host only. Never expose the return value to the model. */
  set(mode: 'lan' | 'remote', enabled: boolean, signal: AbortSignal): Promise<string | undefined>
}

declare module '@flowx/kernel' {
  interface Context {
    deviceLink?: DeviceLinkService
  }
}

export function apply(ctx: Context, raw: unknown) {
  const key = (raw as { key?: string } | undefined)?.key
  if (!key || ctx.server.host !== '127.0.0.1') return
  let closed = false
  const changed = () => { if (!closed) ctx.emit('flowx/client-invalidate', 'device-link') }
  const pairings = new Pairings(ctx.server, ctx.storage, changed)
  const lan = new LanAccess(pairings, ctx.storage, changed)
  const remote = new RemoteAccess(pairings, () => ctx.get<CloudflareTunnel>('cloudflareTunnel'), changed)
  const status = () => ({ lan: lan.status(), remote: remote.status(), devices: pairings.devices(), durationHours: pairings.durationHours })
  ctx.provide<DeviceLinkService>('deviceLink', {
    openTunnel(owner, origin) {
      if (closed || !origin.startsWith('https://')) throw new Error('An active HTTPS tunnel is required')
      owner.fiber.assertActive(owner)
      const endpoint = pairings.open(origin, 'remote', 'plugin:' + owner.fiber.name)
      const close = owner.effect(() => endpoint.close)
      return { get link() { return endpoint.link }, handle: endpoint.handle, close }
    },
    status: () => ({ lan: !!lan.status(), remote: remote.status().state, durationHours: pairings.durationHours }),
    async set(mode, enabled, signal) {
      signal.throwIfAborted()
      if (closed) throw new Error('Device linking unavailable')
      if (mode === 'lan') {
        await lan.set(enabled, signal)
        return lan.status()?.url
      }
      if (enabled) return remote.invite(signal)
      remote.stop()
    },
  })
  const check = (req: FlowxRequest) => {
    const socket = req.response.socket
    if (closed || socket?.remoteAddress !== '127.0.0.1' || socket.localPort !== ctx.server.address()?.port ||
        'http://' + req.headers.host !== ctx.server.url() || req.headers['x-flowx-desktop'] !== key) {
      throw new HttpError(403, 'DESKTOP_ONLY', '仅桌面端可管理互联协议。')
    }
  }
  ctx.server.route('GET', '/api/device-link', req => {
    check(req)
    return status()
  })
  ctx.server.route('GET', '/api/device-link/devices', req => {
    check(req)
    return pairings.devices()
  })
  ctx.server.route('DELETE', '/api/device-link', req => {
    check(req)
    const body = objectBody(req.body)
    const ids = 'id' in body ? [body.id] : body.ids
    if (Object.keys(body).length !== 1 || !Array.isArray(ids) || !ids.length ||
        ids.some(id => typeof id !== 'string' || !id)) {
      throw new HttpError(400, 'BAD_REQUEST', '请选择要解除的配对。')
    }
    // Limit bulk revocation to the snapshot confirmed by the user.
    pairings.revoke(new Set<string>(ids))
    return status()
  })
  ctx.server.route('PUT', '/api/device-link', async req => {
    check(req)
    const body = objectBody(req.body)
    if ('durationHours' in body) {
      const { durationHours } = body
      if (Object.keys(body).length !== 1 || typeof durationHours !== 'number' || !durations.includes(durationHours)) {
        throw new HttpError(400, 'BAD_REQUEST', '请选择有效的配对时长。')
      }
      pairings.durationHours = durationHours
      return status()
    }
    const { mode, enabled } = body
    if ((mode !== 'lan' && mode !== 'remote') || typeof enabled !== 'boolean' || Object.keys(body).length !== 2) {
      throw new HttpError(400, 'BAD_REQUEST', '请选择访问方式和开关状态。')
    }
    if (mode === 'lan') {
      try { await lan.set(enabled) } catch (error) {
        throw new HttpError(503, 'LAN_UNAVAILABLE', (error as Error).message)
      }
    } else if (enabled) remote.start()
    else remote.stop()
    return status()
  })
  function close() {
    if (closed) return
    closed = true
    void lan.set(false)
    remote.stop()
    pairings.close()
  }
  ctx.on('flowx/server-closing', close)
  ctx.effect(() => close)
}
