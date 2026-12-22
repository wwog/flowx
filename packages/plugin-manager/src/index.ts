import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@flowx/kernel'
import { HttpError } from '@flowx/server'
import { discoverPlugins, readPluginManifest, readPluginState, writePluginState } from '@flowx/host'

const execFileAsync = promisify(execFile)
const MAX_UPLOAD_FILES = 4000
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024
const PLUGIN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

type PluginManifest = ReturnType<typeof readPluginManifest>

export type PluginSource = 'system' | 'external' | 'installed'

export interface PluginInfo {
  name: string
  version: string
  description: string
  source: PluginSource
  dir: string
  active: boolean
  enabled: boolean
  allowed: boolean
  hasHostEntry: boolean
  hasClient: boolean
  hostEntry?: string
  clientEntry?: string
  /** A client-only plugin can be activated/reloaded without a host restart. */
  hotReloadable: boolean
  updatedAt?: string
}

export interface PluginManagerConfig {
  dataDir?: string
  /** Directories that ship with the host (never modified by installation). */
  systemPluginDirs?: string[]
  /** Directories loaded in place as external plugins (never modified by installation). */
  externalPluginDirs?: string[]
  /** Where installed plugins are copied; defaults to <dataDir>/plugins. */
  installedPluginsDir?: string
  enabledPlugins?: string[]
  activePlugins?: string[]
}

export interface InstallResult {
  ok: true
  plugin: PluginInfo
  installedDir: string
  restartRequired: boolean
  hotReloaded: boolean
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function objectBody(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'BAD_REQUEST', 'request body must be a JSON object')
  }
  return value as Record<string, unknown>
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return value
}

function safeRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'BAD_REQUEST', 'uploaded file path must be a string')
  }
  const normalized = raw.replaceAll('\\', '/').replace(/^(\.\/)+/, '')
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) {
    throw new HttpError(400, 'BAD_REQUEST', `invalid uploaded file path "${raw}"`)
  }
  const parts = normalized.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new HttpError(400, 'BAD_REQUEST', `invalid uploaded file path "${raw}"`)
  }
  return parts.join('/')
}

function validateStagedPlugin(dir: string): PluginManifest {
  let manifest: PluginManifest
  try {
    manifest = readPluginManifest(dir)
  } catch (error) {
    throw new HttpError(400, 'INVALID_PLUGIN', errorMessage(error))
  }
  if (!PLUGIN_NAME_PATTERN.test(manifest.name)) {
    throw new HttpError(
      400,
      'INVALID_PLUGIN',
      `plugin name "${manifest.name}" must start with a letter or digit and contain only letters, digits, ".", "_" or "-"`,
    )
  }
  for (const field of ['entry', 'client'] as const) {
    const file = manifest[field]
    if (!file) continue
    if (!isInside(dir, file) || !existsSync(file) || !statSync(file).isFile()) {
      throw new HttpError(
        400,
        'INVALID_PLUGIN',
        `plugin "${manifest.name}" ${field} must be an existing file inside the plugin folder`,
      )
    }
  }
  return manifest
}

function locatePluginDirectory(root: string): string {
  const absolute = resolve(root)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new HttpError(400, 'PLUGIN_SOURCE_NOT_FOUND', `plugin folder was not found: ${root}`)
  }
  if (existsSync(join(absolute, 'plugin.json'))) return absolute
  const children = readdirSync(absolute, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        existsSync(join(absolute, entry.name, 'plugin.json')),
    )
    .map((entry) => join(absolute, entry.name))
  if (children.length === 1) return children[0]!
  if (children.length === 0) {
    throw new HttpError(
      400,
      'INVALID_PLUGIN',
      `folder "${root}" has no plugin.json (at its root or in a single child folder)`,
    )
  }
  throw new HttpError(
    400,
    'INVALID_PLUGIN',
    `folder "${root}" contains multiple plugins; select one plugin folder`,
  )
}

function copyPluginDir(source: string, destination: string): void {
  cpSync(source, destination, {
    recursive: true,
    dereference: true,
    filter: (file) => !resolve(file).split(sep).includes('.git'),
  })
}

