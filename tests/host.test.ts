import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { join } from 'node:path'
import { loadHostConfig, startHost } from '../packages/host/src/index.ts'
import { makeTempDir, writeConfirmation } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('default plugins serve the local workspace directly and reject foreign browser writes', async t => {
  const workflowDir = makeTempDir('direct-access-')
  writeConfirmation(workflowDir)
  const { host, base, url } = await startExampleHost({ enabledPlugins: null, workflowDir })
  t.after(() => host.stop())
  assert.equal(host.url, base)
  assert.equal(host.manifests.some(plugin => plugin.name === 'flowx-auth'), false)
  assert.equal((await url('/auth/session')).status, 404)
  const home = await fetch(base, { redirect: 'manual' })
  assert.equal(home.status, 200)
  assert.equal(home.headers.has('set-cookie'), false)

  const status = await new Promise<number | undefined>((resolve, reject) => {
    get(base, { headers: { host: 'unrelated.example' } }, response => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(status, 403)
  const start = (headers: Record<string, string>) =>
    url('/api/runs', { method: 'POST', body: { definitionId: 'confirmation', input: { question: 'ok?' } }, headers })
  assert.equal((await start({ origin: 'https://unrelated.example' })).status, 403)
  assert.equal((await start({ 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await start({ origin: base, 'sec-fetch-site': 'same-origin' })).status, 200)
  await host.ctx.workflows.waitForIdle()
  assert.equal((await host.ctx.workflows.list({ definitionId: 'confirmation' })).length, 1)
})

test('host: direct browser URL, HTTP API, wait/resume, HTML shell and client bundles', async (t) => {
  const repo = process.cwd()
  const rootConfig = loadHostConfig(join(repo, 'flowx.config.json'))
  assert.equal(rootConfig.workflowsDir, join(repo, 'examples/basic/workflows'))
  assert.deepEqual(rootConfig.listen, { host: '127.0.0.1', port: 8787 })

  const dir = makeTempDir('host-')
  const configPath = join(dir, 'flowx.config.json')
  const workflowDir = join(dir, 'workflows')
  cpSync(rootConfig.workflowsDir, workflowDir, { recursive: true })
  writeConfirmation(workflowDir)
  const dataDir = join(dir, 'data')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(
    configPath,
    JSON.stringify({
      title: 'flowx test',
      dataDir: './data',
      workflowsDir: './workflows',
      pluginDirs: [join(repo, 'plugins')],
      enabledPlugins: [
        'flowx-nodes',
        'flowx-definitions',
        'flowx-run-store-sqlite',
        'flowx-runtime',
        'flowx-server',
        'flowx-client-modules',
        'flowx-api',
        'flowx-node-human',
        'ui-shell',
        'ui-workbench',
      ],
      listen: { host: '127.0.0.1', port: 0 },
    }),
  )

  const host = await startHost(configPath)
  t.after(async () => {
    await host.stop()
  })

  const server = host.server
  assert.ok(server)
  const base = server.address()?.url ?? ''
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(host.url, base)
  assert.equal(server.url(), base)

  const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
    const text = await response.text()
    let json: any = undefined
    try {
      json = text ? JSON.parse(text) : undefined
    } catch {
      json = undefined
    }
    return { status: response.status, text, json, headers: response.headers }
  }

  assert.equal((await fetch(`${base}/healthz`)).status, 200)

  const definitions = await api('/api/definitions')
  assert.equal(definitions.status, 200)
  assert.deepEqual(
    definitions.json.definitions.map((item: any) => item.id),
    ['chengdu-weather', 'confirmation'],
  )

  const html = await fetch(host.url, { redirect: 'manual' })
  assert.equal(html.status, 200)
  assert.equal(html.headers.has('set-cookie'), false)
  assert.equal(html.headers.has('location'), false)
  const htmlText = await html.text()
  assert.match(htmlText, /id="flowx-root"/)
  assert.match(htmlText, /__FLOWX_BOOT__/)
  assert.match(htmlText, /\/flowx\/client\/ui-shell\.js/)
  assert.match(htmlText, /\/flowx\/client\/ui-workbench\.js/)

  const kernelResponse = await fetch(`${base}/flowx/client-kernel.js`)
  assert.equal(kernelResponse.status, 200)
  assert.match(kernelResponse.headers.get('content-type') ?? '', /javascript/)
  assert.match(await kernelResponse.text(), /export async function boot/)

  const workbenchResponse = await fetch(`${base}/flowx/client/ui-workbench.js`)
  assert.equal(workbenchResponse.status, 200)
  assert.match(await workbenchResponse.text(), /slots\.register/)

  const missing = await api('/api/runs', {
    method: 'POST',
    body: { definitionId: 'hello', input: { name: 'api' } },
  })
  assert.equal(missing.status, 404)

  const confirmStart = await api('/api/runs', {
    method: 'POST',
    body: { definitionId: 'confirmation', input: { question: '真的继续？' } },
  })
  assert.equal(confirmStart.status, 200)
  const confirmRunId = confirmStart.json.runId
  await host.ctx.workflows.waitForIdle()

  const waiting = await api(`/api/runs/${confirmRunId}`)
  assert.equal(waiting.json.run.status, 'waiting')
  assert.equal(waiting.json.run.wait.payload.question, '真的继续？')
  assert.equal(waiting.json.run.wait.responseSchema.type, 'boolean')
  const waitId = waiting.json.run.wait.waitId

  const badResume = await api(`/api/waits/${waitId}/resume`, {
    method: 'POST',
    body: { payload: 'not-a-boolean' },
  })
  assert.equal(badResume.status, 400)
  assert.equal(badResume.json.error.code, 'SCHEMA_VALIDATION')
  assert.equal((await api(`/api/runs/${confirmRunId}`)).json.run.status, 'waiting')

  const resumed = await api(`/api/waits/${waitId}/resume`, {
    method: 'POST',
    body: { payload: true },
  })
  assert.equal(resumed.status, 200)
  await host.ctx.workflows.waitForIdle()
  const completed = await api(`/api/runs/${confirmRunId}`)
  assert.equal(completed.json.run.status, 'completed')
  assert.equal(completed.json.run.output, true)
  assert.ok(completed.json.events.some((event: any) => event.type === 'run/completed'))

  const openWaits = await api('/api/waits?onlyOpen=1')
  assert.equal(openWaits.json.waits.length, 0)
  assert.equal((await api(`/api/waits/${waitId}`)).json.wait.status, 'resolved')
})
