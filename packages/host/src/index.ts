import { existsSync, mkdirSync, mkdtempSync, renameSync } from 'node:fs'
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
import { platformError } from './platforms.ts'

export { hostPlatform, platformError, validPlatforms } from './platforms.ts'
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
  const manifests = selectEnabledPlugins(allManifests, enabled).filter(({ name, dir, platforms }) => {
    if (platformError(platforms)) return false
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

  const kernel = createKernel(ctx => pluginStorage(ctx, config.dataDir))
  const revisions = new HotPlugins(kernel, config, manifests)
  const ctx = kernel.rootContext
  ctx.provide('hostLifecycle', Object.freeze({ get ready() { return revisions.writable } }))
  if (config.desktop) ctx.provide('desktop', config.desktop)
  let stopping: Promise<void> | undefined
  const stop = () => {
    if (!stopping) {
      // Abort and server-closing listeners can call stop() synchronously.
      const done = Promise.withResolvers<void>()
      stopping = done.promise
      done.resolve(shutdown())
    }
    return stopping
  }

  async function shutdown() {
    revisions.stop()
    // Startup may fail after the server plugin applies but before host readiness.
    try {
      await ctx.get<ServerService>('server')?.close().catch(() => {})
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
    // Link independent system modules together. Registration, external imports
    // and apply effects still follow the manifest order.
    const entries = manifests.filter(item => item.entry && !hot.includes(item))
    const imports = entries.map(manifest => ({
      manifest,
      pending: isSystem(manifest.dir)
        ? loadHostPlugin(manifest).then(plugin => ({ plugin }), error => ({ error }))
        : undefined,
    }))
    for (const { manifest, pending } of imports) {
      const result = await pending
      if (result && 'error' in result) throw result.error
      const plugin = result ? result.plugin : await loadHostPlugin(manifest)
      ctx.plugin(
        plugin,
        resolvePluginConfig(manifest, config, clientEntries, revisions),
      )
    }
    for (const manifest of hot) await revisions.initialize(manifest)
    if (kernel.errors.length > 0) {
      throw new Error(`flowx failed to start plugins:\n${describeKernelErrors(kernel)}`)
    }
    const server = ctx.get<ServerService>('server')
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
      get manifests() { return revisions.list() },
      server,
      url,
      stop,
    }
  } catch (error) {
    await stop().catch(() => undefined)
    throw error
  }
}
