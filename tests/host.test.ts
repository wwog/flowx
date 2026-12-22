import test from 'node:test'
import assert from 'node:assert/strict'
import { get } from 'node:http'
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
