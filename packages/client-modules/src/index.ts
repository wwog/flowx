import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Context } from '@flowx/kernel'
import type { HttpResult } from '@flowx/server'
import { HttpError, HttpResult as Result, eventStream } from '@flowx/server'
import { clientKernelPath } from '@flowx/client-kernel'
import { readClientSources, type ClientSources, sharedImports, vendorFiles } from './sources.ts'

export interface ClientPluginEntry {
  /** Stable plugin name from plugin.json (used in the bundle URL). */
  name: string
  /** Absolute path to the browser ESM entry. */
  clientPath: string
}

export interface ClientModulesConfig {
  plugins?: ClientPluginEntry[]
  title?: string
  /** How often client sources are checked for changes. Defaults to 500 ms. */
  pollIntervalMs?: number
}

export interface ClientModuleRecord {
  name: string
  url: string
  /** Content revision used for cache busting and hot reload decisions. */
  rev: string
}

interface BootManifest {
  kernel: string
  plugins: ClientModuleRecord[]
  title: string
  events: string
  heartbeat?: string
  hostedBrowser?: boolean
  pollEvents?: boolean
  activity?: { runningChats: number; runningPersonal?: number; runningWorkflows: number }
  splash?: { name: string; url: string }
}

export interface ClientModulesService {
  locale?(): 'zh' | 'en'
  list(): ClientModuleRecord[]
  bootManifest(): BootManifest
  entry(name: string): ClientPluginEntry | undefined
  /** Read and validate a snapshot before committing the associated host revision. */
  prepare(entry: ClientPluginEntry): () => ClientModuleRecord
  upsert(entry: ClientPluginEntry): ClientModuleRecord
  remove(name: string): boolean
  /** Re-hash client files and notify subscribers when a revision changed. */
  refresh(): boolean
  subscribe(listener: () => void): () => void
}

interface PublishedClient {
  entry: ClientPluginEntry
  source?: ClientSources
}

function moduleRecord({ entry: { name }, source }: PublishedClient): ClientModuleRecord {
  const rev = source?.rev ?? ''
  return { name, rev, url: `/flowx/client/${encodeURIComponent(name)}.js${rev ? '?rev=' + rev : ''}` }
}

export class ClientModules implements ClientModulesService {
  readonly pollIntervalMs: number
  private readonly entries = new Map<string, PublishedClient>()
  private readonly listeners = new Set<() => void>()
  private readonly title: string

  readonly locale: () => 'zh' | 'en'
  constructor(config: ClientModulesConfig = {}, locale: () => 'zh' | 'en' = () => 'zh') {
    this.locale = locale
    for (const entry of config.plugins ?? []) {
      this.entries.set(entry.name, { entry: { ...entry }, source: readClientSources(entry.clientPath) })
    }
    this.title = config.title ?? 'flowx'
    this.pollIntervalMs =
      typeof config.pollIntervalMs === 'number' && config.pollIntervalMs > 0
        ? config.pollIntervalMs
        : 500
  }

  list(): ClientModuleRecord[] {
    return Array.from(this.entries.values(), moduleRecord)
  }

  bootManifest(): BootManifest {
    // Resolve the optional opening scene from the same published snapshot as
    // the settings UI. Activation order can change after a hot installation.
    let splash: BootManifest['splash']
    for (const name of [...this.entries.keys()].sort()) {
      const source = this.entries.get(name)?.source
      if (!source?.files.has('client.modules/splash.js')) continue
      splash = { name, url: `/flowx/client/${encodeURIComponent(name)}/${source.rev}/client.modules/splash.js` }
      break
    }
    return {
      kernel: '/flowx/client-kernel.js',
      plugins: this.list(),
      title: this.title,
      events: '/flowx/client-events',
      splash,
    }
  }

  entry(name: string): ClientPluginEntry | undefined {
    const entry = this.entries.get(name)?.entry
    return entry && { ...entry }
  }

  upsert(entry: ClientPluginEntry): ClientModuleRecord {
    return this.prepare(entry)()
  }

