import { randomBytes } from 'node:crypto'
import type { Context, Disposer } from '@flowx/kernel'
import { HttpError, HttpResult, isLoopbackHost, type FlowxRequest } from '@flowx/server'
import { connectionStore } from './store.ts'
import { parseBinding, verifyBinding, type TokenMethod } from './token.ts'

export { fetchProfile, invalidBinding, type TokenMethod } from './token.ts'

interface Grant {
  accessToken: string
  /** Safe to display in the Apps list. */
  label: string
  resourceIds: string[]
}

interface OAuthGrant extends Grant {
  method?: 'oauth' // Existing OAuth grants predate the method field.
  refreshToken?: string
  expiresAt: number
}

export type Connection = OAuthGrant | (Grant & {
  method: 'token'
  fields: Record<string, string>
})

export interface Connector {
  id: string
  name: string
  description: string
  category: string
  icon: { path: string; color: string }
  token?: TokenMethod
  oauth?: OAuthMethod
  projects?: ProjectConnector
}

export interface AppProject {
  site: string
  key: string
  name: string
}

export interface AppIssue {
  id: string
  title: string
  description: string
}

export interface ProjectConnector {
  list(grant: Connection): Promise<AppProject[]>
  resolve(grant: Connection, site: string, key: string): Promise<AppProject>
  issue(grant: Connection, project: AppProject, id: string): Promise<AppIssue>
}

