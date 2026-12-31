import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PluginLike } from '@flowx/kernel'
import type { ResolvedHostConfig } from './config.ts'
import type { HotPlugins } from './hot-plugins.ts'
import { validPlatforms } from './platforms.ts'

export interface PluginManifest {
  name: string
  version: string
  description?: string
  platforms?: string[]
  /** External host plugins explicitly opt in to the restricted reload lifecycle. */
  hotReload?: boolean
  /** Host entry, absolute path. */
  entry?: string
  /** Browser entry, absolute path. */
  client?: string
  /** Folder containing plugin.json. */
  dir: string
}

export function readPluginManifest(dir: string): PluginManifest {
  const absolute = resolve(dir)
  const manifestPath = join(absolute, 'plugin.json')
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown
  } catch (error) {
    throw new Error(
      `cannot read plugin manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`plugin manifest ${manifestPath} must be a JSON object`)
  }
  const data = raw as Record<string, unknown>
  if (typeof data.name !== 'string' || data.name.length === 0) {
    throw new Error(`plugin manifest ${manifestPath} needs a non-empty "name"`)
  }
  if (typeof data.version !== 'string' || data.version.length === 0) {
    throw new Error(`plugin manifest ${manifestPath} needs a non-empty "version"`)
  }
  if (data.entry === undefined && data.client === undefined) {
    throw new Error(
      `plugin manifest ${manifestPath} (${data.name}) must declare "entry" and/or "client"`,
    )
  }
  for (const field of ['entry', 'client'] as const) {
    if (data[field] !== undefined && typeof data[field] !== 'string') {
      throw new Error(`plugin manifest ${manifestPath}: "${field}" must be a string`)
    }
  }
  const manifest: PluginManifest = {
    name: data.name,
    version: data.version,
    dir: absolute,
  }
  if (data.platforms !== undefined) {
    if (!validPlatforms(data.platforms)) {
      throw new Error(`plugin manifest ${manifestPath}: "platforms" 需要非空、不重复的平台列表，支持 macos、windows、linux 和可选的 -arm64 或 -x64 后缀`)
    }
    manifest.platforms = data.platforms
  }
  if (data.hotReload !== undefined && typeof data.hotReload !== 'boolean') {
    throw new Error(`plugin manifest ${manifestPath}: "hotReload" must be a boolean`)
  }
  if (data.hotReload === true && data.entry !== undefined) manifest.hotReload = true
  if (typeof data.description === 'string') manifest.description = data.description
  for (const field of ['entry', 'client'] as const) {
    if (typeof data[field] === 'string') {
      manifest[field] = resolve(absolute, data[field] as string)
    }
  }
  return manifest
}

export function discoverPlugins(pluginDirs: readonly string[]): PluginManifest[] {
  const found = new Map<string, PluginManifest>()
  const visit = (dir: string): void => {
    const manifest = readPluginManifest(dir)
    const existing = found.get(manifest.name)
    if (existing) {
      throw new Error(
        `plugin name "${manifest.name}" is used by both ${existing.dir} and ${manifest.dir}`,
      )
    }
    found.set(manifest.name, manifest)
  }

  for (const pluginDir of pluginDirs) {
    const absolute = resolve(pluginDir)
    if (!existsSync(absolute)) {
      throw new Error(`plugin directory does not exist: ${absolute}`)
    }
    if (!statSync(absolute).isDirectory()) {
      throw new Error(`plugin directory is not a directory: ${absolute}`)
    }
    if (existsSync(join(absolute, 'plugin.json'))) {
      visit(absolute)
      continue
    }
    for (const child of readdirSync(absolute, { withFileTypes: true })) {
      if (!child.isDirectory()) continue
      const childDir = join(absolute, child.name)
      if (existsSync(join(childDir, 'plugin.json'))) visit(childDir)
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function selectEnabledPlugins(
  all: readonly PluginManifest[],
  enabledNames: readonly string[] | undefined,
): PluginManifest[] {
  if (enabledNames === undefined) return [...all]
  const byName = new Map(all.map((manifest) => [manifest.name, manifest]))
  const selected: PluginManifest[] = []
  const seen = new Set<string>()
  for (const name of enabledNames) {
    if (seen.has(name)) throw new Error(`enabledPlugins contains duplicate name "${name}"`)
    seen.add(name)
    const manifest = byName.get(name)
    if (!manifest) {
      const available = all.map((item) => item.name).sort().join(', ') || '(none)'
      throw new Error(`enabled plugin "${name}" was not found. Available: ${available}`)
    }
    selected.push(manifest)
  }
  // Deterministic load order.  Optional services (for example flowx-blobs,
  // which flowx-runtime consults opportunistically) must be provided before
  // their consumers try to use them on startup.
  return selected.sort((a, b) => a.name.localeCompare(b.name))
}

export async function loadHostPlugin(manifest: PluginManifest): Promise<PluginLike> {
  if (!manifest.entry) return Promise.reject(new Error(`plugin "${manifest.name}" has no host entry`))
  if (!existsSync(manifest.entry)) {
    throw new Error(`host entry for plugin "${manifest.name}" does not exist: ${manifest.entry}`)
  }
  let module: Record<string, unknown>
  try {
    module = (await import(pathToFileURL(manifest.entry).href)) as Record<string, unknown>
  } catch (error) {
    throw new Error(
      `failed to import host entry for plugin "${manifest.name}" (${manifest.entry}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
  if (typeof module.apply !== 'function') {
    throw new Error(`host entry of plugin "${manifest.name}" must export apply(ctx, config)`)
  }
  if (module.inject !== undefined && (!Array.isArray(module.inject) ||
      !module.inject.every(name => typeof name === 'string' && name.length > 0))) {
    throw new Error(`plugin "${manifest.name}" inject must be an array of service names`)
  }
  const plugin: PluginLike = {
    name: manifest.name,
    apply: module.apply as PluginLike['apply'],
    inject: module.inject ?? [],
  }
  if (
    module.Config &&
    typeof module.Config === 'object' &&
    typeof (module.Config as { safeParse?: unknown }).safeParse === 'function'
  ) {
    plugin.Config = module.Config as PluginLike['Config']
  }
  return plugin
}

function recordConfig(configs: Record<string, unknown>, name: string): Record<string, unknown> {
  const value = configs[name]
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`flowx config: plugins.${name} must be an object`)
  }
  return { ...(value as Record<string, unknown>) }
}

