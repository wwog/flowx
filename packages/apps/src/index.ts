import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Context, Disposer } from '@flowx/kernel'
import { HttpError, HttpResult, isLoopbackHost, type FlowxRequest } from '@flowx/server'
import { listenCallback, openBrowser } from './callback.ts'
import { SubscriptionCache, type AiSubscription } from './subscription.ts'
import { connectionStore } from './store.ts'
import { channelHealth } from './channel-health.ts'
import { readClients, type OAuthClient } from './clients.ts'
import { parseBinding, verifyBinding, type TokenMethod } from './token.ts'

export { AppRequestError, fetchProfile, invalidBinding, type TokenMethod } from './token.ts'

interface Grant {
  /** Safe to display in the Apps list. */
  label: string
  resourceIds: string[]
  accountName?: string
  resourceNames?: Record<string, string>
}

export interface OAuthGrant extends Grant {
  accessToken: string
  /** Connector-private metadata encrypted with the device grant. */
  deviceFields?: Record<string, string>
  writableResourceIds?: string[]
  refreshToken?: string
  expiresAt: number
}

interface OAuthConnection extends OAuthGrant {
  method: 'oauth'
  issuer?: string
  clientId: string
  redirectUri: string
}

export interface ScanGrant extends Grant {
  method: 'qr'
  sessionId: string
  fields: Record<string, string>
  accessToken?: never
}

export type Connection = OAuthConnection | ScanGrant | (Grant & {
  accessToken: string
  method: 'token'
  fields: Record<string, string>
})

export interface Scan {
  image: string
  expires: number
  poll(signal: AbortSignal, pin?: string): Promise<0 | 1 | 3 | ScanApproval>
}

interface ScanApproval {
  grant: ScanGrant
  /** Called inside the binding transaction, after the final ticket check. */
  bind?(): void
  finish(connected: boolean): void
}

export type { AiQuota, AiSubscription } from './subscription.ts'

export interface Connector {
  qr?: {
    hint?: string
    scanner?: string
    environment?: boolean
    projects?(): { id: string; name: string; cwd: string }[]
    start(options: { dev: boolean; project?: string; signal: AbortSignal }): Promise<Scan>
    /** A live connector may keep its binding usable while it retries a transient failure. */
    probe(grant: ScanGrant): Promise<void | 'retrying'>
    profile?(grant: ScanGrant): Promise<Pick<Grant, 'label' | 'accountName'> & { unverified?: boolean }>
  }
  id: string
  name: string
  description: string
  category: string
  /** The client must provide apps.view.<view> for the connected app. */
  view: string
  /** Local PNG or SVG packaged with the connector. Omit to use the default Apps icon. */
  icon?: URL
  /** A local tool manages its own credentials. Probe without starting a job. */
  local?: () => Promise<void>
  /** Display-safe data read only when the connected local app's view is opened. */
  localDetails?: () => Promise<unknown>
  /** Provider-native memory only. Never changes the runtime Wiki. */
  agentMemory?(change?: { scope: 'personal' | 'ordinary'; enabled: boolean | null }): {
    personal: boolean; ordinary: boolean | null
  }
  /** One read for both the quota summary and the optional local details view. */
  aiSubscription?(signal: AbortSignal): Promise<AiSubscription>
  agentChat?(grant: Connection): { project: string; chat: string } | undefined
  diagnostics?: ReturnType<typeof channelHealth>['diagnostics']
  token?: TokenMethod
  oauth?: OAuthMethod
  device?: DeviceMethod
  onReset?(): void
  /** Without distinct workspaces, the category shows one entry for the account. */
  workspaces?(grant: Connection): AppWorkspace[]
  /** Validate local references against the saved grant without refreshing it. */
  checkConfig?(grant: Connection, config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>): string | undefined
}

export interface AppWorkspace {
  site: string
  name: string
  account?: string
  reauthorize?: boolean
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
  refresh?(input: { clientId: string; clientSecret: string; connection: OAuthConnection }): Promise<OAuthConnection>
}

interface DeviceSession {
  expires: number
  wait(): Promise<OAuthGrant | undefined>
}

interface DeviceProvider {
  clientId: string
  issuer: string
  refresh(connection: OAuthConnection): Promise<OAuthGrant>
  probe(connection: OAuthConnection): Promise<void>
}

export type DeviceMethod = DeviceProvider & ({
  nativeHint?: never
  start(signal: AbortSignal): Promise<DeviceSession & { url: URL; userCode: string }>
} | {
  /** Local-only. The connector launches its own trusted client on the host. */
  nativeHint: string
  start(signal: AbortSignal, previous?: OAuthConnection): Promise<DeviceSession>
})