function parseUploadedFiles(raw: unknown): Array<{ path: string; data: Buffer }> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, 'BAD_REQUEST', 'files must be a non-empty array')
  }
  if (raw.length > MAX_UPLOAD_FILES) {
    throw new HttpError(400, 'BAD_REQUEST', `too many files (limit ${MAX_UPLOAD_FILES})`)
  }
  const seen = new Set<string>()
  let totalBytes = 0
  const files: Array<{ path: string; data: Buffer }> = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new HttpError(400, 'BAD_REQUEST', 'each uploaded file must be an object')
    }
    const record = item as Record<string, unknown>
    const path = safeRelativePath(record.path)
    if (seen.has(path)) {
      throw new HttpError(400, 'BAD_REQUEST', `duplicate uploaded file path "${path}"`)
    }
    seen.add(path)
    if (typeof record.contentBase64 !== 'string') {
      throw new HttpError(400, 'BAD_REQUEST', `uploaded file "${path}" needs contentBase64`)
    }
    const data = Buffer.from(record.contentBase64, 'base64')
    totalBytes += data.length
    if (totalBytes > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'plugin upload is too large')
    }
    files.push({ path, data })
  }
  // A browser folder picker includes the selected folder name in every path.
  // Strip single top-level folders until plugin.json is at the root.
  let current = files
  for (let depth = 0; depth < 6 && !current.some((file) => file.path === 'plugin.json'); depth += 1) {
    const tops = new Set(current.map((file) => file.path.split('/')[0]))
    if (tops.size !== 1) break
    current = current
      .map((file) => ({ ...file, path: file.path.split('/').slice(1).join('/') }))
      .filter((file) => file.path.length > 0)
  }
  return current
}

function validateGitUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'BAD_REQUEST', 'url must be a string')
  }
  const url = raw.trim()
  if (!url || /[\0\r\n]/.test(url) || url.startsWith('-')) {
    throw new HttpError(400, 'BAD_GIT_URL', 'invalid git repository URL')
  }
  if (/^(https?|ssh|git|file):\/\//i.test(url)) return url
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:.+$/.test(url)) return url
  throw new HttpError(
    400,
    'BAD_GIT_URL',
    'git URL must use http(s)://, ssh://, git://, file:// or git@host:path',
  )
}

export class PluginManager {
  readonly installedDir: string
  private readonly dataDir: string
  private readonly systemDirs: string[]
  private readonly externalDirs: string[]
  private readonly enabled: Set<string> | null
  private state: ReturnType<typeof readPluginState>
  private readonly active: Set<string>
  private systemManifestsCache: PluginManifest[] | undefined
  private externalManifestsCache: PluginManifest[] | undefined

  constructor(config: PluginManagerConfig) {
    if (typeof config.dataDir !== 'string' || config.dataDir.length === 0) {
      throw new Error('flowx-plugins needs config.dataDir')
    }
    this.dataDir = resolve(config.dataDir)
    this.installedDir = resolve(config.installedPluginsDir ?? join(this.dataDir, 'plugins'))
    this.systemDirs = (config.systemPluginDirs ?? []).map((dir) => resolve(dir))
    this.externalDirs = (config.externalPluginDirs ?? []).map((dir) => resolve(dir))
    this.enabled = config.enabledPlugins === undefined ? null : new Set(config.enabledPlugins)
    this.state = readPluginState(this.dataDir)
    this.active = new Set(config.activePlugins ?? [])
    mkdirSync(this.installedDir, { recursive: true })
  }

  private systemManifests(): PluginManifest[] {
    if (!this.systemManifestsCache) {
      this.systemManifestsCache = discoverPlugins(this.systemDirs)
    }
    return this.systemManifestsCache
  }

  private installedManifests(): PluginManifest[] {
    if (!existsSync(this.installedDir)) return []
    return discoverPlugins([this.installedDir])
  }

  private externalManifests(): PluginManifest[] {
    if (this.externalDirs.length === 0) return []
    if (!this.externalManifestsCache) {
      this.externalManifestsCache = discoverPlugins(this.externalDirs)
    }
    return this.externalManifestsCache
  }