export function resolvePluginConfig(
  manifest: PluginManifest,
  host: ResolvedHostConfig,
  clientEntries: Array<{ name: string; clientPath: string }>,
  revisions?: HotPlugins,
): unknown {
  const base = recordConfig(host.pluginConfigs, manifest.name)
  switch (manifest.name) {
    case 'flowx-definitions':
      return { dataDir: host.dataDir, workflowDir: host.workflowsDir }
    case 'flowx-agent':
      return { ...base, desktopBrowserKey: host.deviceLinkKey, dataDir: host.dataDir, defaultProjectDir: host.appDataDir ? undefined : host.configDir }
    case 'flowx-marketplace':
      return { dataDir: host.dataDir, configDir: host.configDir }
    case 'flowx-api':
    case 'flowx-apps':
    case 'flowx-agent-codex':
    case 'flowx-app-jira':
    case 'flowx-app-tapd':
    case 'flowx-app-weixin':
    case 'flowx-run-store-sqlite':
    case 'flowx-blobs':
      return { ...base, dataDir: host.dataDir }
    case 'flowx-device-link':
      return { key: host.deviceLinkKey }
    case 'flowx-server': {
      const apps = host.pluginConfigs['flowx-apps'] as { publicOrigin?: string } | undefined
      return {
        ...base,
        publicOrigin: base.publicOrigin ?? apps?.publicOrigin,
        host: typeof base.host === 'string' ? base.host : host.listen.host,
        port: typeof base.port === 'number' ? base.port : host.listen.port,
      }
    }
    case 'flowx-client-modules':
      return {
        ...base,
        plugins: clientEntries,
        title: typeof base.title === 'string' ? base.title : host.title,
      }
    case 'flowx-plugins':
      if (!revisions) throw new Error('flowx-plugins requires the host revision controller')
      return {
        dataDir: host.dataDir, systemPluginDir: host.systemPluginDir,
        externalPluginDirs: host.externalPluginDirs, enabledPlugins: host.enabledPlugins, revisions,
      }
    default:
      return base
  }
}
