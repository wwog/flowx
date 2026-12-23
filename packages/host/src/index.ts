import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Kernel } from '@flowx/kernel'
import { createKernel } from '@flowx/kernel'
import { pluginStorage } from './storage.ts'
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
import { HotPlugins } from './hot-plugins.ts'
import { validatePluginDirectory } from './plugin-check.ts'

export { probePlugin, copyRevision, validatePluginDirectory, pluginNamePattern } from './plugin-check.ts'
export type { HotPlugins } from './hot-plugins.ts'
export { readPluginState, writePluginState } from './plugin-state.ts'
export { loadHostConfig, type HostConfigFile, type ResolvedHostConfig } from './config.ts'
export { discoverPlugins, loadHostPlugin, readPluginManifest } from './loader.ts'

export interface HostInstance {
  kernel: Kernel
  ctx: Kernel['rootContext']
  config: ResolvedHostConfig
  manifests: PluginManifest[]
  server: ServerService | undefined
  /** Direct browser URL when the HTTP server is enabled. */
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
  mkdirSync(config.workflowsDir, { recursive: true })
  // An interrupted two-rename installation can leave the previous version
  // outside discovery. A present target means the new directory was published.
  const backup = join(config.dataDir, '.plugin-replacing')
  if (existsSync(backup)) {
    const old = validatePluginDirectory(backup)
    const target = join(installedPluginsDir, old.name)
    renameSync(backup, existsSync(target)
      ? join(mkdtempSync(join(config.dataDir, '.plugin-recovered-')), old.name)
      : target)
  }
  const discoveryDirs = [
    ...new Set([
      config.systemPluginDir,
      ...config.externalPluginDirs.map((dir) => resolve(dir)),
      resolve(installedPluginsDir),
    ]),
  ]
  const allManifests = discoverPlugins(discoveryDirs)
  const state = readPluginState(config.dataDir)
  const isSystem = (dir: string) => dir === config.systemPluginDir || dirname(dir) === config.systemPluginDir
  const available = new Set(allManifests.map((manifest) => manifest.name))
  // A deleted installation may still be named in the static allowlist.
  const enabled = config.enabledPlugins?.filter(
    (name) => available.has(name) || !state.removed.includes(name),
  )
  const manifests = selectEnabledPlugins(allManifests, enabled).filter(({ name, dir }) => {
    if (isSystem(dir)) return true
    return !state.disabled.includes(name) && !state.removed.includes(name)
  })

  const hot = manifests.filter(m => m.hotReload && !isSystem(m.dir))
  for (const manifest of manifests) {
    if (!hot.includes(manifest) && manifest.client && !existsSync(manifest.client)) {
      throw new Error(
        `client entry for plugin "${manifest.name}" does not exist: ${manifest.client}`,
      )
    }
  }
  const clientEntries = manifests
    .filter((manifest) => manifest.client !== undefined && !hot.includes(manifest))
    .map((manifest) => ({ name: manifest.name, clientPath: manifest.client! }))
  const activePlugins = manifests.map((manifest) => manifest.name)

  const kernel = createKernel(ctx => pluginStorage(ctx, config.dataDir))
  const revisions = new HotPlugins(kernel, config, manifests)
  const ctx = kernel.rootContext
  ctx.provide('hostLifecycle', Object.freeze({ get ready() { return revisions.writable } }))
  if (config.managed) {
    ctx.provide('desktop', Object.freeze({
      helper(plugin: string, name: string) {
        const manifest = manifests.find(item => item.name === plugin && isSystem(item.dir))
        if (!manifest || !/^[a-z0-9][a-z0-9_-]*$/.test(name)) return
        const file = join(manifest.dir, 'native', name)
        try {
          accessSync(file, constants.X_OK)
          return file
        } catch { return undefined }
      },
    }))
  }
  let server: ServerService | undefined
  let stopped = false

  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    revisions.stop()
    try {
      if (server) await server.close().catch(() => undefined)
    } finally {
      try {
        kernel.shutdown()
      } finally {
        revisions.dispose()
        closeFlowxDatabase(config.dataDir)
      }
    }
  }

  try {
    for (const manifest of manifests) {
      if (!manifest.entry || hot.includes(manifest)) continue
      const plugin = await loadHostPlugin(manifest)
      ctx.plugin(
        plugin,
        resolvePluginConfig(manifest, config, clientEntries, activePlugins, revisions),
      )
    }
    for (const manifest of hot) await revisions.initialize(manifest)
    kernel.resolve()
    if (kernel.errors.length > 0) {
      throw new Error(`flowx failed to start plugins:\n${describeKernelErrors(kernel)}`)
    }
    server = ctx.get<ServerService>('server')
    const url = (await server?.ready)?.url
    // Recovery can synchronously start subflows. Admit them once all plugins
    // are ready, then arm schedules without yielding to the HTTP event loop.
    const workflows = ctx.get<{ recover?: () => void }>('workflows')
    revisions.ready()
    workflows?.recover?.()
    ctx.emit('flowx/host-ready')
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