interface OAuthMethod {
  clientIdEnv: string
  clientSecretEnv: string
  authorize(input: { clientId: string; redirectUri: string; state: string }): URL
  exchange(input: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<OAuthGrant>
  refresh?(input: { clientId: string; clientSecret: string; connection: OAuthGrant }): Promise<OAuthGrant>
}

export interface AppsService {
  register(connector: Connector): Disposer
  /** Host-only. Returns a live grant, refreshing it when supported. */
  connection(id: string): Promise<Connection | undefined>
  projectSources(): Array<{ id: string; name: string }>
  projects(id: string): Promise<AppProject[]>
  project(id: string, site: string, key: string): Promise<AppProject>
  issue(id: string, project: AppProject, issueId: string): Promise<AppIssue>
}

declare module '@flowx/kernel' {
  interface Context {
    apps: AppsService
  }
}

interface Registration {
  connector: Connector
  owner: string
  credentials?: { clientId: string; clientSecret: string }
  probeFailed?: boolean
  verifying?: symbol
  pending?: { state: string; nonce: string; until: number; redirectUri: string }
  refreshing?: Promise<Connection | undefined>
}

export const inject = ['server']

const ttl = 600
const random = () => randomBytes(32).toString('hex')
const callbackPath = (id: string) => '/api/apps/' + id + '/callback'

function cookie(id: string, value: string, secure: boolean) {
  return 'flowx_app_' + id + '=' + value + '; HttpOnly; SameSite=Lax; Path=' + callbackPath(id)
    + '; Max-Age=' + (value ? ttl : 0) + (secure ? '; Secure' : '')
}

// A document on our origin starts the next navigation so Strict login cookies
// work even when the provider redirected here from another site.
function landing(result: 'connected' | 'cancelled' | 'failed' | 'invalid', clearCookie?: string) {
  const target = '/#apps/' + result
  return HttpResult.html(`<!doctype html><html lang="zh"><meta charset="utf-8">
    <meta http-equiv="refresh" content="0;url=${target}"><title>Apps</title>
    <a href="${target}">返回 flowx Apps</a></html>`, {
    headers: {
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      ...(clearCookie ? { 'set-cookie': clearCookie } : {}),
    },
  })
}

export function apply(ctx: Context, raw: unknown) {
  const { dataDir, publicOrigin } = raw as { dataDir: string; publicOrigin?: string }
  const store = connectionStore(dataDir)
  const apps = new Map<string, Registration>()
  function origin() {
    const url = new URL(publicOrigin ?? ctx.server.address()!.url)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname.replace(/^\[|\]$/g, '')))) {
      throw new HttpError(400, 'INVALID_ORIGIN', '请为 Apps 配置 HTTPS publicOrigin')
    }
    return url.origin
  }

  function resolveApp(req: FlowxRequest) {
    const app = apps.get(req.params.id)
    if (!app) throw new HttpError(404, 'UNKNOWN_APP', '未找到该应用')
    if (req.headers['x-flowx-apps'] !== '1' || (req.headers.origin && req.headers.origin !== origin())) {
      throw new HttpError(403, 'INVALID_ORIGIN', '请从 flowx 的 Apps 页面发起操作，并检查 publicOrigin')
    }
    return app
  }

  async function connection(id: string) {
    const app = apps.get(id)
    if (!app) return
    const value = store.read(app.owner)
    if (!value || value.method === 'token' || value.expiresAt > Date.now()) return value
    const { credentials, connector: { oauth } } = app
    if (!credentials || !value.refreshToken || !oauth?.refresh) return
    // Rotating refresh tokens may only be redeemed once. A disconnect or
    // replacement invalidates the in-flight write as well as the cached grant.
    if (!app.refreshing) {
      const job = oauth.refresh({ ...credentials, connection: value }).then(next => {
        if (app.refreshing !== job) return
        store.save(app.owner, next)
        return next
      }).finally(() => {
        if (app.refreshing === job) app.refreshing = undefined
      })
      app.refreshing = job
    }
    return app.refreshing
  }

  async function query<T>(id: string, read: (projects: ProjectConnector, grant: Connection) => Promise<T>) {
    const app = apps.get(id)
    if (!app?.connector.projects) throw new HttpError(404, 'UNKNOWN_APP', '该应用不支持项目绑定')
    try {
      const grant = await connection(id)
      if (!grant) throw new HttpError(409, 'NOT_BOUND', '请先在 Apps 连接 ' + app.connector.name)
      const result = await read(app.connector.projects, grant)
      if (apps.get(id) !== app || store.read(app.owner)?.accessToken !== grant.accessToken) {
        throw new HttpError(409, 'SUPERSEDED', '连接已变更，请重试')
      }
      return result
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(502, 'PROJECT_FAILED', '读取项目失败，请检查项目编号、网络和应用权限')
    }
  }

  const service: AppsService = {
    connection,
    projectSources: () => [...apps.values()].filter(a => a.connector.projects)
      .map(({ connector: { id, name } }) => ({ id, name })),
    projects: id => query(id, (api, grant) => api.list(grant)),
    project: (id, site, key) => query(id, (api, grant) => api.resolve(grant, site, key)),
    issue: (id, project, issueId) => query(id, (api, grant) => api.issue(grant, project, issueId)),
    register(connector) {
      const caller = ctx.kernel.currentFiber
      if (caller?.state !== 'applying') throw new Error('register apps during plugin apply()')
      const { id, oauth, token } = connector
      if (!oauth && !token) throw new Error('app needs a connection method')
      if (!/^[a-z][a-z0-9_-]*$/.test(id) || apps.has(id)) throw new Error('invalid or duplicate app id: ' + id)
      const clientId = oauth && process.env[oauth.clientIdEnv]?.trim()
      const clientSecret = oauth && process.env[oauth.clientSecretEnv]?.trim()
      const app: Registration = {
        connector, owner: caller.name + ':' + id,
        credentials: clientId && clientSecret ? { clientId, clientSecret } : undefined,
      }
      return caller.ctx.effect(() => {
        apps.set(id, app)
        return () => {
          app.verifying = app.pending = app.refreshing = undefined
          apps.delete(id)
        }
      })
    },
  }
  ctx.provide('apps', service)

  ctx.server.route('GET', '/api/apps', async () => {
    return Promise.all([...apps.values()].map(async app => {
      const { id, name, description, category, icon, token } = app.connector
      const meta = {
        id, name, description, category, icon, oauth: !!app.credentials,
        token: token && { fields: token.fields, hint: token.hint, help: token.help },
      }
      try {
        const grant = await connection(id)
        const saved = grant ?? store.read(app.owner)
        return {
          ...meta,
          status: app.probeFailed ? 'unverified' : grant ? 'connected' : saved ? 'expired' : 'disconnected',
          method: saved && (saved.method ?? 'oauth'), label: saved?.label,
          expiresAt: saved?.method === 'token' ? undefined : saved?.expiresAt,
        }
      } catch {
        return { ...meta, status: 'error' }
      }
    }))
  })

  async function verify(req: FlowxRequest, probe: boolean) {
    const app = resolveApp(req)
    const method = app.connector.token
    if (!method) throw new HttpError(409, 'NO_TOKEN_METHOD', '该应用不支持令牌绑定')
    const saved = probe ? store.read(app.owner) : undefined
    if (probe && saved?.method !== 'token') throw new HttpError(409, 'NOT_BOUND', '尚未绑定令牌')
    // A probe always uses the original destination and credentials together.
    const { token, fields } = saved?.method === 'token'
      ? { token: saved.accessToken, fields: saved.fields }
      : parseBinding(method, req.body)
    const attempt = Symbol()
    app.verifying = attempt
    if (!probe) app.pending = undefined
    try {
      const grant = await verifyBinding(method, token, fields)
      if (app.verifying !== attempt) throw new HttpError(409, 'SUPERSEDED', '连接已变更，请刷新后重试')
      store.save(app.owner, grant)
      app.refreshing = undefined
      app.probeFailed = false
      return { ok: true }
    } catch (error) {
      if (probe && app.verifying === attempt) app.probeFailed = true
      throw error
    } finally {
      if (app.verifying === attempt) app.verifying = undefined
    }
  }

  ctx.server.route('POST', '/api/apps/:id/bind', req => verify(req, false))
  ctx.server.route('POST', '/api/apps/:id/probe', req => verify(req, true))

  ctx.server.route('POST', '/api/apps/:id/connect', req => {
    const app = resolveApp(req)
    if (!app.credentials || !app.connector.oauth) throw new HttpError(409, 'NOT_CONFIGURED', '请先由部署方配置 OAuth 应用')
    const { id } = app.connector
    const redirectUri = origin() + callbackPath(id)
    const state = random()
    const nonce = random()
    const url = app.connector.oauth.authorize({ clientId: app.credentials.clientId, state, redirectUri })
    if (url.protocol !== 'https:') throw new HttpError(400, 'INVALID_URL', '授权地址必须使用 HTTPS')
    app.verifying = undefined
    app.pending = { state, nonce, until: Date.now() + ttl * 1000, redirectUri }
    req.response.setHeader('set-cookie', cookie(id, nonce, redirectUri.startsWith('https:')))
    return { url: url.href }
  })

  ctx.server.route('GET', '/api/apps/:id/callback', async req => {
    const { id } = req.params
    const app = apps.get(id)
    const pending = app?.pending
    const cookies = req.headers.cookie?.split(/;\s*/)
    if (!app?.credentials || !app.connector.oauth || !pending || pending.until <= Date.now() ||
      pending.state !== req.query.get('state') || !cookies?.includes('flowx_app_' + id + '=' + pending.nonce)) {
      return landing('invalid')
    }
    // Consume before network I/O. Keep the attempt identity for conditional writes.
    pending.state = ''
    pending.until = 0
    const clear = cookie(id, '', pending.redirectUri.startsWith('https:'))
    const code = req.query.get('code')
    try {
      if (req.query.has('error') || !code) return landing('cancelled', clear)
      const grant = await app.connector.oauth.exchange({ ...app.credentials, redirectUri: pending.redirectUri, code })
      if (app.pending !== pending) return landing('invalid')
      store.save(app.owner, grant)
      app.verifying = app.refreshing = undefined
      app.probeFailed = false
      return landing('connected', clear)
    } catch {
      return app.pending === pending ? landing('failed', clear) : landing('invalid')
    } finally {
      if (app.pending === pending) app.pending = undefined
    }
  }, { public: true })

  ctx.server.route('POST', '/api/apps/:id/disconnect', req => {
    const app = resolveApp(req)
    app.verifying = app.pending = app.refreshing = undefined
    store.remove(app.owner)
    app.probeFailed = false
    return { ok: true }
  })
}