export interface AppsService {
  channelHealth: typeof channelHealth
  register(connector: Connector, clearData?: () => void): Disposer
  /** Public connector metadata only. Do not refresh credentials or probe accounts. */
  listConnectors(): { plugin: string; id: string; name: string; description: string; bound: boolean; messaging: boolean }[]
  /** Share a local availability check with an operation using the same process. */
  checkLocal<T>(connector: Connector, check: () => Promise<T>, signal?: AbortSignal): Promise<T>
  /** Host-only. Returns a live grant, refreshing it when supported. */
  connection(id: string): Promise<Connection | undefined>
  /** A failed probe preserves the binding. An unloaded connector has unknown status. */
  hasBinding(id: string): boolean | undefined
  /** Host-only identity of a binding. Changes on reconnect, not token refresh. */
  bindingEpoch(id: string): string | undefined
  checkBinding(id: string, config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>): string | undefined
  isCurrent(id: string, grant: Connection): boolean
  /** Restore a QR session synchronously before workflow recovery. */
  savedScan(connector: Connector): ScanGrant | undefined
  /** Commit private polling state only for the registered QR connector's current grant. */
  updateScanFields(connector: Connector, grant: Connection, fields: Record<string, string>): void
  checkRequest(req: FlowxRequest): void
}

declare module '@flowx/kernel' {
  interface Context {
    apps: AppsService
  }
}

interface Registration {
  connector: Connector
  plugin: string
  clearData?: () => void
  owner: string
  credentials?: OAuthClient
  tokenMethod?: TokenMethod
  receipt?: { ticket: string; status: Outcome; message?: string }
  probeFailed?: boolean
  subscription?: SubscriptionCache
  bindingEpoch: string
  verifying?: symbol
  pending?: ScanAttempt | OAuthAttempt | DeviceAttempt
  refreshing?: Promise<Connection | undefined>
}

function resetSubscription(app: Registration) {
  app.subscription?.dispose()
  app.subscription = undefined
}

function resetBinding(app: Registration) {
  resetSubscription(app)
  app.refreshing = app.verifying = undefined
  app.bindingEpoch = random()
  app.probeFailed = false
}

function subscription(app: Registration) {
  return app.subscription ??= new SubscriptionCache(signal => app.connector.aiSubscription!(signal))
}

function waitForRefresh(req: FlowxRequest) {
  return (req.body as { wait?: boolean } | undefined)?.wait === true
}

type Outcome = 'connected' | 'cancelled' | 'failed' | 'invalid'

interface Attempt {
  ticket: string
  timer?: NodeJS.Timeout
}

interface DeviceAttempt extends Attempt {
  method: 'device'
  controller: AbortController
}

interface ScanAttempt extends Attempt {
  method: 'qr'
  controller: AbortController
  code?: Scan
  polling?: boolean
}

interface OAuthAttempt extends Attempt {
  method: 'oauth'
  launch?: { key: string; url: string }
  state: string
  nonce: string
  until: number
  redirectUri: string
  close?: () => void
}

function matches(current: Connection | undefined, grant: Connection) {
  if (current?.method !== grant.method) return false
  return current.method === 'qr' ? grant.method === 'qr' && current.sessionId === grant.sessionId
    : current.accessToken === grant.accessToken
}

// An app has at most one interactive authorization. Drop its identity before
// closing resources, so a late callback cannot affect the next attempt.
function finish(app: Registration, status: Outcome = 'invalid', message?: string) {
  const pending = app.pending
  if (!pending) return
  app.pending = undefined
  clearTimeout(pending.timer)
  if (pending.method === 'qr') {
    if (status !== 'connected') pending.controller.abort()
  } else {
    app.receipt = { ticket: pending.ticket, status, message }
    if (pending.method === 'device') pending.controller.abort()
    else pending.close?.()
  }
}

function begin<T extends ScanAttempt | OAuthAttempt | DeviceAttempt>(app: Registration, attempt: T): T {
  finish(app)
  app.verifying = undefined
  app.pending = attempt
  return attempt
}

export const inject = ['server']

const defaultIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#64748b">
  <rect x="2" y="2" width="9" height="9" rx="2"/>
  <rect x="13" y="2" width="9" height="9" rx="2"/>
  <rect x="2" y="13" width="9" height="9" rx="2"/>
  <rect x="13" y="13" width="9" height="9" rx="2"/>
