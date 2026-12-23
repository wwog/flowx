import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@flowx/kernel'
import { HttpError } from '@flowx/server'
import {
  copyRevision, discoverPlugins, pluginNamePattern, probePlugin, readPluginManifest, readPluginState,
  validatePluginDirectory, writePluginState, type HotPlugins,
} from '@flowx/host'
import { fingerprint, registrations } from './preview.ts'
import { isNewer } from './version.ts'

export { isNewer }
const execFileAsync = promisify(execFile)
const MAX_UPLOAD_FILES = 4000
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024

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
  /** Eligible for live activation, subject to host lifecycle checks. */
  hotReloadable: boolean
  loadError?: string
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
  revisions?: HotPlugins
}

export interface InstallResult {
  ok: true
  plugin: PluginInfo
  installedDir: string
  restartRequired: boolean
  hotReloaded: boolean
}

interface Preview {
  plugin: PluginInfo
  currentVersion?: string
  registrations: Record<string, string[]>
  fingerprint: string
}

interface Review {
  preview?: boolean
  fingerprint?: unknown
}

export interface PluginInstaller {
  installedVersions(): Map<string, string>
  installDirectory(
    dir: string, expected: { name: string; version?: string }, signal: AbortSignal,
    review: Review & { updateFrom?: string },
  ): Promise<InstallResult | Preview>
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
  try {
    return validatePluginDirectory(dir)
  } catch (error) {
    throw new HttpError(400, 'INVALID_PLUGIN', errorMessage(error))
  }
}