  prepare(entry: ClientPluginEntry): () => ClientModuleRecord {
    if (!entry || typeof entry.name !== 'string' || !entry.name ||
        typeof entry.clientPath !== 'string' || !entry.clientPath) {
      throw new Error('client module entries need a name and clientPath')
    }
    const { name, clientPath } = entry
    const source = readClientSources(clientPath)
    if (!source) throw new Error('Cannot read client module: ' + name)
    return () => {
      const previous = this.entries.get(name)
      const next = { entry: { name, clientPath }, source }
      this.entries.set(name, next)
      if (previous?.entry.clientPath !== clientPath || previous.source?.rev !== source.rev) this.notify()
      return moduleRecord(next)
    }
  }

  remove(name: string): boolean {
    if (!this.entries.delete(name)) return false
    this.notify()
    return true
  }

  refresh(): boolean {
    let changed = false
    for (const client of this.entries.values()) {
      const source = readClientSources(client.entry.clientPath)
      if (source?.rev !== client.source?.rev) {
        client.source = source
        changed = true
      }
    }
    if (changed) this.notify()
    return changed
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  source(name: string) {
    return this.entries.get(name)?.source
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[flowx client-modules] listener failed:', error)
      }
    }
  }
}

const favicon = readFileSync(new URL('./favicon.png', import.meta.url), 'base64')

const openingStyle = `
  :root[data-flowx-opening], :root[data-flowx-opening] body { background: #04060d !important; overflow: hidden }
  [data-flowx-opening] body > :not(#flowx-splash), [data-flowx-opening] dialog,
  [data-flowx-opening] ::backdrop { opacity: 0 !important; pointer-events: none !important }
  #flowx-splash { position: fixed; inset: 0; z-index: 2147483647; background: #04060d; overflow: hidden;
    display: grid; place-items: center; touch-action: none; user-select: none }
  #flowx-splash:empty::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: #fff;
    box-shadow: 0 0 12px 3px #abdfff, 0 0 64px 14px #637bff99; animation: flowx-pulse .8s ease-in-out infinite alternate }
  @keyframes flowx-pulse { from { opacity: .4 } to { opacity: 1 } }
  @media (prefers-reduced-motion: reduce) { #flowx-splash:empty::before { animation: none } }
`

function shellHtml(manifest: BootManifest, preferences: Record<string, unknown>, value: unknown): string {
  const english = preferences.locale === 'en'
  const theme = preferences.theme
  const scheme = theme === 'light' || theme === 'dark' ? ` data-fx-theme="${theme}" style="color-scheme: ${theme}"` : ''
  const darkColors = 'background: #0e0f12; color: #edeff3'
  const splash = manifest.splash && { ...manifest.splash, value }
  const json = JSON.stringify({ ...manifest, preferences, splash })
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
  return `<!doctype html>
<html lang="${english ? 'en-US' : 'zh-CN'}"${scheme}${splash ? ' data-flowx-opening' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="${splash ? 'dark' : 'light dark'}" />
    <style>
      html { background: #fff; color: #191a1d }
      html:where([data-fx-theme="dark"]) { ${darkColors} }
      @media (prefers-color-scheme: dark) { html:where(:not([data-fx-theme="light"])) { ${darkColors} } }
      @supports (color: light-dark(black, white)) {
        html { background: light-dark(#fff, #0e0f12); color: light-dark(#191a1d, #edeff3) }
      }
      ${splash ? openingStyle : ''}
    </style>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <script type="importmap">${importMap()}</script>
    ${splash ? `<link rel="modulepreload" href="${escapeHtml(splash.url)}" />` : ''}
    <link rel="modulepreload" href="${escapeHtml(manifest.kernel)}" />
    ${manifest.plugins.map(entry => `<link rel="modulepreload" href="${escapeHtml(entry.url)}" />`).join('\n    ')}
    <link rel="icon" href="data:image/png;base64,${favicon}" />
    <title>${escapeHtml(manifest.title)}</title>
  </head>
  <body>
    ${splash ? `<div id="flowx-splash" role="button" tabindex="0" aria-label="${english ? 'Skip intro' : '跳过开屏动画'}"></div>` : ''}
    <div id="flowx-root"${splash ? ' inert' : ''}></div>
    <script>window.__FLOWX_BOOT__ = ${json};</script>
    <script type="module">
      import('/flowx/client-kernel.js').then(({ boot }) => boot(window.__FLOWX_BOOT__)).catch(error => {
        document.documentElement.removeAttribute('data-flowx-opening')
        document.getElementById('flowx-splash')?.remove()
        const root = document.getElementById('flowx-root')
        root.removeAttribute('inert')
        if (!root.querySelector('.flowx-error')) root.textContent = (document.documentElement.lang === 'en-US' ? 'Flowx failed to start: ' : 'flowx 启动失败：') + error.message
        console.error(error)
      })
    </script>
  </body>
</html>`
}

