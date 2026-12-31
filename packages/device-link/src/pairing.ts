import { hash, randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import qrcode from 'qrcode-generator'

export const heartbeat = '/api/device-link/heartbeat'
const onlineWindowMs = 60_000

// A preview of the URL only fetches this page. Its fragment never goes into an
// HTTP path, and is removed from history before the exchange.
const page = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>配对 · Flowx</title>
<style>
  :root { color-scheme:light dark; font:16px/1.6 system-ui,sans-serif }
  body { min-height:100svh; margin:0; display:grid; place-items:center; text-align:center }
  main { padding:24px } h1 { font-size:24px; margin:0 } p { margin:8px 0; opacity:.8 }
</style>
<main><h1>Flowx</h1><p>请在桌面端「设备互联」中扫码或复制配对链接。</p></main>
<script>
  const message = document.querySelector('p')
  async function pair() {
    const code = location.hash.slice(1)
    if (!code || document.prerendering) return
    history.replaceState(null, '', '/pair')
    message.textContent = '正在连接工作台…'
    const failed = () => { message.textContent = '连接失败，请检查网络后重新扫码。' }
    try {
      const result = await fetch('/pair', { method: 'POST', headers: { 'x-flowx-pair': code } })
      if (!result.ok) {
        message.textContent = '配对链接已失效，请重新扫码或复制最新链接。'
        return
      }
      // The HTTP authentication session also covers module imports, images and SSE.
      const login = new XMLHttpRequest()
      login.open('GET', '/session', true, 'flowx', await result.text())
      login.onload = () => login.status === 204 ? location.replace('/') : failed()
      login.onerror = failed
      login.send()
    } catch { failed() }
  }
  window.addEventListener('hashchange', pair)
  document.addEventListener('prerenderingchange', pair)
  pair()
</script></html>`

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

interface Grant {
  lifetime: AbortController
  device: { id: string; mode: 'lan' | 'remote'; name: string; pairedAt: number; lastSeenAt: number }
  active: Set<ServerResponse>
}

// One set of grants per listener. The public id is independent of the credential.
export function pairing(mode: 'lan' | 'remote', origin: string, changed: () => void) {
  let current = invite(origin)
  const sessions = new Map<string, Grant>()
  return {
    get link() { return current.link },
    devices() {
      const now = Date.now()
      return Array.from(sessions.values(), ({ device }) => ({
        ...device, online: now - device.lastSeenAt < onlineWindowMs,
      }))
    },
    revoke(id: string) {
      for (const [key, grant] of sessions) {
        if (grant.device.id !== id) continue
        sessions.delete(key)
        grant.lifetime.abort()
        for (const response of grant.active) response.destroy()
        changed()
        return true
      }
      return false
    },
    close() {
      for (const grant of sessions.values()) grant.lifetime.abort()
      sessions.clear()
    },
    authorize(req: IncomingMessage, res: ServerResponse) {
      // Browser authentication also applies to the workbench after pairing.
      res.setHeader('content-security-policy', "frame-ancestors 'none'")
      res.setHeader('cache-control', 'no-store')
      if (req.url === '/pair' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        }).end(page)
        return false
      }
      if (req.url === '/pair' && req.method === 'POST') {
        if (req.headers.origin !== origin || req.headers['x-flowx-pair'] !== current.code) {
          res.writeHead(403).end()
          return false
        }
        // Rotate synchronously before returning the session. Two devices racing
        // with the same link cannot both succeed.
        current = invite(origin)
        const secret = randomBytes(32).toString('base64url')
        const authorization = 'Basic ' + Buffer.from('flowx:' + secret).toString('base64')
        const pairedAt = Date.now()
        const device = { id: randomUUID(), mode, name: deviceName(req.headers['user-agent']), pairedAt, lastSeenAt: pairedAt }
        sessions.set(hash('sha256', authorization), { device, active: new Set(), lifetime: new AbortController() })
        res.writeHead(200, { 'content-type': 'text/plain' }).end(secret)
        changed()
        return false
      }
      const grant = sessions.get(hash('sha256', req.headers.authorization ?? ''))
      if (req.url === '/session' && req.method === 'GET') {
        if (grant) res.writeHead(204).end()
        else res.writeHead(401, { 'www-authenticate': 'Basic realm="Flowx"' }).end()
        return false
      }
      if (!grant) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'x-flowx-pair': 'required' })
          .end('请在 Flowx 桌面端「设备互联」中扫码或复制配对链接。')
        return false
      }
      delete req.headers.authorization
      if (req.url === heartbeat && req.method === 'POST') {
        // Only the foreground application and its periodic heartbeat establish
        // presence. Event-stream retries and asset downloads must not extend it.
        if (req.headers.origin !== origin) {
          res.writeHead(403).end()
          return false
        }
        grant.device.lastSeenAt = Date.now()
        res.writeHead(204).end()
        return false
      }
      grant.active.add(res)
      res.once('close', () => grant.active.delete(res))
      return { id: grant.device.id, signal: grant.lifetime.signal }
    },
  }
}
