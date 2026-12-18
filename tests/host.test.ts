import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadHostConfig, startHost } from '../packages/host/src/index.ts'
import { makeTempDir } from './helpers.ts'

test('host: config resolution, token gate, HTTP API, wait/resume, HTML shell and client bundles', async (t) => {
  const repo = process.cwd()
  const exampleConfig = loadHostConfig(join(repo, 'examples/basic/flowx.config.json'))
  assert.equal(exampleConfig.workflowsDir, join(repo, 'examples/basic/workflows'))
  assert.deepEqual(exampleConfig.listen, { host: '127.0.0.1', port: 8787 })

  const dir = makeTempDir('host-')
  const configPath = join(dir, 'flowx.config.json')
  const dataDir = join(dir, 'data')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(
    configPath,
    JSON.stringify({
      title: 'flowx test',
      dataDir: './data',
      workflowsDir: join(repo, 'examples/basic/workflows'),
      pluginDirs: [join(repo, 'plugins'), join(repo, 'examples/basic/plugins')],
      enabledPlugins: [
        'flowx-nodes',
        'flowx-definitions',
        'flowx-run-store-sqlite',
        'flowx-runtime',
        'flowx-server',
        'flowx-client-modules',
        'flowx-api',
        'demo-nodes',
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
  const token = server.accessToken
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.match(host.url ?? '', /flowx_token=/)

  const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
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
  assert.equal((await fetch(`${base}/api/definitions`)).status, 401)

  const definitions = await api('/api/definitions')
  assert.equal(definitions.status, 200)
  assert.deepEqual(
    definitions.json.definitions.map((item: any) => item.id),
    ['bugfix-demo', 'chengdu-weather', 'confirm-demo', 'hello', 'official-demo'],
  )

  const html = await fetch(`${base}/`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(html.status, 200)
  const htmlText = await html.text()
  assert.match(htmlText, /id="flowx-root"/)
  assert.match(htmlText, /__FLOWX_BOOT__/)
  assert.match(htmlText, /\/flowx\/client\/ui-shell\.js/)
  assert.match(htmlText, /\/flowx\/client\/ui-workbench\.js/)

  const kernelResponse = await fetch(`${base}/flowx/client-kernel.js`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(kernelResponse.status, 200)
  assert.match(kernelResponse.headers.get('content-type') ?? '', /javascript/)
  assert.match(await kernelResponse.text(), /export async function boot/)

  const workbenchResponse = await fetch(`${base}/flowx/client/ui-workbench.js`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(workbenchResponse.status, 200)
  assert.match(await workbenchResponse.text(), /slots\.register/)

  // A launch URL converts the token to an HttpOnly cookie and redirects.
  const launched = await fetch(`${base}/?flowx_token=${encodeURIComponent(token)}`, {
    redirect: 'manual',
  })
  assert.equal(launched.status, 303)
  const cookie = (launched.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  assert.match(cookie, /^flowx_token=/)
  const cookieResponse = await fetch(`${base}/api/definitions`, {
    headers: { cookie },
  })
  assert.equal(cookieResponse.status, 200)

  const started = await api('/api/runs', {
    method: 'POST',
    body: { definitionId: 'hello', input: { name: 'api' } },
  })
  assert.equal(started.status, 200)
  const helloRunId = started.json.runId
  await host.ctx.workflows.waitForIdle()
  const helloDetail = await api(`/api/runs/${helloRunId}`)
  assert.equal(helloDetail.json.run.status, 'completed')
  assert.deepEqual(helloDetail.json.run.output, { message: 'Hello, api!' })
  assert.ok(helloDetail.json.events.some((event: any) => event.type === 'run/completed'))

  const confirmStart = await api('/api/runs', {
    method: 'POST',
    body: { definitionId: 'confirm-demo', input: { question: '真的继续？' } },
  })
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
  assert.deepEqual(completed.json.run.output, { approved: true })

  const openWaits = await api('/api/waits?onlyOpen=1')
  assert.equal(openWaits.json.waits.length, 0)
  assert.equal((await api(`/api/waits/${waitId}`)).json.wait.status, 'resolved')
})
