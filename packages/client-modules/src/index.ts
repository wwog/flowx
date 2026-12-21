import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Context } from '@flowx/kernel'
import type { HttpResult } from '@flowx/server'
import { HttpResult as Result, openSse, type SseStream } from '@flowx/server'
import { clientKernelPath } from '@flowx/client-kernel'

export interface ClientPluginEntry {
  /** Stable plugin name from plugin.json (used in the bundle URL). */
  name: string
  /** Absolute path to the self-contained browser ESM entry. */
  clientPath: string
}

export interface ClientModulesConfig {
  plugins?: ClientPluginEntry[]
  title?: string
  /** How often client entry files are checked for changes. Defaults to 500 ms. */
  pollIntervalMs?: number
}

export interface ClientModuleRecord {
  name: string
  url: string
  /** Content revision used for cache busting and hot reload decisions. */
  rev: string
}

export interface ClientModulesService {
  list(): ClientModuleRecord[]
  bootManifest(): {
    kernel: string
    plugins: ClientModuleRecord[]
    title: string
    events: string
  }
  entry(name: string): ClientPluginEntry | undefined
  /** Add or replace a client entry (used when a client-only plugin is installed). */
  upsert(entry: ClientPluginEntry): ClientModuleRecord
  remove(name: string): boolean
  /** Re-hash client files and notify subscribers when a revision changed. */
  refresh(): boolean
  subscribe(listener: () => void): () => void
}

export class ClientModules implements ClientModulesService {
  readonly pollIntervalMs: number
  private readonly entries = new Map<string, ClientPluginEntry>()
  private readonly revisions = new Map<string, string>()
  private readonly listeners = new Set<() => void>()
  private readonly title: string

  constructor(config: ClientModulesConfig = {}) {
    for (const entry of config.plugins ?? []) this.entries.set(entry.name, { ...entry })
    for (const [name, entry] of this.entries) {
      this.revisions.set(name, this.revisionOf(entry.clientPath))
    }
    this.title = config.title ?? 'flowx'
    this.pollIntervalMs =
      typeof config.pollIntervalMs === 'number' && config.pollIntervalMs > 0
        ? config.pollIntervalMs
        : 500
  }

  list(): ClientModuleRecord[] {
    return [...this.entries.values()].map((entry) => {
      const rev = this.revisions.get(entry.name) ?? ''
      const query = rev.length > 0 ? `?rev=${encodeURIComponent(rev)}` : ''
      return {
        name: entry.name,
        url: `/flowx/client/${encodeURIComponent(entry.name)}.js${query}`,
        rev,
      }
    })
  }

  bootManifest(): {
    kernel: string
    plugins: ClientModuleRecord[]
    title: string
    events: string
  } {
    return {
      kernel: '/flowx/client-kernel.js',
      plugins: this.list(),
      title: this.title,
      events: '/flowx/client-events',
    }
  }

  entry(name: string): ClientPluginEntry | undefined {
    return this.entries.get(name)
  }

  upsert(entry: ClientPluginEntry): ClientModuleRecord {
    if (
      typeof entry?.name !== 'string' ||
      entry.name.length === 0 ||
      typeof entry.clientPath !== 'string' ||
      entry.clientPath.length === 0
    ) {
      throw new Error('client module entries need a name and clientPath')
    }
    const previous = this.entries.get(entry.name)
    const next = { ...entry }
    this.entries.set(entry.name, next)
    const rev = this.revisionOf(next.clientPath)
    const changed =
      previous === undefined ||
      previous.clientPath !== next.clientPath ||
      this.revisions.get(entry.name) !== rev
    this.revisions.set(entry.name, rev)
    if (changed) this.notify()
    const record = this.list().find((item) => item.name === entry.name)
    if (!record) throw new Error(`client module "${entry.name}" could not be registered`)
    return record
  }

  remove(name: string): boolean {
    if (!this.entries.delete(name)) return false
    this.revisions.delete(name)
    this.notify()
    return true
  }