  private describe(manifest: PluginManifest, source: PluginSource): PluginInfo {
    const allowed = this.enabled === null || this.enabled.has(manifest.name)
    const info: PluginInfo = {
      name: manifest.name,
      version: manifest.version,
      description: manifest.description ?? '',
      source,
      dir: manifest.dir,
      active: this.active.has(manifest.name),
      allowed,
      enabled: allowed && (source === 'system' || !this.state.disabled.includes(manifest.name)),
      hasHostEntry: manifest.entry !== undefined,
      hasClient: manifest.client !== undefined,
      hotReloadable: manifest.client !== undefined && manifest.entry === undefined,
    }
    if (manifest.entry) info.hostEntry = relative(manifest.dir, manifest.entry)
    if (manifest.client) info.clientEntry = relative(manifest.dir, manifest.client)
    try {
      info.updatedAt = statSync(manifest.dir).mtime.toISOString()
    } catch {
      // The directory may have been removed concurrently; leave updatedAt out.
    }
    return info
  }

  list(): { plugins: PluginInfo[]; installedDir: string } {
    const plugins = [
      ...this.systemManifests().map((manifest) => this.describe(manifest, 'system')),
      ...this.externalManifests().map((manifest) => this.describe(manifest, 'external')),
      ...this.installedManifests().map((manifest) => this.describe(manifest, 'installed')),
    ]
    return {
      plugins: plugins.filter((p) => p.source === 'system' || !this.state.removed.includes(p.name)),
      installedDir: this.installedDir,
    }
  }

  private save(state: ReturnType<typeof readPluginState>): void {
    writePluginState(this.dataDir, state)
    this.state = state
  }

  private managed(name: unknown): PluginInfo {
    if (typeof name !== 'string' || !name) throw new HttpError(400, 'BAD_REQUEST', 'name is required')
    const plugin = this.list().plugins.find((item) => item.name === name)
    if (!plugin) throw new HttpError(404, 'PLUGIN_NOT_FOUND', '未找到插件')
    if (plugin.source === 'system') throw new HttpError(403, 'SYSTEM_PLUGIN', '系统插件不可修改')
    return plugin
  }

