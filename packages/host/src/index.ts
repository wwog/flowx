import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Kernel } from '@flowx/kernel'
import { createKernel } from '@flowx/kernel'
import { closeFlowxDatabase } from '@flowx/sqlite'
import type { ServerService } from '@flowx/server'
import { loadHostConfig, type ResolvedHostConfig } from './config.ts'
import {
  discoverPlugins,
  loadHostPlugin,
  resolvePluginConfig,
  selectEnabledPlugins,
  type PluginManifest,
} from './loader.ts'
import { readPluginState } from './plugin-state.ts'

export { readPluginState, writePluginState } from './plugin-state.ts'
export { loadHostConfig, type HostConfigFile, type ResolvedHostConfig } from './config.ts'
export { discoverPlugins, loadHostPlugin, readPluginManifest } from './loader.ts'

export interface HostInstance {
  kernel: Kernel
  ctx: Kernel['rootContext']
  config: ResolvedHostConfig
  manifests: PluginManifest[]
  server: ServerService | undefined
  /** Browser URL including the loopback launch token, when a server is enabled. */
  url: string | undefined
  stop(): Promise<void>
}

function describeKernelErrors(kernel: Kernel): string {
  return kernel.errors
    .map((entry) => {
      const error = entry.error
      return `${entry.pluginName} (${entry.fiberId}): ${
        error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      }`
    })
    .join('\n')
}

/**
 * Start one flowx host instance from a config path or an already resolved
 * config object.  This is the same code path used by the CLI and by tests.
 */
export async function startHost(
  input?: string | ResolvedHostConfig,
): Promise<HostInstance> {
  const config = typeof input === 'string' || input === undefined ? loadHostConfig(input) : input
  const installedPluginsDir = join(config.dataDir, 'plugins')
  mkdirSync(installedPluginsDir, { recursive: true })
  const discoveryDirs = [
    ...new Set([
      ...config.pluginDirs.map((dir) => resolve(dir)),
      ...config.externalPluginDirs.map((dir) => resolve(dir)),
      resolve(installedPluginsDir),
    ]),
  ]
  const allManifests = discoverPlugins(discoveryDirs)
  const state = readPluginState(config.dataDir)
  const systemDirs = new Set(config.pluginDirs.map((dir) => resolve(dir)))
  const available = new Set(allManifests.map((manifest) => manifest.name))
  // A deleted installation may still be named in the static allowlist.
  const enabled = config.enabledPlugins?.filter(
    (name) => available.has(name) || !state.removed.includes(name),
  )
  const manifests = selectEnabledPlugins(allManifests, enabled).filter(({ name, dir }) => {
    if (systemDirs.has(dir) || systemDirs.has(dirname(dir))) return true
    return !state.disabled.includes(name) && !state.removed.includes(name)
  })

  for (const manifest of manifests) {
    if (manifest.client && !existsSync(manifest.client)) {
      throw new Error(
        `client entry for plugin "${manifest.name}" does not exist: ${manifest.client}`,
      )
    }
  }
  const clientEntries = manifests
    .filter((manifest) => manifest.client !== undefined)
    .map((manifest) => ({ name: manifest.name, clientPath: manifest.client! }))
  const typeEntries = manifests
    .filter((manifest) => manifest.types !== undefined)
    .map((manifest) => manifest.types!)
  const activePlugins = manifests.map((manifest) => manifest.name)

  const kernel = createKernel()
  const ctx = kernel.rootContext
  let server: ServerService | undefined
  let stopped = false

  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    try {
      if (server) await server.close().catch(() => undefined)
    } finally {
      try {
        kernel.shutdown()
      } finally {
        closeFlowxDatabase(config.dataDir)
      }
    }
  }

  try {
    for (const manifest of manifests) {
      if (!manifest.entry) continue
      const plugin = await loadHostPlugin(manifest)
      ctx.plugin(
        plugin,
        resolvePluginConfig(manifest, config, clientEntries, typeEntries, activePlugins),
      )
    }
    kernel.resolve()
    if (kernel.errors.length > 0) {
      throw new Error(`flowx failed to start plugins:\n${describeKernelErrors(kernel)}`)
    }
    // Recover only after all enabled plugins (including node plugins that may
    // sort after flowx-runtime) have applied and registered their nodes.
    const workflows = ctx.get<{ recover?: () => void }>('workflows')
    workflows?.recover?.()
    server = ctx.get<ServerService>('server')
    let url: string | undefined
    if (server) {
      await server.ready
      url = server.url(true)
    }
    return {
      kernel,
      ctx,
      config,
      manifests,
      server,
      url,
      stop,
    }
  } catch (error) {
    await stop().catch(() => undefined)
    throw error
  }
}
