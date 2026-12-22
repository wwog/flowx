import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import { projectCatalog, type CatalogFilter } from './catalog.ts'
import { randomBytes } from 'node:crypto'
import type { Context, Disposer } from '@flowx/kernel'
import { HttpError, HttpResult, isLoopbackHost, type FlowxRequest } from '@flowx/server'
import { listenCallback } from './callback.ts'
import { connectionStore } from './store.ts'
import { readClients, type OAuthClient } from './clients.ts'
import { parseBinding, verifyBinding, type TokenMethod } from './token.ts'

export { fetchProfile, invalidBinding, type TokenMethod } from './token.ts'

interface Grant {
  accessToken: string
  /** Safe to display in the Apps list. */
  label: string
  resourceIds: string[]
  accountName?: string
  resourceNames?: Record<string, string>
}

interface OAuthGrant extends Grant {
  method?: 'oauth' // Existing OAuth grants predate the method field.
  issuer?: string
  clientId?: string
  writableResourceIds?: string[]
  redirectUri?: string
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
  workspaces?(grant: Connection): AppWorkspace[]
}

export interface AppWorkspace {
  site: string
  name: string
  account?: string
  reauthorize?: boolean
}

export interface AppProject {
  site: string
  key: string
  name: string
}

export interface AppIssueSummary {
  id: string
  title: string
  status?: string
  assignee?: string
  updated?: string
  type?: string
  kind?: string
  statusKey?: string
}

export interface AppIssue extends AppIssueSummary {
  description: string
}

export interface IssuePage {
  items: AppIssueSummary[]
  next?: string
}

export interface ProjectOptions {
  field: string
  site: string
  project: string
  issue: string
  search: string
  cursor: string
}

export interface ProjectConnector {
  options?(grant: Connection, request: ProjectOptions): Promise<{
    items: { value: string; label: string; description?: string }[]
    next?: string
  }>
  list(grant: Connection, site?: string): Promise<AppProject[]>
  /** Each stream pages independently in descending update order. */
  streams?: Record<string, string>
  issues?(grant: Connection, project: AppProject, cursor?: string, kind?: string, limit?: number): Promise<IssuePage>
  resolve(grant: Connection, site: string, key: string): Promise<AppProject>
  issue(grant: Connection, project: AppProject, id: string, kind?: string): Promise<AppIssue>
}

