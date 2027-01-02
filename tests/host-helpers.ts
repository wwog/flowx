import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadHostConfig, startHost } from '../packages/host/src/index.ts'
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
  'flowx-discovery',
  'trigger-webhook',
]

export interface ExampleHostOptions {
  plugins?: Record<string, unknown>
  /** `null` omits enabledPlugins so every discovered plugin is enabled. */
  enabledPlugins?: string[] | null
  /** Extra plugin folders loaded in place and reported as external plugins. */
  externalPluginDirs?: string[]
  desktopKey?: string
  dataDir?: string
  title?: string
  workflowDir?: string
  seed?: (directory: string) => void
}

export async function expectStatus<T extends { status: number }>(request: Promise<T>, status: number) {
  const response = await request
  assert.equal(response.status, status, response instanceof Response ? response.url : undefined)
  return response
}

export async function expectJson(request: Promise<Response>, status = 200) {
  const response = await expectStatus(request, status)
  return response.json()
}

interface RequestOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
}

export type TestHost = Awaited<ReturnType<typeof startExampleHost>>

/**
 * Start a real host on an ephemeral loopback port. Tests that need workflows
 * supply their own directory, otherwise the host starts with an empty one.
 */
export async function startExampleHost(options: ExampleHostOptions = {}) {
  const repo = process.cwd()
  const dir = makeTempDir('example-host-')
  const dataDir = options.dataDir ?? join(dir, 'data')
  mkdirSync(dataDir, { recursive: true })
  symlinkSync(join(repo, 'plugins'), join(dir, 'plugins'), 'dir')
  const workflows = join(dataDir, 'workflows')
  if (options.workflowDir && !existsSync(workflows)) symlinkSync(options.workflowDir, workflows, 'dir')
  if (options.seed) {
    mkdirSync(workflows, { recursive: true })
    options.seed(workflows)
  }
  const configPath = join(dir, 'flowx.config.json')
  const configObject: Record<string, unknown> = {
    title: options.title ?? 'flowx test',
    dataDir,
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
  if (options.desktopKey) config.deviceLinkKey = options.desktopKey
  const host = await startHost(config)
  const base = host.url
  if (!base || !host.server) {
    await host.stop()
    throw new Error('test host was started without a server')
  }
  function url(path: string, init: RequestOptions = {}) {
    const headers: Record<string, string> = { ...init.headers }
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    return fetch(base + path, { method: init.method ?? 'GET', headers, body: JSON.stringify(init.body) })
  }
  return {
    dir, dataDir, base, url, server: host.server, ctx: host.ctx, kernel: host.kernel, stop: host.stop,
    get manifests() { return host.manifests },
    json: (path: string, init?: RequestOptions) => expectJson(url(path, init)),
  }
}

interface ManagedHost extends TestHost {
  restart(changes?: ExampleHostOptions): Promise<ManagedHost>
}

export async function hostFor(t: TestContext, options: ExampleHostOptions = {}): Promise<ManagedHost> {
  const instance = await startExampleHost(options)
  t.after(instance.stop)
  return Object.assign(instance, {
    async restart(changes?: ExampleHostOptions) {
      await instance.stop()
      return hostFor(t, { ...options, seed: undefined, dataDir: instance.dataDir, ...changes })
    },
  })
}

// Read complete JSON events in wire order. HTTP chunks can split a message
// or contain several messages including heartbeat comments.
export async function openSse(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  assert.match(response.headers.get('cache-control') ?? '', /no-cache/)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  return {
    close: () => reader.cancel(),
    async waitForEvent(predicate: (event: { event: string; data: any }) => boolean, label: string) {
      for (;;) {
        const boundary = buffer.indexOf('\n\n')
        if (boundary < 0) {
          const { value, done } = await reader.read()
          assert.ok(!done, 'stream closed before ' + label)
          buffer += value
          continue
        }
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        if (block.startsWith(':')) continue
        const match = block.match(/^event: (.+)\ndata: (.+)$/m)
        assert.ok(match, block)
        const message = { event: match[1], data: JSON.parse(match[2]) }
        if (predicate(message)) return message
      }
    },
    async expectEnd() {
      assert.equal(buffer, '')
      assert.ok((await reader.read()).done)
    },
  }
}