function importMap(): string {
  // All React specifiers resolve to one ESM module so plugins share one React
  // instance.  A plugin that bundles its own framework remains supported.
  return JSON.stringify({ imports: sharedImports })
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Always check the published snapshot before reusing code. An installation can
// disappear or roll back even while its old revision is in the browser cache.
function asset(source: string, ifNoneMatch?: string): HttpResult {
  const etag = '"' + hash('sha256', source) + '"'
  const headers = {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    etag,
  }
  const unchanged = ifNoneMatch?.trim() === '*' ||
    ifNoneMatch?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)
  return unchanged ? new Result(undefined, { status: 304, headers }) : Result.text(source, { headers })
}

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as ClientModulesConfig
  const modules = new ClientModules(config, () => {
    const locale = ctx.storage.get('ui-shell:locale')
    return locale === 'en' || locale === 'system' && Intl.DateTimeFormat().resolvedOptions().locale.startsWith('en') ? 'en' : 'zh'
  })
  ctx.provide('clientModules', modules as ClientModulesService)
  // Client data belongs to this service, never to the plugin's private host namespace.
  const preferences = () => {
    const locale = ctx.storage.get('ui-shell:locale')
    const theme = ctx.storage.get('ui-shell:theme')
    const uiFont = ctx.storage.get('ui-shell:uiFont')
    const codeFont = ctx.storage.get('ui-shell:codeFont')
    const navWidth = ctx.storage.get('ui-shell:navWidth')
    const navOrder = ctx.storage.get('ui-shell:navOrder')
    const hiddenViews = ctx.storage.get('ui-shell:hiddenViews')
    const lastPage = ctx.storage.get('ui-shell:lastPage')
    return {
      locale: locale === 'zh' || locale === 'en' || locale === 'system' ? locale : undefined,
      theme: theme === 'dark' || theme === 'light' || theme === 'system' ? theme : undefined,
      uiFont: typeof uiFont === 'string' && uiFont.length <= 80 ? uiFont : undefined,
      codeFont: typeof codeFont === 'string' && codeFont.length <= 80 ? codeFont : undefined,
      navWidth: typeof navWidth === 'number' ? navWidth : undefined,
      navOrder: Array.isArray(navOrder) ? navOrder.filter(id => typeof id === 'string') : undefined,
      hiddenViews: Array.isArray(hiddenViews) ? hiddenViews.filter(id => typeof id === 'string') : undefined,
      lastPage: typeof lastPage === 'string' ? lastPage : undefined,
    }
  }
  // Keep navigation current even when neither page is mounted. Only send counts.
  const activity = () => ({
    runningChats: ctx.agents?.runningCount() ?? 0,
    runningPersonal: ctx.agents?.runningCount('personal') || undefined,
    runningWorkflows: ctx.workflows?.activity().running ?? 0,
  })
  const send = eventStream(ctx, '/flowx/client-events', () => ({
    plugins: modules.list(), preferences: preferences(), activity: activity(),
  }))
  const sendActivity = () => send('activity', { activity: activity() })
  ctx.on('flowx/activity-changed', sendActivity)
  ctx.on('flowx/agent-activity-changed', sendActivity)
  ctx.on('flowx/client-invalidate', key => send('invalidate', { key }))
  ctx.effect(() => modules.subscribe(() => send('modules', { plugins: modules.list() })))
  ctx.effect(() => {
    const timer = setInterval(() => modules.refresh(), modules.pollIntervalMs).unref()
    return () => clearInterval(timer)
  })

  for (const method of ['GET', 'PUT', 'DELETE']) {
    ctx.server.route(method, '/flowx/storage/:plugin', request => {
      const plugin = request.params.plugin
      if (!plugin || !modules.entry(plugin)) throw new HttpError(404, 'NOT_FOUND', 'Unknown client plugin')
      const prefix = encodeURIComponent(plugin) + ':'
      const key = request.query.get('key')
      if (method === 'GET' && key === null) {
        const entries = ctx.storage.entries(prefix).map(([k, value]) => [k.slice(prefix.length), value])
        return { entries }
      }
      if (!key || key.includes('\0')) throw new HttpError(400, 'INVALID_KEY', 'Expected a non-empty storage key')
      if (method === 'GET') return { value: ctx.storage.get(prefix + key) }
      if (method === 'PUT') {
        const body = request.body
        if (!body || typeof body !== 'object' || !('value' in body)) {
          throw new HttpError(400, 'INVALID_VALUE', 'Expected a JSON value')
        }
        ctx.storage.set(prefix + key, body.value)
      } else {
        ctx.storage.delete(prefix + key)
      }
      send('storage', { plugin, key, preferences: plugin === 'ui-shell' ? preferences() : undefined })
      return { ok: true }
    })
  }

  // Same-origin document for the desktop panel. Its UI is bundled with the shell.
  ctx.server.route('GET', '/flowx/status', () => Result.html(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Flowx</title><body></body></html>',
    { headers: { 'cache-control': 'no-store' } },
  ))

  ctx.server.route('GET', '/', request => {
    const manifest = modules.bootManifest()
    if ((!request.listener || request.listener.device) && ctx.get('hostedBrowser')) manifest.hostedBrowser = true
    if (request.listener?.openEvents) manifest.pollEvents = true
    if (request.listener?.heartbeat) manifest.heartbeat = request.listener.heartbeat
    manifest.activity = activity()
    const value = manifest.splash && ctx.storage.get(encodeURIComponent(manifest.splash.name) + ':splash')
    return Result.html(shellHtml(manifest, preferences(), value), {
      headers: {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  ctx.server.route('GET', '/flowx/client-kernel.js', request => {
    return asset(readFileSync(clientKernelPath, 'utf8'), request.headers['if-none-match'])
  })

  ctx.server.route('GET', '/flowx/vendor/:file', (request) => {
    const file = request.params.file ?? ''
    const path = vendorFiles.get(file)
    if (!path) throw new HttpError(404, 'NOT_FOUND', `unknown vendor module "${file}"`)
    try {
      return asset(readFileSync(path, 'utf8'), request.headers['if-none-match'])
    } catch (error) {
      throw new HttpError(500, 'VENDOR_BUNDLE_UNAVAILABLE', error instanceof Error ? error.message : String(error))
    }
  })

  ctx.server.route('GET', '/flowx/client/:name/:rev/*', (request) => {
    const { name, rev, '*': file } = request.params
    const snapshot = modules.source(name ?? '')
    const source = snapshot?.multi && snapshot.rev === rev ? snapshot.files.get(file ?? '') : undefined
    if (source === undefined) throw new HttpError(404, 'NOT_FOUND', 'unknown client module')
    return asset(source, request.headers['if-none-match'])
  })

  ctx.server.route('GET', '/flowx/client/:file', (request) => {
    const file = request.params.file ?? ''
    const name = file.endsWith('.js') ? file.slice(0, -3) : file
    if (!modules.entry(name)) throw new HttpError(404, 'NOT_FOUND', `unknown client plugin "${file}"`)
    const snapshot = modules.source(name)
    if (!snapshot) throw new HttpError(500, 'CLIENT_BUNDLE_UNAVAILABLE', 'Cannot read client module: ' + name)
    const rev = request.query.get('rev')
    if (rev !== null && rev !== snapshot.rev) throw new HttpError(404, 'NOT_FOUND', 'unknown client revision')
    if (!snapshot.multi) return asset(snapshot.files.get(snapshot.entry)!, request.headers['if-none-match'])
    // Relative imports must resolve within the same revision.
    const location = `/flowx/client/${encodeURIComponent(name)}/${snapshot.rev}/${encodeURIComponent(snapshot.entry)}`
    return Result.text('', { status: 307, headers: { location, 'cache-control': 'no-store' } })
  })
}

export const inject = ['server']

declare module '@flowx/kernel' {
  interface Context {
    clientModules: ClientModulesService
  }
}