export interface OAuthMethod {
  /** Pin a configurable authorization server to the grant that it issued. */
  issuer?: string
  /** Dedicated loopback port. Omit to use the host HTTP route. */
  callbackPort?: number
  clientIdEnv?: string
  clientSecretEnv?: string
  authorize(input: { clientId: string; redirectUri: string; state: string }): URL
  exchange(input: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<OAuthGrant>
  refresh?(input: { clientId: string; clientSecret: string; connection: OAuthGrant }): Promise<OAuthGrant>
}

type CatalogTarget = { app: string; site?: string; project?: string }
type CatalogPage = ReturnType<ReturnType<typeof projectCatalog>['read']> & { site: string }

export interface AppsService {
  register(connector: Connector): Disposer
  /** Host-only. Returns a live grant, refreshing it when supported. */
  connection(id: string): Promise<Connection | undefined>
  projectSources(): Array<{ id: string; name: string }>
  projects(id: string): Promise<AppProject[]>
  project(id: string, site: string, key: string): Promise<AppProject>
  catalog(input: CatalogTarget & CatalogFilter): Promise<CatalogPage>
  sync(input: CatalogTarget & { full?: boolean }, signal: AbortSignal): Promise<CatalogPage>
  detail(input: CatalogTarget & { project: string; issue: string; kind?: string }): Promise<AppIssue & { site: string }>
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
  credentials?: OAuthClient
  receipt?: { ticket: string; status: Outcome }
  probeFailed?: boolean
  verifying?: symbol
  pending?: Attempt
  refreshing?: Promise<Connection | undefined>
}

type Outcome = 'connected' | 'cancelled' | 'failed' | 'invalid'

interface Attempt {
  ticket?: string
  state: string
  nonce: string
  until: number
  redirectUri: string
  close?: () => void
  timer?: NodeJS.Timeout
}

function finish(app: Registration, status: Outcome = 'invalid') {
  const pending = app.pending
  if (!pending) return
  if (pending.ticket) app.receipt = { ticket: pending.ticket, status }
  app.pending = undefined
  clearTimeout(pending.timer)
  pending.close?.()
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
function landing(origin: string, result: Outcome, clearCookie?: string, popup = false) {
  const nonce = random()
  const target = origin + '/#apps/' + result
  const body = popup
    ? `<p>请关闭此窗口，返回 flowx 查看授权结果。</p><script nonce="${nonce}">window.close()</script>`
    : `<meta http-equiv="refresh" content="0;url=${target}"><a href="${target}">返回 flowx Apps</a>`
  return HttpResult.html(`<!doctype html><html lang="zh"><meta charset="utf-8"><title>Apps</title>${body}</html>`, {
    headers: {
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`,
      ...(clearCookie ? { 'set-cookie': clearCookie } : {}),
    },
  })
}

export function apply(ctx: Context, raw: unknown, bundle?: URL) {
  const { dataDir, publicOrigin, useBundledClients } = raw as {
    dataDir: string; publicOrigin?: string; useBundledClients?: boolean
  }
  const clients = bundle && useBundledClients !== false ? readClients(bundle) : []
  const store = connectionStore(dataDir)
  const catalog = projectCatalog(dataDir)
  function replace(owner: string, grant?: Connection) {
    withTransaction(openFlowxDatabase(dataDir), () => {
      catalog.clear(owner)
      if (grant) store.save(owner, grant)
      else store.remove(owner)
    })
  }
  const apps = new Map<string, Registration>()
  function origin() {
    const url = new URL(publicOrigin ?? ctx.server.address()!.url)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname.replace(/^\[|\]$/g, '')))) {
      throw new HttpError(400, 'INVALID_ORIGIN', '请为 Apps 配置 HTTPS publicOrigin')
    }
    return url.origin
  }

  function callbackUri(app: Registration) {
    const uri = new URL(callbackPath(app.connector.id), origin())
    const port = app.connector.oauth?.callbackPort
    if (!publicOrigin && port !== undefined && uri.protocol === 'http:') uri.port = String(port)
    return uri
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
    if (!value || value.method === 'token') return value
    const { credentials, connector: { oauth } } = app
    if (value.issuer !== oauth?.issuer) return
    if (value.expiresAt > Date.now()) return value
    if (!credentials || !value.refreshToken || !oauth?.refresh) return
    if (value.clientId && value.clientId !== credentials.clientId) return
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

  function source(app: Registration, api: ProjectConnector, grant: Connection, target: CatalogTarget, signal?: AbortSignal) {
    if (app.probeFailed) throw new HttpError(409, 'NOT_BOUND', '请在 Apps 重新验证连接')
    const spaces = app.connector.workspaces?.(grant) ?? []
    const site = target.site || (spaces.length === 1 ? spaces[0].site : '')
    if (!api.issues || !spaces.some(item => item.site === site)) {
      throw new HttpError(400, 'INVALID_SITE', '请选择已连接的站点')
    }
    const { owner } = app
    return {
      owner, site, project: target.project || '', api, grant,
      current: () => !signal?.aborted && apps.get(target.app) === app && !app.probeFailed &&
        store.read(owner)?.accessToken === grant.accessToken,
    }
  }

  function accessCatalog<T>(input: CatalogTarget, read: (s: ReturnType<typeof source>) => T | Promise<T>, signal?: AbortSignal) {
    return query(input.app, async (api, grant) => {
      const app = apps.get(input.app)!
      return read(source(app, api, grant, input, signal))
    })
  }

  async function detail(s: ReturnType<typeof source>, id: string, kind?: string) {
    const project = await s.api.resolve(s.grant, s.site, s.project)
    const issue = await s.api.issue(s.grant, project, id, kind)
    if (s.current()) catalog.update({ ...s, project: project.key }, issue)
    return issue
  }

  const service: AppsService = {
    connection,
    projectSources: () => [...apps.values()].filter(a => a.connector.projects)
      .map(({ connector: { id, name } }) => ({ id, name })),
    projects: id => query(id, (api, grant) => api.list(grant)),
    project: (id, site, key) => query(id, (api, grant) => api.resolve(grant, site, key)),
    catalog: input => accessCatalog(input, s => ({ site: s.site, ...catalog.read(s, input) })),
    sync: (input, signal) => accessCatalog(input, async s => {
      signal.throwIfAborted()
      const successes = await catalog.start(s, !!input.full)
      signal.throwIfAborted()
      const page = catalog.read(s)
      if (!successes) throw new HttpError(502, 'SYNC_FAILED', page.warnings.join('、') || '同步已中断，请重试')
      return { site: s.site, ...page }
    }, signal),
    detail: input => accessCatalog(input, async s => {
      if (s.api.streams && !Object.hasOwn(s.api.streams, input.kind || '')) {
        throw new HttpError(400, 'INVALID_SELECTION', '请选择事项类别')
      }
      return { ...await detail(s, input.issue, input.kind || undefined), site: s.site }
    }),
    issue: (id, project, issueId) => query(id, (api, grant) => api.issue(grant, project, issueId)),
    register(connector) {
      const caller = ctx.kernel.currentFiber
      if (caller?.state !== 'applying') throw new Error('register apps during plugin apply()')
      const { id, oauth, token } = connector
      if (!oauth && !token) throw new Error('app needs a connection method')
      if (!/^[a-z][a-z0-9_-]*$/.test(id) || apps.has(id)) throw new Error('invalid or duplicate app id: ' + id)
      const port = oauth?.callbackPort
      if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
        throw new Error('Invalid OAuth callbackPort for ' + id)
      }
      const app: Registration = { connector, owner: caller.name + ':' + id }
      if (oauth) {
        const client = clients.find(item => item.plugin === caller.name && item.id === id && item.issuer === oauth.issuer)
        const clientId = client?.clientId ?? (oauth.clientIdEnv && process.env[oauth.clientIdEnv]?.trim())
        const clientSecret = client?.clientSecret ?? (oauth.clientSecretEnv && process.env[oauth.clientSecretEnv]?.trim())
        if (clientId && clientSecret) app.credentials = { clientId, clientSecret }
      }
      return caller.ctx.effect(() => {
        apps.set(id, app)
        return () => {
          finish(app)
          app.verifying = app.refreshing = undefined
          catalog.cancel(app.owner)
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
        redirectUri: app.connector.oauth && callbackUri(app).href,
        token: token && { fields: token.fields, hint: token.hint, help: token.help },
      }
      try {
        const grant = await connection(id)
        const saved = grant ?? store.read(app.owner)
        return {
          ...meta,
          status: app.probeFailed ? 'unverified' : grant ? 'connected' : saved ? 'expired' : 'disconnected',
          workspaces: grant && !app.probeFailed && app.connector.projects?.issues
            ? app.connector.workspaces?.(grant) : undefined,
          method: saved && (saved.method ?? 'oauth'), label: saved?.label,
          expiresAt: saved?.method === 'token' ? undefined : saved?.expiresAt,
        }
      } catch {
        return { ...meta, status: 'error' }
      }
    }))
  })

  // Resolve each selection against the active connection. No browser-supplied
  // upstream URL, project object or authorization header is forwarded.
  for (const action of ['projects', 'issues', 'issue', 'options', 'catalog']) {
    ctx.server.route('POST', '/api/apps/:id/' + action, req => {
      const app = resolveApp(req)
      const { connector } = app
      const body = req.body as Record<string, unknown> | undefined
      function field(name: string, max = 512) {
        const value = body?.[name] ?? ''
        if (typeof value !== 'string' || value.length > max) throw new HttpError(400, 'INVALID_SELECTION', '请选择有效的项目和事项')
        return value.trim()
      }
      const site = field('site', 2048)
      return query<unknown>(connector.id, async (api, grant) => {
        const target = { app: connector.id, site, project: field('project') }
        if (action === 'options' && body?.catalog === true) {
          const name = field('field')
          if (name === 'site') {
            return { items: (connector.workspaces?.(grant) ?? []).filter(w => w.site)
              .map(w => ({ value: w.site, label: w.name, description: w.account })) }
          }
          const s = source(app, api, grant, target)
          if (name === 'kind') return { items: Object.entries(api.streams ?? {}).map(([value, label]) => ({ value, label })) }
          if (name !== 'project' && name !== 'issue' && name !== 'type') {
            throw new HttpError(400, 'INVALID_SELECTION', '未知目录字段')
          }
          if (name !== 'project' && !s.project) throw new HttpError(400, 'INVALID_SELECTION', '请先选择项目')
          const kind = field('kind')
          if (name === 'issue' && api.streams && !Object.hasOwn(api.streams, kind)) {
            throw new HttpError(400, 'INVALID_SELECTION', '请先选择事项类别')
          }
          const offset = Number(field('cursor'))
          if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'INVALID_SELECTION', '分页位置无效')
          const page = catalog.read(s, { search: field('search'), offset, kind })
          if (name === 'type') return { items: page.types.map(value => ({ value, label: value })) }
          const items = page.items.map(row => row.key
            ? { value: row.key, label: row.key + ' · ' + row.name }
            : { value: row.id, label: row.id + ' · ' + row.title, description: row.status })
          return { items, next: offset + items.length < page.total ? String(offset + items.length) : undefined }
        }
        if (action === 'options') {
          if (!api.options) throw new HttpError(400, 'INVALID_SELECTION', '此应用不提供字段选项')
          return api.options(grant, {
            field: field('field'), site, project: field('project'), issue: field('issue'),
            search: field('search', 128), cursor: field('cursor', 8192),
          })
        }
        if (!api.issues || !connector.workspaces?.(grant).some(item => item.site === site)) {
          throw new HttpError(400, 'INVALID_SITE', '请重新选择已连接的站点')
        }
        if (action === 'catalog') {
          const mode = field('mode') || 'local'
          const limit = body?.limit ?? 30
          const offset = body?.offset ?? 0
          if (app.probeFailed) throw new HttpError(409, 'NOT_BOUND', '请在 Apps 重新验证连接')
          if (!['sync', 'local', 'full'].includes(mode) || typeof limit !== 'number' ||
            !Number.isInteger(limit) || limit < 1 || limit > 100 ||
            typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
            throw new HttpError(400, 'INVALID_SELECTION', '无效的同步选项')
          }
          const s = source(app, api, grant, target)
          const filter = { search: field('search'), limit, offset, type: field('type') }
          if (mode !== 'local') void catalog.start(s, mode === 'full').catch(() => {
            // The browser reads per-stream failures from the local catalog.
          })
          return catalog.read(s, filter)
        }
        if (action === 'projects') return api.list(grant, site)
        if (action === 'issue') return detail(source(app, api, grant, target), field('id'), field('kind') || undefined)
        const project = await api.resolve(grant, site, target.project)
        return api.issues(grant, project, field('cursor', 8192), field('kind') || undefined)
      })
    })
  }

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
    if (!probe) finish(app)
    try {
      const grant = await verifyBinding(method, token, fields)
      if (app.verifying !== attempt) throw new HttpError(409, 'SUPERSEDED', '连接已变更，请刷新后重试')
      if (probe && saved?.label === grant.label) store.save(app.owner, grant)
      else replace(app.owner, grant)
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

  async function complete(app: Registration, pending: Attempt, query: URLSearchParams, header?: string) {
    const { id, oauth } = app.connector
    const cookies = header?.split(/;\s*/)
    if (!app.credentials || !oauth || app.pending !== pending || pending.until <= Date.now() ||
      pending.state !== query.get('state') || !cookies?.includes('flowx_app_' + id + '=' + pending.nonce)) {
      return landing(origin(), 'invalid')
    }
    // Consume before network I/O. Release the port while the accepted
    // connection stays open to return the result of the exchange.
    pending.until = 0
    pending.close?.()
    pending.close = undefined
    const clear = cookie(id, '', pending.redirectUri.startsWith('https:'))
    const code = query.get('code')
    const respond = (status: Outcome) => {
      if (app.pending !== pending) return landing(origin(), 'invalid', undefined, !!pending.ticket)
      finish(app, status)
      return landing(origin(), status, clear, !!pending.ticket)
    }
    try {
      if (query.has('error') || !code) {
        const result = query.get('error') === 'access_denied' ? 'cancelled' : 'failed'
        return respond(result)
      }
      const grant = await oauth.exchange({ ...app.credentials, redirectUri: pending.redirectUri, code })
      if (app.pending !== pending) return respond('invalid')
      replace(app.owner, {
        ...grant, method: 'oauth', clientId: app.credentials.clientId,
        issuer: oauth.issuer, redirectUri: pending.redirectUri,
      })
      app.verifying = app.refreshing = undefined
      app.probeFailed = false
      return respond('connected')
    } catch {
      return respond('failed')
    }
  }

  ctx.server.route('POST', '/api/apps/:id/connect', async req => {
    const app = resolveApp(req)
    const { id, oauth } = app.connector
    if (!app.credentials || !oauth) throw new HttpError(409, 'NOT_CONFIGURED', '当前 Apps 插件未提供此应用的授权，请联系发布方')
    const uri = callbackUri(app)
    const pending: Attempt = {
      ticket: (req.body as { popup?: boolean })?.popup === true ? random() : undefined,
      state: random(), nonce: random(), until: Date.now() + ttl * 1000, redirectUri: '',
    }
    finish(app)
    app.receipt = undefined
    app.verifying = undefined
    app.pending = pending
    try {
      if (uri.origin !== origin()) {
        const close = await listenCallback(uri, (query, header) => complete(app, pending, query, header))
        if (app.pending !== pending) {
          close()
          throw new HttpError(409, 'SUPERSEDED', '连接已变更，请重试')
        }
        pending.close = close
      }
      pending.redirectUri = uri.href
      pending.timer = setTimeout(() => {
        if (app.pending === pending) finish(app)
      }, ttl * 1000).unref()
      const url = oauth.authorize({
        clientId: app.credentials.clientId, state: pending.state, redirectUri: pending.redirectUri,
      })
      if (url.protocol !== 'https:') throw new HttpError(400, 'INVALID_URL', '授权地址必须使用 HTTPS')
      req.response.setHeader('set-cookie', cookie(id, pending.nonce, uri.protocol === 'https:'))
      return { url: url.href, ticket: pending.ticket }
    } catch (error) {
      if (app.pending === pending) finish(app)
      throw error
    }
  })

  // Only the initiating page knows the ticket. It never enters the provider URL.
  ctx.server.route('POST', '/api/apps/:id/authorization', req => {
    const app = resolveApp(req)
    const body = req.body as { ticket?: string; cancel?: boolean }
    const ticket = body?.ticket
    if (ticket && app.pending?.ticket === ticket) {
      if (body.cancel !== true) return { status: 'pending' }
      finish(app, 'cancelled')
    }
    return { status: ticket && app.receipt?.ticket === ticket ? app.receipt.status : 'invalid' }
  })

  // Explicit publicOrigin deployments and connectors without a dedicated
  // callback port receive the redirect on the authenticated UI's origin.
  ctx.server.route('GET', '/api/apps/:id/callback', req => {
    const app = apps.get(req.params.id)
    const pending = app?.pending
    if (!app || !pending || pending.redirectUri !== origin() + callbackPath(req.params.id)) {
      return landing(origin(), 'invalid')
    }
    return complete(app, pending, req.query, req.headers.cookie)
  }, { public: true })

  ctx.server.route('POST', '/api/apps/:id/disconnect', req => {
    const app = resolveApp(req)
    finish(app)
    app.verifying = app.refreshing = undefined
    replace(app.owner)
    app.probeFailed = false
    return { ok: true }
  })
}
