import { HttpError } from '@flowx/server'
import type { Connection } from './index.ts'

type TokenGrant = Extract<Connection, { method: 'token' }>
type Profile = Pick<TokenGrant, 'label' | 'resourceIds' | 'accountName'>

export interface TokenMethod {
  /** Offer token binding only when the host has no matching OAuth client. */
  onlyWithoutOAuth?: boolean
  /** Non-secret inputs. A write-only token field is added by Apps. */
  fields: Array<{ name: string; label: string; placeholder: string; required?: boolean; type?: 'url' }>
  hint: string
  help?: { label: string; url: string }
  verify(token: string, fields: Record<string, string>, invalid: typeof invalidBinding):
    Promise<Profile>
  /** Live channels pin their stable resource IDs on recheck. Only the
   * connector that is still polling may report an inconclusive probe. */
  probe?(saved: TokenGrant, invalid: typeof invalidBinding): Promise<Profile | 'retrying'>
}

export function invalidBinding(message: string): never {
  throw new HttpError(400, 'INVALID_BINDING', message)
}

export function parseBinding(method: TokenMethod, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalidBinding('请填写连接信息')
  const input = body as Record<string, unknown>
  function read(name: string) {
    const value = input[name] ?? ''
    if (typeof value !== 'string' || value.length > 8192 || /[\r\n\0]/.test(value)) {
      invalidBinding('请检查连接信息的格式')
    }
    return value.trim()
  }
  const token = read('token')
  if (!token) invalidBinding('请填写访问令牌')
  const fields = Object.fromEntries(method.fields.map(field => {
    const value = read(field.name)
    if (field.required && !value) invalidBinding('请填写' + field.label)
    return [field.name, value]
  }))
  return { token, fields }
}

export async function verifyBinding(method: TokenMethod, token: string, fields: Record<string, string>, saved?: TokenGrant) {
  try {
    const profile = saved && method.probe
      ? await method.probe(saved, invalidBinding)
      : await method.verify(token, fields, invalidBinding)
    if (profile === 'retrying') {
      if (!saved || !method.probe) invalidBinding('请先完成绑定')
      return 'retrying' as const
    }
    const { label, resourceIds, accountName } = profile
    if (saved && method.probe && (!resourceIds.length || resourceIds.length !== saved.resourceIds.length ||
      resourceIds.some((id, i) => !id || id !== saved.resourceIds[i]))) invalidBinding('账号已变化，请重新绑定')
    if (!label || label.includes(token) || accountName?.includes(token)) invalidBinding('无法确认账户信息')
    return { method: 'token' as const, accessToken: token, fields, label, resourceIds, accountName }
  } catch (error) {
    // Only explicit validation messages may reach the client. Never relay
    // upstream response bodies, request headers, or fetch exceptions.
    if (error instanceof HttpError) throw error
    throw new HttpError(502, 'VERIFY_FAILED', '无法验证连接，请检查网络、服务地址和访问权限')
  }
}

/** Connector failures carry safe metadata only, never upstream bodies or headers. */
export class AppRequestError extends Error {
  readonly code: string
  readonly kind: 'transient' | 'uncertain' | 'business'
  readonly retryAfterMs?: number

  constructor(message: string, kind: AppRequestError['kind'], response?: Response) {
    super(message)
    this.kind = kind
    this.code = response ? 'APP_HTTP_' + response.status : 'APP_NETWORK'
    const hint = response?.headers.get('retry-after')
    if (hint) {
      const ms = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now()
      if (Number.isSafeInteger(ms) && ms >= 0) this.retryAfterMs = ms
    }
  }
}

export async function fetchProfile(url: string, token: string, account?: string): Promise<unknown> {
  const authorization = account
    ? 'Basic ' + Buffer.from(account + ':' + token).toString('base64')
    : 'Bearer ' + token
  const response = await fetch(url, {
    headers: { authorization, accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(12000),
  }).catch(() => { throw new AppRequestError('读取服务暂时不可用', 'transient') })
  if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
    throw new AppRequestError('读取服务暂时不可用', 'transient', response)
  }
  if (response.status === 401 || response.status === 403 ||
      (response.status === 422 && (await response.json().catch(() => null))?.info === 'no permission')) {
    throw new HttpError(400, 'APP_ACCESS_DENIED', '验证失败，请检查账号、令牌和访问权限')
  }
  if (!response.ok) throw new Error('Profile unavailable')
  return response.json()
}
