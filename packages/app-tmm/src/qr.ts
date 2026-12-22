import { randomUUID } from 'node:crypto'
import qrcode from 'qrcode-generator'
import { HttpError } from '@flowx/server'

export const platform = process.platform === 'win32' ? 'win' : 'mac'
export type Login = { account: string; ak: string; device: string; env: string }

function required(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid TMM response')
  return value.trim()
}

export async function scan(dev: boolean, login: (fields: Login, code: string) => Promise<void>) {
  const device = randomUUID()
  async function post(api: string, body: Record<string, unknown> = {}) {
    const base = dev ? 'https://dev-im-api.tmmgn.com' : 'https://im.tmmtmm.com.tr'
    const response = await fetch(base + '/' + api, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {
        'content-type': 'application/json', ak: 'TMMTMM', version: '3.1.20',
        'device-id': device, tn: device, 'device-name': 'Flowx', os: platform,
        over: platform === 'win' ? 'Windows' : 'macOS', lang: 'cn',
        ...(body.token ? { token: required(body.token) } : {}),
      },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error('TMM unavailable')
    const { code, data } = await response.json() as { code: number; data: Record<string, unknown> }
    if (![0, 200].includes(code) || !data || data.err_code) throw new Error('TMM login failed')
    return data
  }
  const { value, expire, url_pre } = await post('generateLoginQrCodeV2')
  if (typeof expire !== 'number' || expire <= Date.now() || !Array.isArray(value) || !value.length) {
    throw new Error('Invalid QR code')
  }
  const qr = qrcode(0, 'M')
  qr.addData(required(url_pre) + Buffer.from(value).toString('base64url'))
  qr.make()
  return {
    image: qr.createDataURL(5), expires: expire,
    async poll(signal: AbortSignal) {
      const data = await post('getScanQrCodeResV2', { code: value })
      if (data.status === 0 || data.status === 1) return data.status
      if (data.status !== 2) throw new HttpError(409, 'SCAN_FAILED', '扫码取消或已过期，请刷新二维码')
      const auth = await post('getAuth', { token: required(data.token) })
      const account = required(auth.auid)
      if (!/^[\w-]+$/.test(account)) throw new Error('Invalid account')
      const fields = { account, device, ak: required(auth.ak), env: dev ? 'Dev' : 'Prod' }
      signal.throwIfAborted()
      await login(fields, required(auth.authcode))
      return {
        method: 'token' as const, fields, accessToken: required(data.token),
        label: account + (dev ? ' · 开发环境' : ' · 生产环境'), resourceIds: [account],
      }
    },
  }
}