async function checkBeforePublish(dir: string, signal?: AbortSignal) {
  const report = await probePlugin(dir, 'check', { signal })
  signal?.throwIfAborted()
  if (!report.ok) throw new HttpError(400, 'PLUGIN_CHECK_FAILED', report.phase + ': ' + report.error)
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

function copyRepositoryPlugin(source: string, destination: string): void {
  try {
    copyRevision(source, destination)
  } catch (error) {
    throw new HttpError(400, 'INVALID_PLUGIN', errorMessage(error))
  }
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
  private readonly revisions?: HotPlugins
  private changing = false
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
    this.revisions = config.revisions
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
      active: this.active.has(manifest.name) && !this.revisions?.failure(manifest.name),
      loadError: this.revisions?.failure(manifest.name),
      allowed,
      enabled: allowed && (source === 'system' || !this.state.disabled.includes(manifest.name)),
      hasHostEntry: manifest.entry !== undefined,
      hasClient: manifest.client !== undefined,
      hotReloadable: !manifest.entry || !!(manifest.hotReload && this.revisions && source !== 'system'),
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

  async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.revisions && !this.revisions.writable) throw new HttpError(409, 'PLUGIN_BUSY', '宿主正在启动或停止')
    if (this.changing) throw new HttpError(409, 'PLUGIN_BUSY', '正在变更插件，请稍后重试')
    this.changing = true
    try { return await work() } finally { this.changing = false }
  }

  async reload(body: unknown, signal: AbortSignal): Promise<InstallResult> {
    const plugin = this.managed(objectBody(body).name)
    const candidate = validateStagedPlugin(plugin.dir)
    if (!this.revisions || !(this.revisions.has(plugin.name) || plugin.loadError) ||
        !plugin.enabled || !candidate.hotReload || candidate.name !== plugin.name) {
      throw new HttpError(409, 'NOT_RELOADABLE', '仅可重新加载已启用且声明 hotReload 的同名主机插件')
    }
    await this.revisions.change(plugin.name, candidate, () => {}, { signal })
    this.setActive(plugin.name, true)
    this.externalManifestsCache = undefined
    return {
      ok: true, plugin: this.describe(candidate, plugin.source), installedDir: this.installedDir,
      restartRequired: false, hotReloaded: true,
    }
  }

  async setEnabled(body: unknown, signal?: AbortSignal): Promise<PluginInfo & { hotReloaded: boolean }> {
    const { name, enabled } = objectBody(body)
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'BAD_REQUEST', 'enabled must be boolean')
    const plugin = this.managed(name)
    if (enabled && !plugin.allowed) {
      throw new HttpError(409, 'PLUGIN_NOT_ALLOWED', '请先将插件加入 enabledPlugins 并重启 flowx')
    }
    const disabled = this.state.disabled.filter((item) => item !== name)
    if (!enabled) disabled.push(plugin.name)
    const save = () => this.save({ ...this.state, disabled })
    if (enabled && !plugin.active && !plugin.hasHostEntry) {
      await checkBeforePublish(plugin.dir, signal)
    }
    if (this.revisions && plugin.active !== enabled &&
        (this.revisions.has(plugin.name) || (plugin.hotReloadable && plugin.hasHostEntry))) {
      const candidate = enabled ? validateStagedPlugin(plugin.dir) : undefined
      if (candidate && candidate.name !== plugin.name) throw new Error('插件名称已改变，请重启')
      await this.revisions.change(plugin.name, candidate, save, { signal })
      this.setActive(plugin.name, enabled)
      if (candidate) this.externalManifestsCache = undefined
      const current = candidate ? this.describe(candidate, plugin.source) : { ...plugin, active: false, enabled }
      return { ...current, hotReloaded: true }
    }
    save()
    return { ...plugin, enabled, hotReloaded: false }
  }

  async remove(body: unknown, signal?: AbortSignal): Promise<PluginInfo> {
    const plugin = this.managed(objectBody(body).name)
    if (this.revisions?.has(plugin.name)) {
      await this.revisions.change(plugin.name, undefined, () => this.removeFiles(plugin), { signal })
      this.setActive(plugin.name, false)
      return { ...plugin, active: false }
    }
    this.removeFiles(plugin)
    return plugin
  }

  private removeFiles(plugin: PluginInfo) {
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
  }

  private async finalizeStagedPlugin(
    stagingRoot: string, stagedDir: string, signal?: AbortSignal, review: Review = {},
  ): Promise<InstallResult | Preview> {
    signal?.throwIfAborted()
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
    const info = this.describe(manifest, 'installed')
    const hot = !!(manifest.hotReload && info.enabled && this.revisions)
    if (this.revisions?.has(info.name) && !hot) {
      throw new HttpError(409, 'NOT_RELOADABLE', '请先停用运行中的热加载插件，再更换加载方式')
    }
    const conflict = this.installedManifests().find(other => other.name === info.name && other.dir !== target)
    if (conflict) throw new HttpError(409, 'PLUGIN_CONFLICT', '已在其他目录安装同名插件')
    let currentVersion
    if (existsSync(target)) {
      const old = readPluginManifest(target)
      currentVersion = old.version
      if (old.name !== info.name || (info.active && (!!old.entry !== !!manifest.entry || !!old.hotReload !== !!manifest.hotReload))) {
        throw new HttpError(409, 'PLUGIN_CONFLICT', '请先停用旧版本，再更换插件类型')
      }
    }
    if (review.preview || review.fingerprint !== undefined) {
      const digest = await fingerprint(stagedDir, currentVersion, info.enabled, signal)
      signal?.throwIfAborted()
      if (review.preview) return {
        plugin: { ...info, dir: target, updatedAt: undefined }, currentVersion,
        registrations: registrations(manifest), fingerprint: digest,
      }
      if (digest !== review.fingerprint) {
        throw new HttpError(409, 'PLUGIN_CHANGED', '插件内容或本地状态已变化，请重新核对后再操作')
      }
    }
    const commit = () => this.replaceFiles(stagingRoot, stagedDir, target, manifest.name)
    if (hot) {
      await this.revisions!.change(manifest.name, manifest, commit, { signal, installedDir: target })
      this.setActive(manifest.name, true)
    } else {
      // A separate check tool may have seen different files. Validate the
      // exact staged copy before publishing even for a client-only update.
      await checkBeforePublish(stagedDir, signal)
      commit()
    }
    const installedManifest = readPluginManifest(target)
    return {
      ok: true,
      plugin: this.describe(installedManifest, 'installed'),
      installedDir: this.installedDir,
      restartRequired: !hot,
      hotReloaded: hot,
    }
  }

  setActive(name: string, active: boolean): void {
    if (active) this.active.add(name)
    else this.active.delete(name)
  }

  private replaceFiles(staging: string, staged: string, target: string, name: string) {
    const backup = join(this.dataDir, '.plugin-replacing')
    if (existsSync(backup)) throw new Error('上一次安装未完成，请重启以恢复插件')
    const replacing = existsSync(target)
    if (replacing) renameSync(target, backup)
    try {
      renameSync(staged, target)
      if (replacing) renameSync(backup, join(staging, 'previous'))
      if (this.state.removed.includes(name)) {
        this.save({ ...this.state, removed: this.state.removed.filter(item => item !== name) })
      }
    } catch (error) {
      if (existsSync(target)) renameSync(target, staged)
      if (replacing) renameSync(existsSync(backup) ? backup : join(staging, 'previous'), target)
      throw error
    }
  }

  async installDirectory(
    dir: string, expected: { name: string; version?: string }, signal: AbortSignal,
    review: Review & { updateFrom?: string },
  ) {
    const current = this.list().plugins.find(plugin => plugin.name === expected.name)
    if (review.updateFrom !== undefined) {
      if (current?.source !== 'installed' || current.version !== review.updateFrom ||
          !isNewer(expected.version, current.version)) {
        throw new HttpError(409, 'UPDATE_UNAVAILABLE', '本地版本已变化或没有可更新的安装副本，请刷新市场')
      }
      if (!review.preview && !review.fingerprint) throw new HttpError(400, 'BAD_REQUEST', '请先核对并批准更新')
    } else if (current) {
      throw new HttpError(409, 'PLUGIN_CONFLICT', '已存在同名插件，请先在插件页查看或移除')
    }
    return this.withStaging(async (staging, staged) => {
      copyRepositoryPlugin(dir, staged)
      const manifest = validateStagedPlugin(staged)
      if (manifest.name !== expected.name || (expected.version !== undefined && manifest.version !== expected.version)) {
        throw new HttpError(400, 'PLUGIN_MISMATCH', 'plugin.json 中的名称或版本与市场索引不一致')
      }
      return this.finalizeStagedPlugin(staging, staged, signal, review)
    })
  }

  async installLocal(body: unknown, signal: AbortSignal, preview: boolean) {
    const data = objectBody(body)
    if (typeof data.path === 'string' && data.path.trim().length > 0) {
      const source = resolve(expandHome(data.path.trim()))
      const pluginDir = locatePluginDirectory(source)
      return this.withStaging(async (stagingRoot, stagedDir) => {
        copyPluginDir(pluginDir, stagedDir)
        return this.finalizeStagedPlugin(stagingRoot, stagedDir, signal, { preview, fingerprint: data.fingerprint })
      })
    }
    if (Array.isArray(data.files)) {
      const files = parseUploadedFiles(data.files)
      return this.withStaging(async (stagingRoot, stagedDir) => {
        mkdirSync(stagedDir, { recursive: true })
        for (const file of files) {
          const target = resolve(stagedDir, file.path)
          if (!isInside(stagedDir, target)) {
            throw new HttpError(400, 'BAD_REQUEST', `invalid uploaded file path "${file.path}"`)
          }
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, file.data)
        }
        return this.finalizeStagedPlugin(stagingRoot, stagedDir, signal, { preview, fingerprint: data.fingerprint })
      })
    }
    throw new HttpError(400, 'BAD_REQUEST', 'provide a local folder path or a files array')
  }

  async installGit(body: unknown, signal: AbortSignal, preview: boolean) {
    const data = objectBody(body)
    const url = validateGitUrl(data.url)
    const ref = typeof data.ref === 'string' && data.ref.trim().length > 0 ? data.ref.trim() : undefined
    if (ref !== undefined && /[\0\r\n]/.test(ref)) {
      throw new HttpError(400, 'BAD_REQUEST', 'invalid git ref')
    }
    return this.withStaging(async (stagingRoot, stagedDir) => {
      const cloneDir = join(stagingRoot, 'repo')
      try {
        await execFileAsync(
          'git',
          ['clone', '--depth', '1', ...(ref === undefined ? [] : ['--branch', ref]), url, cloneDir],
          { signal, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
        )
      } catch (error) {
        const detail =
          error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
            ? error.stderr.trim()
            : errorMessage(error)
        throw new HttpError(400, 'PLUGIN_GIT_CLONE_FAILED', detail || 'git clone failed')
      }
      const pluginDir = locatePluginDirectory(cloneDir)
      copyRepositoryPlugin(pluginDir, stagedDir)
      return this.finalizeStagedPlugin(stagingRoot, stagedDir, signal, { preview, fingerprint: data.fingerprint })
    })
  }

  developmentCatalog() {
    const system = new Set(this.systemManifests().map(item => item.name))
    return this.list().plugins.filter(p => p.source !== 'system' && !system.has(p.name)).map(p => ({
      name: p.name, version: p.version, description: p.description.slice(0, 256), source: p.source,
      enabled: p.enabled, active: p.active, hotReloadable: p.hotReloadable,
      hostEntry: p.hostEntry, clientEntry: p.clientEntry, dir: p.dir,
      sourceDir: p.source === 'external' ? p.dir : join(this.dataDir, 'plugin-dev', p.name),
    }))
  }

  async develop(
    action: 'check' | 'test' | 'install' | 'reload', name: string, node: string | undefined, input: unknown,
    signal: AbortSignal, approve: (detail: string) => Promise<boolean>,
  ) {
    if (!['check', 'test', 'install', 'reload'].includes(action) || !pluginNamePattern.test(name)) throw new Error('无效的插件名')
    if (this.systemManifests().some(item => item.name === name)) throw new Error('系统插件不可修改')
    const external = this.externalManifests().find(item => item.name === name)
    if (external && action === 'install') throw new Error('不能覆盖配置的外部插件')
    const source = external?.dir ?? join(this.dataDir, 'plugin-dev', name)
    if (!external && realpathSync(source) !== join(realpathSync(this.dataDir), 'plugin-dev', name)) {
      throw new Error('开发目录不能使用链接')
    }
    return this.withStaging(async (staging, dir) => {
      copyRevision(source, dir)
      const manifest = validateStagedPlugin(dir)
      if (manifest.name !== name) throw new Error('插件目录与清单名称不匹配')
      if (action === 'check') return probePlugin(dir, 'check', { signal })
      const testing = action === 'test'
      if (!testing && manifest.entry && !manifest.hotReload) throw new Error('该主机插件需通过插件页安装并重启')
      const detail = testing ? '在临时进程中测试' + (node ? '节点 ' + node : '插件') :
        action === 'install' ? '安装并加载插件' : external ? '重新加载外部插件' : '覆盖已安装副本并重新加载插件'
      if (!await approve(detail + ' ' + name + ' v' + manifest.version + '\n' + source +
          '\n插件代码可访问本机文件和网络。仅允许可信代码。')) throw new Error('用户未批准操作')
      signal.throwIfAborted()
      if (testing) return probePlugin(dir, 'test', { signal, node, input })
      return this.exclusive(async () => {
        const existing = this.list().plugins.find(p => p.name === name)
        if (external) {
          if (!this.revisions?.has(name) || existing?.source !== 'external' || !existing.enabled || !manifest.hotReload) {
            throw new Error('仅能重载运行中且声明 hotReload 的外部主机插件')
          }
          await this.revisions.change(name, manifest, () => {}, { signal, installedDir: source })
          this.externalManifestsCache = undefined
          return { ok: true, plugin: name, active: true, restartRequired: false }
        }
        if (action === 'install' ? !!existing : existing?.source !== 'installed' || !existing.active) {
          throw new Error('安装仅限新插件，重载仅限运行中的已安装插件')
        }
        if (!this.describe(manifest, 'installed').enabled) throw new Error('插件未获准启用')
        return this.finalizeStagedPlugin(staging, dir, signal)
      })
    })
  }

  private async withStaging<T>(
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
      try { rmSync(stagingRoot, { recursive: true, force: true }) }
      catch (error) { console.warn('Could not clean up plugin staging directory', error) }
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
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  const operation = (signal: AbortSignal) => AbortSignal.any([signal, lifetime.signal])
  const activate = (result: Preview | InstallResult) => {
    if ('fingerprint' in result) return result
    const installed = hotActivate(result)
    ctx.emit('flowx/plugins-changed')
    return installed
  }
  ctx.provide('pluginInstaller', {
    installedVersions: () => new Map(manager.list().plugins.filter(p => p.source === 'installed').map(p => [p.name, p.version])),
    installDirectory: (dir, expected, signal, review) => manager.exclusive(async () =>
      activate(await manager.installDirectory(dir, expected, operation(signal), review))),
  } satisfies PluginInstaller)
  ctx.provide('pluginDev', {
    list: () => manager.developmentCatalog(),
    async run(action: Parameters<PluginManager['develop']>[0], name: string, node: string | undefined, input: unknown,
      signal: AbortSignal, approve: (detail: string) => Promise<boolean>) {
      const result = await manager.develop(action, name, node, input, operation(signal), approve)
      if (!('installedDir' in result)) return result
      const activated = hotActivate(result)
      ctx.emit('flowx/plugins-changed')
      return { ok: true, plugin: name, active: activated.plugin.active, restartRequired: activated.restartRequired }
    },
  })
  ctx.server.route('POST', '/api/plugins/enabled', request => manager.exclusive(async () => {
    const { hotReloaded, ...plugin } = await manager.setEnabled(request.body, operation(request.signal))
    const result: InstallResult = {
      ok: true, plugin, installedDir: manager.installedDir,
      restartRequired: plugin.active !== plugin.enabled, hotReloaded,
    }
    if (!result.restartRequired || !plugin.hotReloadable || plugin.hasHostEntry) return result
    if (plugin.enabled) return hotActivate(result)
    if (!unloadClient(plugin)) return result
    return { ...result, plugin: { ...plugin, active: false }, restartRequired: false, hotReloaded: true }
  }))
  ctx.server.route('POST', '/api/plugins/remove', request => manager.exclusive(async () => {
    const plugin = await manager.remove(request.body, operation(request.signal))
    const unloaded = unloadClient(plugin)
    ctx.emit('flowx/plugins-changed')
    return { ok: true, restartRequired: plugin.active && (plugin.hasHostEntry || !unloaded) }
  }))
  ctx.server.route('POST', '/api/plugins/reload', request =>
    manager.exclusive(async () => {
      const result = await manager.reload(request.body, operation(request.signal))
      ctx.emit('flowx/plugins-changed')
      return result
    }))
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
  for (const action of ['preview', 'install']) {
    ctx.server.route('POST', '/api/plugins/' + action + '/local', request => manager.exclusive(async () =>
      activate(await manager.installLocal(request.body, operation(request.signal), action === 'preview'))))
    ctx.server.route('POST', '/api/plugins/' + action + '/git', request => manager.exclusive(async () =>
      activate(await manager.installGit(request.body, operation(request.signal), action === 'preview'))))
  }
}

export const inject = ['server']
