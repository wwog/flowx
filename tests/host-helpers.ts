import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadHostConfig, startHost, type HostInstance } from '../packages/host/src/index.ts'
import { makeTempDir } from './helpers.ts'

export const BASE_ENABLED = [
  'flowx-nodes',
  'flowx-definitions',
  'flowx-run-store-sqlite',
  'flowx-runtime',
  'flowx-server',
  'flowx-client-modules',
  'flowx-api',
  'flowx-blobs',
  'flowx-triggers',
  'flowx-workflow-call',
  'flowx-node-bash',
  'flowx-node-flow',
  'flowx-node-delay',
  'flowx-node-human',
  'flowx-plugins',
  'trigger-webhook',
  'ui-plugins',
]

export interface ExampleHostOptions {
  plugins?: Record<string, unknown>
  /** `null` omits enabledPlugins so every discovered plugin is enabled. */
  enabledPlugins?: string[] | null
  /** Extra plugin folders appended after the product plugins (test fixtures). */
  pluginDirs?: string[]
  /** Extra plugin folders loaded in place and reported as external plugins. */
  externalPluginDirs?: string[]
  dataDir?: string
  title?: string
  workflowDir?: string
}

export interface TestHost {
  host: HostInstance
  dir: string
  dataDir: string
  base: string
  token: string
  url(
    path: string,
    init?: {
      method?: string
      body?: unknown
      headers?: Record<string, string>
      auth?: boolean
    },
  ): Promise<Response>
}

/**
 * Start a real host with the example workflows and system node plugins in a fresh
 * temporary data directory.  Listen stays on 127.0.0.1 with an ephemeral port.
 */
export async function startExampleHost(options: ExampleHostOptions = {}): Promise<TestHost> {
  const repo = process.cwd()
  const dir = makeTempDir('example-host-')
  const dataDir = options.dataDir ?? join(dir, 'data')
  mkdirSync(dataDir, { recursive: true })
  const configPath = join(dir, 'flowx.config.json')
  const configObject: Record<string, unknown> = {
    title: options.title ?? 'flowx test',
    dataDir,
    workflowsDir: options.workflowDir ?? join(repo, 'examples/basic/workflows'),
    pluginDirs: [join(repo, 'plugins'), ...(options.pluginDirs ?? [])],
    externalPluginDirs: options.externalPluginDirs ?? [],
    // Keep example hosts independent of private credentials in the developer's plugin folder.
    plugins: {
      ...options.plugins,
      'flowx-apps': { useBundledClients: false, ...options.plugins?.['flowx-apps'] as object },
    },
    listen: { host: '127.0.0.1', port: 0 },
  }
  if (options.enabledPlugins !== null) {
    configObject.enabledPlugins = options.enabledPlugins ?? BASE_ENABLED
  }
  writeFileSync(configPath, JSON.stringify(configObject))
  const config = loadHostConfig(configPath)
  const host = await startHost(config)
  const server = host.server
  if (!server) throw new Error('test host was started without a server')
  const base = server.address()!.url
  const token = server.accessToken
  return {
    host,
    dir,
    dataDir,
    base,
    token,
    url(path, init = {}) {
      const headers: Record<string, string> = { ...(init.headers ?? {}) }
      if (init.auth !== false) headers.authorization = `Bearer ${token}`
      if (init.body !== undefined) headers['content-type'] = 'application/json'
      return fetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      })
    },
  }
}
