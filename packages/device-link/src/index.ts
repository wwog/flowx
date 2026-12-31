import type { Context } from '@flowx/kernel'
import type { CloudflareTunnel } from '@flowx/cloudflare-tunnel'
import { HttpError, objectBody, type FlowxRequest } from '@flowx/server'
import { LanAccess } from './lan.ts'
import { heartbeat } from './pairing.ts'
import { RemoteAccess } from './remote.ts'

export const inject = ['server']

export interface DeviceLinkService {
  status(): { lan: boolean; remote: string }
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
  const lan = new LanAccess((req, res, origin, device) => void ctx.server.dispatch(req, res, { origin, heartbeat, device }), changed)
  const remote = new RemoteAccess(ctx.server, () => ctx.get<CloudflareTunnel>('cloudflareTunnel'), changed)
  const devices = () => [...lan.devices(), ...remote.devices()].sort((a, b) => a.pairedAt - b.pairedAt)
  const status = () => ({ lan: lan.status(), remote: remote.status(), devices: devices() })
  ctx.provide<DeviceLinkService>('deviceLink', {
    status: () => ({ lan: !!lan.status(), remote: remote.status().state }),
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
      throw new HttpError(403, 'DESKTOP_ONLY', '仅桌面端可管理设备互联。')
    }
  }
  ctx.server.route('GET', '/api/device-link', req => {
    check(req)
    return status()
  })
  ctx.server.route('GET', '/api/device-link/devices', req => {
    check(req)
    return devices()
  })
  ctx.server.route('DELETE', '/api/device-link', req => {
    check(req)
    const body = objectBody(req.body)
    const { id } = body
    if (typeof id !== 'string' || !id || Object.keys(body).length !== 1) {
      throw new HttpError(400, 'BAD_REQUEST', '请选择要删除的配对。')
    }
    // A second window may already have revoked this grant.
    if (!lan.revoke(id)) remote.revoke(id)
    return status()
  })
  ctx.server.route('PUT', '/api/device-link', async req => {
    check(req)
    const body = objectBody(req.body)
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
  }
  ctx.on('flowx/server-closing', close)
  ctx.effect(() => close)
}