  setEnabled(body: unknown): PluginInfo {
    const { name, enabled } = objectBody(body)
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'BAD_REQUEST', 'enabled must be boolean')
    const plugin = this.managed(name)
    if (enabled && !plugin.allowed) {
      throw new HttpError(409, 'PLUGIN_NOT_ALLOWED', '请先将插件加入 enabledPlugins 并重启 flowx')
    }
    const disabled = this.state.disabled.filter((item) => item !== name)
    if (!enabled) disabled.push(plugin.name)
    this.save({ ...this.state, disabled })
    return { ...plugin, enabled }
  }

  remove(body: unknown): PluginInfo {
    const plugin = this.managed(objectBody(body).name)
    const { name, dir } = plugin
    const state = {
      disabled: this.state.disabled.filter((item) => item !== name),
      removed: plugin.source === 'external' || this.enabled?.has(name)
        ? [...this.state.removed, name]
        : this.state.removed,
    }
    if (plugin.source === 'external') {
      this.save(state)
    } else {
      if (dirname(dir) !== this.installedDir) {
        throw new HttpError(409, 'INVALID_PLUGIN_DIR', '只能删除安装目录下的插件子目录')
      }
      // Move the discovered directory out of the catalog before committing removal.
      const staging = mkdtempSync(join(this.dataDir, '.plugin-remove-'))
      const backup = join(staging, 'plugin')
      try {
        renameSync(dir, backup)
        try {
          this.save(state)
        } catch (error) {
          renameSync(backup, dir)
          throw error
        }
      } finally {
        if (!existsSync(backup) || this.state === state) rmSync(staging, { recursive: true })
      }
    }
    return plugin
  }

  private finalizeStagedPlugin(stagingRoot: string, stagedDir: string): InstallResult {
    const manifest = validateStagedPlugin(stagedDir)
    if (
      [...this.systemManifests(), ...this.externalManifests()].some(
        (item) => item.name === manifest.name,
      )
    ) {
      throw new HttpError(
        409,
        'PLUGIN_CONFLICT',
        `plugin "${manifest.name}" is already provided by a configured plugin directory`,
      )
    }
    const target = join(this.installedDir, manifest.name)
    if (!isInside(this.installedDir, target) || dirname(target) !== this.installedDir) {
      throw new HttpError(400, 'INVALID_PLUGIN', `invalid plugin name "${manifest.name}"`)
    }
    mkdirSync(this.installedDir, { recursive: true })
    const backup = join(stagingRoot, 'previous')
    const hadExisting = existsSync(target)
    if (hadExisting) renameSync(target, backup)
    try {
      renameSync(stagedDir, target)
      if (this.state.removed.includes(manifest.name)) {
        try {
          this.save({
            ...this.state,
            removed: this.state.removed.filter((name) => name !== manifest.name),
          })
        } catch (error) {
          renameSync(target, stagedDir)
          throw error
        }
      }
    } catch (error) {
      if (hadExisting && existsSync(backup) && !existsSync(target)) {
        try {
          renameSync(backup, target)
        } catch {
          // Preserve the original install error.
        }
      }
      throw new HttpError(500, 'PLUGIN_INSTALL_FAILED', errorMessage(error))
    }
    if (hadExisting) rmSync(backup, { recursive: true, force: true })
    const installedManifest = readPluginManifest(target)
    return {
      ok: true,
      plugin: this.describe(installedManifest, 'installed'),
      installedDir: this.installedDir,
      restartRequired: true,
      hotReloaded: false,
    }
  }

  setActive(name: string, active: boolean): void {
    if (active) this.active.add(name)
    else this.active.delete(name)
  }

  private withStaging<T>(work: (stagingRoot: string, stagedDir: string) => T): T {
    const stagingRoot = mkdtempSync(join(this.dataDir, '.plugin-install-'))
    const stagedDir = join(stagingRoot, 'plugin')
    try {
      return work(stagingRoot, stagedDir)
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(500, 'PLUGIN_INSTALL_FAILED', errorMessage(error))
    } finally {
      rmSync(stagingRoot, { recursive: true, force: true })
    }
  }

  installLocal(body: unknown): InstallResult {
    const data = objectBody(body)
    if (typeof data.path === 'string' && data.path.trim().length > 0) {
      const source = resolve(expandHome(data.path.trim()))
      const pluginDir = locatePluginDirectory(source)
      return this.withStaging((stagingRoot, stagedDir) => {
        copyPluginDir(pluginDir, stagedDir)
        return this.finalizeStagedPlugin(stagingRoot, stagedDir)
      })
    }
    if (Array.isArray(data.files)) {
      const files = parseUploadedFiles(data.files)
      return this.withStaging((stagingRoot, stagedDir) => {
        mkdirSync(stagedDir, { recursive: true })
        for (const file of files) {
          const target = resolve(stagedDir, file.path)
          if (!isInside(stagedDir, target)) {
            throw new HttpError(400, 'BAD_REQUEST', `invalid uploaded file path "${file.path}"`)
          }
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, file.data)
        }
        return this.finalizeStagedPlugin(stagingRoot, stagedDir)
      })
    }
    throw new HttpError(400, 'BAD_REQUEST', 'provide a local folder path or a files array')
  }

  async installGit(body: unknown): Promise<InstallResult> {
    const data = objectBody(body)
    const url = validateGitUrl(data.url)
    const ref = typeof data.ref === 'string' && data.ref.trim().length > 0 ? data.ref.trim() : undefined
    if (ref !== undefined && /[\0\r\n]/.test(ref)) {
      throw new HttpError(400, 'BAD_REQUEST', 'invalid git ref')
    }
    return this.withStagingAsync(async (stagingRoot, stagedDir) => {
      const cloneDir = join(stagingRoot, 'repo')
      try {
        await execFileAsync(
          'git',
          ['clone', '--depth', '1', ...(ref === undefined ? [] : ['--branch', ref]), url, cloneDir],
          { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
        )
      } catch (error) {
        const detail =
          error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
            ? error.stderr.trim()
            : errorMessage(error)
        throw new HttpError(400, 'PLUGIN_GIT_CLONE_FAILED', detail || 'git clone failed')
      }
      const pluginDir = locatePluginDirectory(cloneDir)
      copyPluginDir(pluginDir, stagedDir)
      return this.finalizeStagedPlugin(stagingRoot, stagedDir)
    })
  }

  private async withStagingAsync<T>(
    work: (stagingRoot: string, stagedDir: string) => Promise<T>,
  ): Promise<T> {
    const stagingRoot = mkdtempSync(join(this.dataDir, '.plugin-install-'))
    const stagedDir = join(stagingRoot, 'plugin')
    try {
      return await work(stagingRoot, stagedDir)
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(500, 'PLUGIN_INSTALL_FAILED', errorMessage(error))
    } finally {
      rmSync(stagingRoot, { recursive: true, force: true })
    }
  }
}

