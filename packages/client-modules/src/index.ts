import { readFileSync } from 'node:fs'
import type { Context } from '@flowx/kernel'
import type { HttpResult } from '@flowx/server'
import { HttpResult as Result } from '@flowx/server'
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
}

export interface ClientModuleRecord {
  name: string
  url: string
}

export interface ClientModulesService {
  list(): ClientModuleRecord[]
  bootManifest(): { kernel: string; plugins: ClientModuleRecord[]; title: string }
}

export class ClientModules implements ClientModulesService {
  private readonly entries: ClientPluginEntry[]
  private readonly title: string

  constructor(config: ClientModulesConfig = {}) {
    this.entries = (config.plugins ?? []).map((entry) => ({ ...entry }))
    this.title = config.title ?? 'flowx'
  }

  list(): ClientModuleRecord[] {
    return this.entries.map((entry) => ({
      name: entry.name,
      url: `/flowx/client/${encodeURIComponent(entry.name)}.js`,
    }))
  }

  bootManifest(): { kernel: string; plugins: ClientModuleRecord[]; title: string } {
    return {
      kernel: '/flowx/client-kernel.js',
      plugins: this.list(),
      title: this.title,
    }
  }

  entry(name: string): ClientPluginEntry | undefined {
    return this.entries.find((entry) => entry.name === name)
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

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as ClientModulesConfig
  const modules = new ClientModules(config)
  ctx.provide('clientModules', modules as ClientModulesService)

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