  refresh(): boolean {
    let changed = false
    for (const [name, entry] of this.entries) {
      const rev = this.revisionOf(entry.clientPath)
      if (this.revisions.get(name) !== rev) {
        this.revisions.set(name, rev)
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

  private revisionOf(path: string): string {
    try {
      return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)
    } catch {
      return ''
    }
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

function shellHtml(manifest: ClientModulesService): string {
  const json = JSON.stringify(manifest.bootManifest())
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(manifest.bootManifest().title)}</title>
    <script type="importmap">${importMap()}</script>
  </head>
  <body>
    <div id="flowx-root"></div>
    <script>window.__FLOWX_BOOT__ = ${json};</script>
    <script type="module">
      import { boot } from '/flowx/client-kernel.js'
      boot(window.__FLOWX_BOOT__)
    </script>
  </body>
</html>`
}

function importMap(): string {
  // All specifiers resolve to one ESM module so plugins share one React
  // instance.  A plugin that bundles its own framework remains supported.
  return JSON.stringify({
    imports: {
      react: '/flowx/vendor/react.js',
      'react-dom': '/flowx/vendor/react.js',
      'react-dom/client': '/flowx/vendor/react.js',
      'react/jsx-runtime': '/flowx/vendor/react.js',
      'react/jsx-dev-runtime': '/flowx/vendor/react.js',
    },
  })
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function asset(name: string, source: string): HttpResult {
  return Result.text(source, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

const VENDOR_FILES: Record<string, string> = {
  'react.js': fileURLToPath(new URL('../vendor/react.js', import.meta.url)),
}

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as ClientModulesConfig
  const modules = new ClientModules(config)
  ctx.provide('clientModules', modules as ClientModulesService)
  const streams = new Set<SseStream>()

  ctx.effect(() => {
    const unsubscribe = modules.subscribe(() => {
      const snapshot = { plugins: modules.list() }
      for (const stream of [...streams]) stream.send('modules', snapshot)
    })
    return () => {
      unsubscribe()
      for (const stream of [...streams]) stream.close()
      streams.clear()
    }
  })

  ctx.effect(() => {
    const timer = setInterval(() => modules.refresh(), modules.pollIntervalMs)
    timer.unref?.()
    return () => clearInterval(timer)
  })

  ctx.effect(() => {
    const heartbeat = setInterval(() => {
      for (const stream of [...streams]) {
        if (!stream.closed) stream.comment('ping')
      }
    }, 15_000)
    heartbeat.unref?.()
    return () => clearInterval(heartbeat)
  })

  ctx.server.route('GET', '/', () => {
    return Result.html(shellHtml(modules), {
      headers: {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  ctx.server.route('GET', '/flowx/client-kernel.js', () => {
    return asset('client-kernel', readFileSync(clientKernelPath, 'utf8'))
  })

  ctx.server.route('GET', '/flowx/client-events', (request) => {
    const stream = openSse(request)
    streams.add(stream)
    stream.send('hello', { plugins: modules.list() })
    stream.onClose(() => {
      streams.delete(stream)
    })
    return undefined
  })

  ctx.server.route('GET', '/flowx/vendor/:file', (request) => {
    const file = request.params.file ?? ''
    const path = VENDOR_FILES[file]
    if (!path) {
      return Result.json(
        { error: { code: 'NOT_FOUND', message: `unknown vendor module "${file}"` } },
        { status: 404 },
      )
    }
    try {
      return asset('vendor', readFileSync(path, 'utf8'))
    } catch (error) {
      return Result.json(
        {
          error: {
            code: 'VENDOR_BUNDLE_UNAVAILABLE',
            message: error instanceof Error ? error.message : String(error),
          },
        },
        { status: 500 },
      )
    }
  })

  ctx.server.route('GET', '/flowx/client/:file', (request) => {
    const file = request.params.file ?? ''
    const name = file.endsWith('.js') ? file.slice(0, -3) : file
    const entry = modules.entry(name)
    if (!entry) {
      return Result.json(
        { error: { code: 'NOT_FOUND', message: `unknown client plugin "${file}"` } },
        { status: 404 },
      )
    }
    try {
      return asset(entry.name, readFileSync(entry.clientPath, 'utf8'))
    } catch (error) {
      return Result.json(
        {
          error: {
            code: 'CLIENT_BUNDLE_UNAVAILABLE',
            message: error instanceof Error ? error.message : String(error),
          },
        },
        { status: 500 },
      )
    }
  })
}

export const inject = ['server']

declare module '@flowx/kernel' {
  interface Context {
    clientModules: ClientModulesService
  }
}
