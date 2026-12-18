import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { HttpError, HttpResult, type FlowxRequest, type ServerService } from '@flowx/server'

export interface AuthConfig {
  /** Single-user password.  Prefer passwordEnv. */
  password?: string
  /** Name of the environment variable holding the password. */
  passwordEnv?: string
  cookieName?: string
  /** Session lifetime in seconds; default 7 days. */
  sessionTtlSeconds?: number
}

const DEFAULT_COOKIE = 'flowx_auth'
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const equals = part.indexOf('=')
    if (equals < 0) continue
    const name = part.slice(0, equals).trim()
    const raw = part.slice(equals + 1).trim()
    try {
      result[name] = decodeURIComponent(raw)
    } catch {
      result[name] = raw
    }
  }
  return result
}

export const inject = ['server']

/**
 * Single-user password auth plugin.  It demonstrates the ctx.server access
 * check hook: when flowx-server's own token gate is disabled, this plugin is
 * what authorises browser requests.
 */
export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as AuthConfig
  const configuredPassword =
    typeof config.password === 'string'
      ? config.password
      : typeof config.passwordEnv === 'string'
        ? process.env[config.passwordEnv]
        : undefined
  if (typeof configuredPassword !== 'string' || configuredPassword.length === 0) {
    console.warn(
      '[flowx] flowx-auth is enabled but has no password/passwordEnv configured; auth is inactive',
    )
    return
  }

  const passwordDigest = digest(configuredPassword)
  const cookieName = config.cookieName ?? DEFAULT_COOKIE
  const ttlSeconds =
    typeof config.sessionTtlSeconds === 'number' && config.sessionTtlSeconds > 0
      ? Math.floor(config.sessionTtlSeconds)
      : DEFAULT_TTL_SECONDS
  const sessions = new Map<string, number>()

  const server: ServerService = ctx.server
  const validSession = (request: FlowxRequest): string | undefined => {
    const token = parseCookies(request.headers.cookie)[cookieName]
    if (!token) return undefined
    const expiresAt = sessions.get(token)
    if (expiresAt === undefined) return undefined
    if (expiresAt <= Date.now()) {
      sessions.delete(token)
      return undefined
    }
    return token
  }

  ctx.server.addAccessCheck((request) => validSession(request) !== undefined)

  server.route(
    'POST',
    '/auth/login',
    async (request) => {
      const body = request.body
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new HttpError(400, 'BAD_REQUEST', 'login body must be a JSON object { password }')
      }
      const candidate = (body as { password?: unknown }).password
      if (typeof candidate !== 'string') {
        throw new HttpError(400, 'BAD_REQUEST', 'password is required')
      }
      if (!timingSafeEqual(digest(candidate), passwordDigest)) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'wrong password')
      }
      const token = randomBytes(24).toString('hex')
      const expiresAt = Date.now() + ttlSeconds * 1000
      sessions.set(token, expiresAt)
      return HttpResult.json(
        { ok: true, expiresAt: new Date(expiresAt).toISOString() },
        {
          headers: {
            'set-cookie': `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ttlSeconds}`,
          },
        },
      )
    },
    { public: true },
  )

  server.route('POST', '/auth/logout', (request) => {
    const token = validSession(request)
    if (token) sessions.delete(token)
    return HttpResult.json(
      { ok: true },
      {
        headers: {
          'set-cookie': `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
        },
      },
    )
  })

  server.route('GET', '/auth/session', (request) => {
    const token = validSession(request)
    return { authenticated: token !== undefined }
  })

  const cleanup = setInterval(() => {
    const now = Date.now()
    for (const [token, expiresAt] of sessions) {
      if (expiresAt <= now) sessions.delete(token)
    }
  }, 60_000)
  cleanup.unref?.()
  ctx.effect(() => () => {
    clearInterval(cleanup)
    sessions.clear()
  })
}
