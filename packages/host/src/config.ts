import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export interface HostConfigFile {
  dataDir?: string
  workflowsDir?: string
  pluginDirs?: string[]
  /** Plugin folders loaded in place as external plugins (not copied). */
  externalPluginDirs?: string[]
  enabledPlugins?: string[]
  plugins?: Record<string, unknown>
  listen?: {
    host?: string
    port?: number
  }
  title?: string
}

export interface ResolvedHostConfig {
  configPath: string
  configDir: string
  dataDir: string
  workflowsDir: string
  pluginDirs: string[]
  externalPluginDirs: string[]
  enabledPlugins?: string[]
  pluginConfigs: Record<string, unknown>
  listen: { host: string; port: number }
  title: string
}

function expandPath(baseDir: string, value: string): string {
  let result = value
  if (result === '~') result = homedir()
  else if (result.startsWith('~/')) result = join(homedir(), result.slice(2))
  return isAbsolute(result) ? result : resolve(baseDir, result)
}

function readJsonFile(path: string): unknown {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(
      `cannot read flowx config at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    throw new Error(
      `flowx config at ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/**
 * Load and resolve a flowx host config.  Every filesystem path in the config
 * is relative to the config file, not to the process working directory.
 */
export function loadHostConfig(configPath?: string): ResolvedHostConfig {
  const resolvedPath = resolve(configPath ?? join(process.cwd(), 'flowx.config.json'))
  const raw = readJsonFile(resolvedPath)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`flowx config at ${resolvedPath} must be a JSON object`)
  }
  const file = raw as HostConfigFile
  const configDir = dirname(resolvedPath)

  if (file.dataDir !== undefined && typeof file.dataDir !== 'string') {
    throw new Error('flowx config: dataDir must be a string')
  }
  if (file.workflowsDir !== undefined && typeof file.workflowsDir !== 'string') {
    throw new Error('flowx config: workflowsDir must be a string')
  }
  if (file.pluginDirs !== undefined && !isStringArray(file.pluginDirs)) {
    throw new Error('flowx config: pluginDirs must be an array of strings')
  }
  if (file.externalPluginDirs !== undefined && !isStringArray(file.externalPluginDirs)) {
    throw new Error('flowx config: externalPluginDirs must be an array of strings')
  }
  if (file.enabledPlugins !== undefined && !isStringArray(file.enabledPlugins)) {
    throw new Error('flowx config: enabledPlugins must be an array of strings')
  }
  if (
    file.plugins !== undefined &&
    (typeof file.plugins !== 'object' || file.plugins === null || Array.isArray(file.plugins))
  ) {
    throw new Error('flowx config: plugins must be an object keyed by plugin name')
  }
  if (
    file.listen !== undefined &&
    (typeof file.listen !== 'object' || file.listen === null || Array.isArray(file.listen))
  ) {
    throw new Error('flowx config: listen must be an object')
  }
  const host = file.listen?.host ?? '127.0.0.1'
  const port = file.listen?.port ?? 8787
  if (typeof host !== 'string' || host.length === 0) {
    throw new Error('flowx config: listen.host must be a non-empty string')
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('flowx config: listen.port must be an integer between 0 and 65535')
  }

  const dataDir = expandPath(configDir, file.dataDir ?? '.flowx')
  const workflowsDir = expandPath(configDir, file.workflowsDir ?? 'workflows')
  const pluginDirs = (file.pluginDirs ?? ['plugins']).map((dir) =>
    expandPath(configDir, dir),
  )
  const externalPluginDirs = (file.externalPluginDirs ?? []).map((dir) =>
    expandPath(configDir, dir),
  )
  if (!existsSync(workflowsDir)) {
    throw new Error(`workflows directory does not exist: ${workflowsDir}`)
  }
  return {
    configPath: resolvedPath,
    configDir,
    dataDir,
    workflowsDir,
    pluginDirs,
    externalPluginDirs,
    enabledPlugins: file.enabledPlugins,
    pluginConfigs: file.plugins ?? {},
    listen: { host, port },
    title: typeof file.title === 'string' ? file.title : 'flowx',
  }
}