</svg>`

const ttl = 600
const random = () => randomBytes(32).toString('hex')
const callbackPath = (id: string) => '/api/apps/' + id + '/callback'

function cookie(id: string, value: string, secure: boolean) {
  return 'flowx_app_' + id + '=' + value + '; HttpOnly; SameSite=Lax; Path=' + callbackPath(id)
    + '; Max-Age=' + (value ? ttl : 0) + (secure ? '; Secure' : '')
}

function landing(result: Outcome, clearCookie?: string) {
  const nonce = random()
  const message = { connected: '授权成功', cancelled: '已取消授权', failed: '授权失败', invalid: '授权请求已失效' }[result]
  const body = `<p>${message}。请关闭此页面，返回 Flowx。</p><script nonce="${nonce}">window.close()</script>`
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
  function replace(app: Registration, grant?: Connection, bind?: () => void) {
    const { owner } = app
    withTransaction(openFlowxDatabase(dataDir), () => {
      bind?.()
      if (grant) store.save(owner, grant)
      else store.remove(owner)
      app.clearData?.()
      app.connector.onReset?.()
    })
    resetBinding(app)
    queueMicrotask(() => ctx.emit('flowx/bindings-changed'))
  }
  const apps = new Map<string, Registration>()
  ctx.on('flowx/bindings-changed', () => ctx.emit('flowx/client-invalidate', 'app-bindings'))
  ctx.on('flowx/subscription-changed', (connector: Connector) => {
    const app = apps.get(connector.id)
    if (app?.connector === connector && app.subscription?.invalidate()) {
      ctx.emit('flowx/client-invalidate', 'app-quota:' + connector.id)
    }
  })
  function origin() {
    const url = new URL(publicOrigin ?? ctx.server.address()!.url)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname.replace(/^\[|\]$/g, '')))) {
      throw new HttpError(400, 'INVALID_ORIGIN', '请为应用配置 HTTPS publicOrigin')
    }
    return url.origin
  }

  function callbackUri(app: Registration) {
    const uri = new URL(callbackPath(app.connector.id), origin())
    const port = app.connector.oauth?.callbackPort
    if (!publicOrigin && port !== undefined && uri.protocol === 'http:') uri.port = String(port)
    return uri
  }

  function checkRequest({ headers, listener }: FlowxRequest, subscriptionRead = false) {
    // Only subscription reads may use the paired listener's origin. Keep
    // connection management and OAuth tied to the configured Apps origin.
    const wrongOrigin = subscriptionRead && listener?.device
      ? headers.origin !== listener.origin
      : headers.origin && headers.origin !== origin()
    if (headers['x-flowx-apps'] !== '1' || wrongOrigin) {
      throw new HttpError(403, 'INVALID_ORIGIN', '请从 flowx 的应用页面发起操作，并检查 publicOrigin')
    }
  }

  function post(action: string, handler: (app: Registration, req: FlowxRequest) => unknown) {
    ctx.server.route('POST', '/api/apps/:id/' + action, req => {
      const app = apps.get(req.params.id)
      if (!app) throw new HttpError(404, 'UNKNOWN_APP', '未找到该应用')
      checkRequest(req, action === 'details' && !!app.connector.aiSubscription)
      return handler(app, req)
    })
  }

  // Looking at a binding while editing must never refresh credentials or contact the provider.
  function binding(app: Registration, value: Connection) {
    if (value.method === 'token') return { value }
    if (value.method === 'qr') return app.connector.qr ? { value } : undefined
    const { credentials, connector: { oauth } } = app
    const device = app.connector.device
    if (device) {
      if (value.issuer !== device.issuer || value.clientId !== device.clientId) return
      if (value.expiresAt > Date.now() + 30_000) return { value }
      if (!value.refreshToken) return
      return { value, refresh: async () => ({ ...value, ...await device.refresh(value) }) }
    }
    if (value.method !== 'oauth' || value.issuer !== oauth?.issuer) return
    if (value.expiresAt > Date.now()) return { value }
    if (!credentials || !value.refreshToken || !oauth?.refresh) return
    if (value.clientId !== credentials.clientId) return
    return { value, refresh: () => oauth.refresh!({ ...credentials, connection: value }) }
  }

  async function connection(id: string) {
    const app = apps.get(id)
    if (!app || app.connector.local) return
    const value = store.read(app.owner)
    const current = value && binding(app, value)
    if (!current?.refresh) return current?.value
    // Rotating refresh tokens may only be redeemed once. A disconnect or
    // replacement invalidates the in-flight write as well as the cached grant.
    if (!app.refreshing) {
      const job = current.refresh().then(next => {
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

  // Independent local callers may share a connection. Only the newest check
  // publishes status. A rebind or disconnect invalidates every prior caller.
  async function checked<T>(app: Registration, check: () => Promise<T>, commit: (result: T) => void | 'retrying',
    probe: boolean, signal?: AbortSignal) {
    const epoch = app.bindingEpoch
    const wasFailed = app.probeFailed
    const attempt = app.verifying = Symbol()
    try {
      const result = await check()
      signal?.throwIfAborted()
      if (app.bindingEpoch !== epoch || apps.get(app.connector.id) !== app ||
          (!app.connector.local && app.verifying !== attempt)) {
        throw new HttpError(409, 'SUPERSEDED', '连接已变更，请重试')
      }
      // An inconclusive check must neither tear down a live binding nor
      // reactivate one disabled by a previously confirmed failure.
      if (app.verifying === attempt && commit(result) !== 'retrying') app.probeFailed = false
      return result
    } catch (error) {
      if (probe && !signal?.aborted && app.verifying === attempt) {
        resetSubscription(app)
        app.probeFailed = true
      }
      throw error
    } finally {
      if (app.verifying === attempt) app.verifying = undefined
      if (wasFailed !== app.probeFailed) ctx.emit('flowx/bindings-changed')
    }
  }

  async function checkLocal<T>(connector: Connector, check: () => Promise<T>, reconnect: boolean, signal?: AbortSignal) {
    const app = apps.get(connector.id)
    if (!connector.local || app?.connector !== connector) throw new HttpError(409, 'NO_LOCAL_APP', '未找到本机应用')
    if (!reconnect && store.local(app.owner) === false) {
      throw new HttpError(409, 'LOCAL_DISCONNECTED', connector.name + ' 已断开，请在「应用」重新连接')
    }
    if (reconnect) {
      resetSubscription(app)
      app.bindingEpoch = random()
    }
    return checked(app, check, () => {
      if (!store.local(app.owner)) {
        store.setLocal(app.owner, true)
        queueMicrotask(() => ctx.emit('flowx/bindings-changed'))
      }
    }, true, signal)
  }

  function reconnectionNotice(app: Registration) {
    const id = app.connector.id
    if (!service.hasBinding(id)) return {}
    const paused = ctx.workflows?.takeReadyWorkflows({ kind: 'app', name: id })
    return paused?.length ? { workflowsToEnable: paused } : {}
  }

  async function verifyLocal(app: Registration, reconnect: boolean) {
    try {
      await checkLocal(app.connector, app.connector.local!, reconnect)
      return { ok: true, ...reconnect && reconnectionNotice(app) }
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(503, 'LOCAL_UNAVAILABLE', error instanceof Error ? error.message : '无法访问本机应用')
    }
  }

  const service: AppsService = {
    connection, checkRequest, channelHealth,
    listConnectors() {
      return Array.from(apps.values(), ({ plugin, connector: { id, name, description, agentChat } }) =>
        ({ plugin, id, name, description, bound: !!service.hasBinding(id), messaging: !!agentChat }))
    },
    hasBinding(id) {
      const app = apps.get(id)
      if (!app) return
      // A local tool can be used before its first check. Only an explicit disconnect blocks it.
      return app.connector.local ? store.local(app.owner) !== false : store.has(app.owner)
    },
    bindingEpoch(id) { return apps.get(id)?.bindingEpoch },
    checkBinding(id, config, dynamic) {
      const app = apps.get(id)
      if (!app) return `找不到应用「${id}」，请启用对应插件`
      const { connector } = app
      if (connector.local) {
        if (!service.hasBinding(id)) return `${connector.name} 已断开，请在「应用」重新连接`
        if (app.probeFailed) return `${connector.name} 连接不可用，请在「应用」重新检测`
        return
      }
      const grant = store.read(app.owner)
      if (!grant) return `${connector.name} 未绑定，请在「应用」连接`
      if (app.probeFailed || !binding(app, grant)) {
        return `${connector.name} 连接不可用，请在「应用」重新连接`
      }
      return connector.checkConfig?.(grant, config, dynamic)
    },
    checkLocal: (connector, check, signal) => checkLocal(connector, check, false, signal),
    isCurrent(id, grant) {
      const app = apps.get(id)
      return !!app && !app.connector.local && !app.probeFailed && matches(store.read(app.owner), grant)
    },
    savedScan(connector) {
      const app = apps.get(connector.id)
      if (!connector.qr || app?.connector !== connector) throw new Error('Invalid QR connector')
      const current = store.read(app.owner)
      return current?.method === 'qr' ? current : undefined
    },
    updateScanFields(connector, grant, fields) {
      const current = service.savedScan(connector)
      if (!current || !matches(current, grant)) throw new Error('Stale QR grant')
      const app = apps.get(connector.id)!
      store.save(app.owner, { ...current, fields: { ...current.fields, ...fields } })
    },
    register(connector, clearData) {
      const caller = ctx.kernel.applyingFiber('ctx.apps.register')
      const { id, oauth, token, icon } = connector
      if (!oauth && !token && !connector.local && !connector.qr && !connector.device) throw new Error('app needs a connection method')
      if (connector.device && (connector.local || oauth || token || connector.qr)) throw new Error('Device OAuth is exclusive')
      if (connector.local && (oauth || token || connector.qr)) throw new Error('local apps manage their own credentials')
      if (connector.localDetails && !connector.local) throw new Error('local details require a local app')
      if (!/^[a-z][a-z0-9_-]*$/.test(id) || apps.has(id)) throw new Error('invalid or duplicate app id: ' + id)
      if (typeof connector.category !== 'string' || !connector.category.trim()) throw new Error('app needs a category: ' + id)
      if (typeof connector.view !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(connector.view)) {
        throw new Error('app needs a valid category view: ' + id)
      }
      if (icon !== undefined && (icon?.protocol !== 'file:' || !/\.(png|svg)$/.test(icon.pathname))) {
        throw new Error('app needs a local PNG or SVG icon: ' + id)
      }
      const port = oauth?.callbackPort
      if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
        throw new Error('Invalid OAuth callbackPort for ' + id)
      }
      const app: Registration = { connector, plugin: caller.name, clearData, owner: caller.name + ':' + id, bindingEpoch: random() }
      if (oauth) {
        const client = clients.find(item => item.plugin === caller.name && item.id === id && item.issuer === oauth.issuer)
        const clientId = client?.clientId ?? (oauth.clientIdEnv && process.env[oauth.clientIdEnv]?.trim())
        const clientSecret = client?.clientSecret ?? (oauth.clientSecretEnv && process.env[oauth.clientSecretEnv]?.trim())
        if (clientId && clientSecret) app.credentials = { clientId, clientSecret }
      }
      if (token && !(token.onlyWithoutOAuth && app.credentials)) app.tokenMethod = token
      return caller.ctx.effect(() => {
        apps.set(id, app)
        return () => {
          finish(app)
          resetSubscription(app)
          app.refreshing = app.verifying = undefined
          apps.delete(id)
        }
      })
    },
  }
  ctx.provide('apps', service)

  ctx.server.route('GET', '/api/apps/:id/diagnostics', ({ params }) => {
    const diagnostics = apps.get(params.id)?.connector.diagnostics
    if (!diagnostics) throw new HttpError(404, 'NO_DIAGNOSTICS', '该应用没有连接记录')
    return diagnostics()
  })

  ctx.server.route('GET', '/api/apps/:id/icon', ({ params }) => {
    const app = apps.get(params.id)
    if (!app) throw new HttpError(404, 'UNKNOWN_APP', '未找到该应用')
    const { icon } = app.connector
    return new HttpResult(icon ? readFileSync(icon) : defaultIcon, {
      headers: {
        'content-type': icon?.pathname.endsWith('.png') ? 'image/png' : 'image/svg+xml',
        'cache-control': 'private, max-age=3600',
      },
    })
  })

  ctx.server.route('GET', '/api/apps', async req => {
    const localOnly = req.query.get('local') === '1'
    return Promise.all([...apps.values()].map(async app => {
      const { id, name, description, category, view } = app.connector
      const token = app.tokenMethod
      const meta = {
        id, plugin: app.plugin, name, description, category, view, icon: `/api/apps/${id}/icon`, oauth: !!app.credentials || !!app.connector.device,
        device: app.connector.device && true,
        nativeHint: app.connector.device?.nativeHint,
        qr: app.connector.qr && true,
        scanHint: app.connector.qr?.hint, scanner: app.connector.qr?.scanner,
        scanEnvironment: app.connector.qr?.environment,
        projects: app.connector.qr?.projects?.(),
        redirectUri: app.connector.oauth && callbackUri(app).href,
        token: token && { fields: token.fields, hint: token.hint, help: token.help },
      }
      try {
        if (app.connector.local) {
          const enabled = store.local(app.owner)
          return { ...meta, method: 'local', agentMemory: app.connector.agentMemory?.(),
            status: enabled === false ? 'disconnected'
            : app.probeFailed ? 'unverified' : enabled ? 'connected' : 'disconnected' }
        }
        // Navigation prefetch must not rotate OAuth tokens or contact profile services.
        const local = localOnly ? store.read(app.owner) : undefined
        let grant = localOnly ? local && binding(app, local)?.value : await connection(id)
        let unverified = false
        if (!localOnly && grant?.method === 'qr' && app.connector.qr?.profile) {
          const profile = await app.connector.qr.profile(grant)
          const { label, accountName } = profile
          unverified = !!profile.unverified
          if (apps.get(id) !== app || !matches(store.read(app.owner), grant)) {
            return { ...meta, status: 'disconnected' }
          }
          grant = { ...grant, label, accountName }
        }
        const saved = grant ?? (localOnly ? local : store.read(app.owner))
        const route = grant && app.connector.agentChat?.(grant)
        return {
          ...meta,
          agentChat: route ? ctx.agents?.channelChat(route.chat) : undefined,
          status: saved?.method === 'qr' && !app.connector.qr ? 'unavailable'
            : app.probeFailed || unverified ? 'unverified' : grant ? 'connected' : saved ? 'expired' : 'disconnected',
          workspaces: grant && !app.probeFailed && !unverified
            ? app.connector.workspaces?.(grant) : undefined,
          method: saved?.method, label: saved?.label,
          expiresAt: saved?.method === 'oauth' ? saved.expiresAt : undefined,
        }
      } catch {
        return { ...meta, status: 'error' }
      }
    }))
  })

  ctx.server.route('POST', '/api/apps/quotas', async req => {
    checkRequest(req, true)
    const wait = waitForRefresh(req)
    const id = (req.body as { id?: string } | undefined)?.id
    const connected = (app: Registration) => {
      if (app.probeFailed) return false
      if (app.connector.local) return store.local(app.owner) === true
      const grant = store.read(app.owner)
      return grant && binding(app, grant)
    }
    const providers = [...apps.values()].filter(app =>
      (id === undefined || app.connector.id === id) && app.connector.aiSubscription && connected(app))
    const results = await Promise.all(providers.map(async app => {
      const cache = subscription(app)
      const { id, name } = app.connector
      const state = await cache.read(wait)
      const value = state.data
        ? { id, name, quota: state.data.quota ?? null, ...(state.stale && { stale: true }) }
        : { id, name, unavailable: true }
      return { app, cache, state, value }
    }))
    const current = results.filter(({ app, cache }) => apps.get(app.connector.id) === app
      && app.subscription === cache && connected(app))
    if (current.some(({ state }) => state.refreshing)) req.response.setHeader('x-flowx-refreshing', '1')
    if (current.length) req.response.setHeader('x-flowx-next-read', Math.min(...current.map(({ state }) => state.nextRead)))
    return current.map(({ value }) => value)
  })

  post('agent-memory', (app, req) => {
    const { agentMemory, id } = app.connector
    if (!agentMemory) throw new HttpError(404, 'NOT_SUPPORTED', '该应用没有原生记忆配置')
    if (!req.body) return agentMemory()
    const { scope, enabled } = req.body as Record<string, unknown>
    if ((scope !== 'personal' && scope !== 'ordinary') ||
        typeof enabled !== 'boolean' && !(scope === 'ordinary' && enabled === null)) {
      throw new HttpError(400, 'INVALID_INPUT', '请选择原生记忆设置')
    }
    const settings = agentMemory({ scope, enabled })
    ctx.emit('flowx/client-invalidate', 'app-memory:' + id)
    return settings
  })

  post('details', async (app, req) => {
    const { local, localDetails, aiSubscription } = app.connector
    if (!local || (!localDetails && !aiSubscription)) throw new HttpError(404, 'NO_DETAILS', '此应用未提供本机详情')
    if (!store.local(app.owner) || app.probeFailed) throw new HttpError(409, 'NOT_CONNECTED', '请先连接并验证本机应用')
    const epoch = app.bindingEpoch
    const unavailable = () => new HttpError(503, 'DETAILS_UNAVAILABLE', '无法读取应用详情，请重新检测本机连接')
    let result: unknown
    if (aiSubscription) {
      const cache = subscription(app)
      const state = await cache.read(waitForRefresh(req))
      if (app.subscription !== cache) throw new HttpError(409, 'SUPERSEDED', '连接已变更，请重试')
      if (!state.data) throw unavailable()
      if (state.data.details === undefined) throw new HttpError(404, 'NO_DETAILS', '此应用未提供本机详情')
      req.response.setHeader('x-flowx-updated-at', state.updatedAt)
      req.response.setHeader('x-flowx-next-read', state.nextRead)
      if (state.refreshing) req.response.setHeader('x-flowx-refreshing', '1')
      if (state.stale) req.response.setHeader('x-flowx-stale', '1')
      result = state.data.details
    } else {
      result = await app.connector.localDetails!().catch(() => { throw unavailable() })
    }
    if (apps.get(app.connector.id) !== app || app.bindingEpoch !== epoch || app.probeFailed) {
      throw new HttpError(409, 'SUPERSEDED', '连接已变更，请重试')
    }
    return result
  })

  post('scan', async (app, req) => {
    const qr = app.connector.qr
    if (!qr) throw new HttpError(409, 'NO_SCAN', '此应用不支持扫码')
    req.response.setHeader('cache-control', 'no-store')
    const body = req.body as { ticket?: string; cancel?: boolean; dev?: boolean; project?: string; pin?: string }
    const expired = () => new HttpError(409, 'SCAN_EXPIRED', '二维码已失效，请刷新')
    try {
      if (!body?.ticket) {
        const scan = begin<ScanAttempt>(app, { method: 'qr', ticket: random(), controller: new AbortController() })
        const abandoned = () => { if (app.pending === scan) finish(app) }
        req.response.once('close', abandoned)
        try {
          scan.code = await qr.start({ dev: body?.dev === true, project: body?.project, signal: scan.controller.signal })
          if (scan.controller.signal.aborted || Date.now() >= scan.code.expires) throw expired()
          scan.timer = setTimeout(abandoned, scan.code.expires - Date.now()).unref()
        } catch (error) {
          abandoned()
          throw error
        } finally {
          req.response.off('close', abandoned)
        }
        return { ticket: scan.ticket, image: scan.code.image, expires: scan.code.expires }
      }
      const scan = app.pending
      if (scan?.method !== 'qr' || !scan.code || scan.ticket !== body.ticket || Date.now() >= scan.code.expires) throw expired()
      if (body.cancel) {
        finish(app)
        return { ok: true }
      }
      if (scan.polling) throw new HttpError(409, 'SCAN_BUSY', '正在检查扫码结果')
      if (body.pin !== undefined && (typeof body.pin !== 'string' || !/^\d{1,12}$/.test(body.pin))) {
        throw new HttpError(400, 'INVALID_PIN', '请输入手机显示的数字验证码')
      }
      scan.polling = true
      let approval: ScanApproval | undefined
      let connected = false
      try {
        const result = await scan.code.poll(scan.controller.signal, body.pin)
        if (typeof result !== 'number') approval = result
        if (app.pending !== scan || Date.now() >= scan.code.expires) throw expired()
        if (typeof result === 'number') return { status: result }
        replace(app, result.grant, result.bind)
        finish(app, 'connected')
        connected = true
      } catch (error) {
        if (app.pending === scan) finish(app)
        throw error
      } finally {
        scan.polling = false
        approval?.finish(connected)
      }
      // Some connectors publish their live node session in finish().
      return { status: 2, ...reconnectionNotice(app) }
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(502, 'SCAN_FAILED', '扫码连接失败，请检查网络并刷新二维码')
    }
  })

  async function verify(app: Registration, req: FlowxRequest, probe: boolean) {
    if (probe && app.connector.local) return verifyLocal(app, false)
    const saved = probe ? store.read(app.owner) : undefined
    let check: () => Promise<Connection | void | 'retrying'>
    if (probe && app.connector.device) {
      const device = app.connector.device
      check = async () => {
        const grant = await connection(app.connector.id)
        if (grant?.method !== 'oauth') throw new HttpError(409, 'NOT_BOUND', '请重新授权')
        await device.probe(grant)
      }
    } else if (saved?.method === 'qr' && app.connector.qr) {
      const qr = app.connector.qr
      check = async () => {
        try { return await qr.probe(saved) }
        catch { throw new HttpError(502, 'VERIFY_FAILED', '无法验证连接，请重新扫码') }
      }
    } else {
      const method = app.tokenMethod
      if (!method) throw new HttpError(409, 'NO_TOKEN_METHOD', '该应用不支持令牌绑定')
      if (probe && saved?.method !== 'token') throw new HttpError(409, 'NOT_BOUND', '尚未绑定令牌')
      const { token, fields } = saved?.method === 'token'
        ? { token: saved.accessToken, fields: saved.fields }
        : parseBinding(method, req.body)
      if (!probe) finish(app)
      check = () => verifyBinding(method, token, fields, saved?.method === 'token' ? saved : undefined)
    }
    const result = await checked(app, check, grant => {
      if (grant === 'retrying') return grant
      if (!grant) return
      // A channel probe has already pinned the account. A display name
      // change must not reset its private peer, groups or inbound cursor.
      if (saved && (app.tokenMethod?.probe || saved.label === grant.label)) store.save(app.owner, grant)
      else replace(app, grant)
    }, probe)
    if (result === 'retrying') throw new HttpError(502, 'VERIFY_RETRYING', '暂时无法验证连接，已保留绑定，正在自动重试')
    return { ok: true, ...!probe && reconnectionNotice(app) }
  }

  post('bind', (app, req) => verify(app, req, false))
  post('probe', (app, req) => verify(app, req, true))

  function checkBrowserLaunch(req: FlowxRequest) {
    if (publicOrigin || !isLoopbackHost(ctx.server.host) || req.headers.host !== new URL(origin()).host) {
      throw new HttpError(403, 'INVALID_ORIGIN', '只能在本机打开授权页面')
    }
  }

  post('token-help', async (app, req) => {
    checkBrowserLaunch(req)
    const url = URL.parse(app.tokenMethod?.help?.url ?? '')
    if (url?.protocol !== 'https:') throw new HttpError(404, 'NO_TOKEN_HELP', '找不到令牌帮助页面')
    await openBrowser(url)
    return { ok: true }
  })

  async function complete(app: Registration, pending: OAuthAttempt, query: URLSearchParams, header?: string) {
    const { id, oauth } = app.connector
    if (!app.credentials || !oauth || app.pending !== pending || pending.until <= Date.now()) {
      return landing('invalid')
    }
    // The system browser has a separate cookie jar from the desktop window.
    if (pending.launch) {
      if (query.get('start') !== pending.launch.key) return landing('invalid')
      const redirect = HttpResult.redirect(pending.launch.url)
      pending.launch = undefined
      redirect.headers['set-cookie'] = cookie(id, pending.nonce, false)
      redirect.headers['cache-control'] = 'no-store'
      redirect.headers['referrer-policy'] = 'no-referrer'
      return redirect
    }
    const cookies = header?.split(/;\s*/)
    if (pending.state !== query.get('state') || !cookies?.includes('flowx_app_' + id + '=' + pending.nonce)) {
      return landing('invalid')
    }
    // Consume before network I/O. Release the port while the accepted
    // connection stays open to return the result of the exchange.
    pending.until = 0
    pending.close?.()
    pending.close = undefined
    const clear = cookie(id, '', pending.redirectUri.startsWith('https:'))
    const code = query.get('code')
    const respond = (status: Outcome) => {
      if (app.pending !== pending) return landing('invalid')
      finish(app, status)
      return landing(status, clear)
    }
    try {
      if (query.has('error') || !code) {
        const result = query.get('error') === 'access_denied' ? 'cancelled' : 'failed'
        return respond(result)
      }
      const grant = await oauth.exchange({ ...app.credentials, redirectUri: pending.redirectUri, code })
      if (app.pending !== pending) return respond('invalid')
      replace(app, {
        ...grant, method: 'oauth', clientId: app.credentials.clientId,
        issuer: oauth.issuer, redirectUri: pending.redirectUri,
      })
      return respond('connected')
    } catch {
      return respond('failed')
    }
  }

  post('connect', async (app, req) => {
    if (app.connector.local) return verifyLocal(app, true)
    const external = (req.body as { openBrowser?: boolean })?.openBrowser === true
    const device = app.connector.device
    if (external || device?.nativeHint !== undefined) checkBrowserLaunch(req)
    if (device) {
      const pending = begin<DeviceAttempt>(app, { method: 'device', ticket: random(), controller: new AbortController() })
      app.receipt = undefined
      req.signal.addEventListener('abort', () => {
        if (!req.response.writableFinished && app.pending === pending) finish(app, 'cancelled')
      }, { once: true })
      try {
        const { signal } = pending.controller
        let login: DeviceSession
        let url: string | undefined, userCode: string | undefined
        if (device.nativeHint !== undefined) {
          const saved = store.read(app.owner)
          const previous = saved?.method === 'oauth' && saved.issuer === device.issuer &&
            saved.clientId === device.clientId ? saved : undefined
          login = await device.start(signal, previous)
        } else {
          const code = await device.start(signal)
          signal.throwIfAborted()
          if (code.url.protocol !== 'https:') throw new Error()
          if (external) await openBrowser(code.url)
          else url = code.url.href
          userCode = code.userCode
          login = code
        }
        signal.throwIfAborted()
        pending.timer = setTimeout(() => {
          if (app.pending === pending) finish(app)
        }, login.expires * 1000).unref()
        void login.wait().then(grant => {
          if (app.pending !== pending) return
          if (grant) replace(app, { ...grant, method: 'oauth', issuer: device.issuer, clientId: device.clientId, redirectUri: '' })
          finish(app, grant ? 'connected' : 'cancelled')
        }).catch(error => {
          if (app.pending === pending) finish(app, 'failed',
            device.nativeHint && error instanceof HttpError ? error.message : undefined)
        })
        req.response.setHeader('cache-control', 'no-store')
        return { ticket: pending.ticket, url, userCode }
      } catch (error) {
        if (app.pending === pending) finish(app, 'failed')
        if (error instanceof HttpError && (device.nativeHint || error.code === 'BROWSER_FAILED')) throw error
        throw new HttpError(502, 'DEVICE_FAILED', '无法获取设备授权码，请检查网络并重新连接')
      }
    }
    const { id, oauth } = app.connector
    if (!app.credentials || !oauth) throw new HttpError(409, 'NOT_CONFIGURED', '当前应用插件未提供此应用的授权，请联系发布方')
    const uri = callbackUri(app)
    const pending = begin<OAuthAttempt>(app, {
      method: 'oauth', ticket: random(), state: random(), nonce: random(),
      until: Date.now() + ttl * 1000, redirectUri: '',
    })
    app.receipt = undefined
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
      if (external) {
        pending.launch = { key: random(), url: url.href }
        const start = new URL(pending.redirectUri)
        start.searchParams.set('start', pending.launch.key)
        await openBrowser(start)
        return { ticket: pending.ticket }
      }
      req.response.setHeader('set-cookie', cookie(id, pending.nonce, uri.protocol === 'https:'))
      return { url: url.href, ticket: pending.ticket }
    } catch (error) {
      if (app.pending === pending) finish(app)
      throw error
    }
  })

  // Only the initiating page knows the ticket. It never enters the provider URL.
  post('authorization', (app, req) => {
    const body = req.body as { ticket?: string; cancel?: boolean }
    const ticket = body?.ticket
    if (ticket && app.pending && app.pending.method !== 'qr' && app.pending.ticket === ticket) {
      if (body.cancel !== true) return { status: 'pending' }
      finish(app, 'cancelled')
    }
    const receipt = ticket && app.receipt?.ticket === ticket ? app.receipt : undefined
    const status = receipt?.status ?? 'invalid'
    return { status, message: receipt?.message, ...status === 'connected' && reconnectionNotice(app) }
  })

  // Explicit publicOrigin deployments and connectors without a dedicated
  // callback port receive the redirect on the UI's origin.
  ctx.server.route('GET', '/api/apps/:id/callback', req => {
    const app = apps.get(req.params.id)
    const pending = app?.pending
    if (!app || pending?.method !== 'oauth' || pending.redirectUri !== origin() + callbackPath(req.params.id)) {
      return landing('invalid')
    }
    return complete(app, pending, req.query, req.headers.cookie)
  }, { public: true })

  function disconnectPlan(app: Registration) {
    const workflows = ctx.workflows?.schedulesUsingApp(app.connector.id) ?? []
    const fingerprint = createHash('sha256').update(JSON.stringify([app.bindingEpoch, workflows])).digest('hex')
    return { workflows, fingerprint }
  }

  post('disconnect-preview', disconnectPlan)
  post('disconnect', (app, req) => {
    const confirmation = (req.body as { confirmation?: unknown } | undefined)?.confirmation
    if (confirmation !== undefined && confirmation !== disconnectPlan(app).fingerprint) {
      throw new HttpError(409, 'APP_WORKFLOWS_CHANGED', '连接或关联的自动触发工作流已变化，请重新确认')
    }
    finish(app)
    if (app.connector.local) {
      store.setLocal(app.owner, false)
      resetBinding(app)
      app.connector.onReset?.()
      ctx.emit('flowx/bindings-changed')
    } else replace(app)
    return { ok: true }
  })
}