export function apply(ctx: Context, rawConfig: unknown): void {
  const manager = new PluginManager((rawConfig ?? {}) as PluginManagerConfig)
  const hotActivate = (result: InstallResult): InstallResult => {
    const info = result.plugin
    if (
      result.restartRequired === false ||
      !info.enabled ||
      !info.hasClient ||
      info.hasHostEntry
    ) {
      return result
    }
    const clientModules = ctx.get<{
      upsert?: (entry: { name: string; clientPath: string }) => unknown
    }>('clientModules')
    if (!clientModules || typeof clientModules.upsert !== 'function') return result
    const manifest = readPluginManifest(info.dir)
    if (!manifest.client) return result
    try {
      clientModules.upsert({ name: info.name, clientPath: manifest.client })
    } catch (error) {
      console.error(`[flowx-plugins] failed to hot-load plugin "${info.name}":`, error)
      return result
    }
    manager.setActive(info.name, true)
    return {
      ...result,
      plugin: { ...info, active: true },
      restartRequired: false,
      hotReloaded: true,
    }
  }
  const unloadClient = (plugin: PluginInfo) => {
    const modules = ctx.get<{ remove(name: string): boolean }>('clientModules')
    if (!modules || !plugin.hasClient || !plugin.active) return false
    modules.remove(plugin.name)
    if (!plugin.hasHostEntry) manager.setActive(plugin.name, false)
    return true
  }
  ctx.server.route('POST', '/api/plugins/enabled', (request) => {
    const plugin = manager.setEnabled(request.body)
    const result: InstallResult = {
      ok: true, plugin, installedDir: manager.installedDir,
      restartRequired: plugin.active !== plugin.enabled, hotReloaded: false,
    }
    if (!result.restartRequired || !plugin.hotReloadable) return result
    if (plugin.enabled) return hotActivate(result)
    if (!unloadClient(plugin)) return result
    return { ...result, plugin: { ...plugin, active: false }, restartRequired: false, hotReloaded: true }
  })
  ctx.server.route('POST', '/api/plugins/remove', (request) => {
    const plugin = manager.remove(request.body)
    const unloaded = unloadClient(plugin)
    return { ok: true, restartRequired: plugin.active && (plugin.hasHostEntry || !unloaded) }
  })
  ctx.server.route('GET', '/api/plugins', () => {
    const catalog = manager.list()
    const services = ctx.kernel.pluginServices()
    const plugins = catalog.plugins.map(plugin => {
      const host = services.find(item => item.name === plugin.name)
      if (!host) return plugin
      const dependents = services.filter(item => item !== host &&
        item.requires.some(name => host.provides.includes(name))).map(item => item.name)
      return { ...plugin, host: { ...host, dependents } }
    })
    return { ...catalog, plugins }
  })
  ctx.server.route('POST', '/api/plugins/install/local', (request) =>
    hotActivate(manager.installLocal(request.body)),
  )
  ctx.server.route('POST', '/api/plugins/install/git', async (request) =>
    hotActivate(await manager.installGit(request.body)),
  )
}

export const inject = ['server']
