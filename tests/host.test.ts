import test from 'node:test'
import assert from 'node:assert/strict'
import { get } from 'node:http'
import { expectLength } from './assertions.ts'
import { writeConfirmation } from './helpers.ts'
import { expectStatus, hostFor } from './host-helpers.ts'

test('default plugins serve the local workspace directly and reject foreign browser writes', async t => {
  const host = await hostFor(t, { enabledPlugins: null, seed: writeConfirmation })
  const { base, url } = host
  assert.equal(base, host.server.address()?.url)
  assert.equal(host.manifests.some(plugin => plugin.name === 'flowx-auth'), false)
  await expectStatus(url('/auth/session'), 404)
  const home = await expectStatus(fetch(base, { redirect: 'manual' }), 200)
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
  await expectStatus(start({ origin: 'https://unrelated.example' }), 403)
  await expectStatus(start({ 'sec-fetch-site': 'cross-site' }), 403)
  await expectStatus(start({ origin: base, 'sec-fetch-site': 'same-origin' }), 200)
  await host.ctx.workflows.waitForIdle()
  expectLength((await host.ctx.workflows.list({ definitionId: 'confirmation' })), 1)
})
