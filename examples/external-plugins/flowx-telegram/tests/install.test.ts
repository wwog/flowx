import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { makeTempDir } from '../../../../tests/helpers.ts'
import { loadHostConfig, startHost } from '../../../../packages/host/src/index.ts'
import { defaultRepository } from '../../../../packages/marketplace/src/catalog.ts'

test('default marketplace previews and installs the standalone folder, and activates Apps without restarting', async t => {
  const dataDir = makeTempDir()
  const name = 'flowx-telegram'
  const config = { ...loadHostConfig('flowx.config.json'), dataDir, workflowsDir: join(dataDir, 'workflows'),
    listen: { host: '127.0.0.1', port: 0 } }
  // Exercise the bundled default index without contacting the published repository.
  const original = defaultRepository.url
  defaultRepository.url = pathToFileURL(join(dataDir, 'offline')).href
  t.after(() => { defaultRepository.url = original })
  const originalFetch = fetch
  const polls: AbortSignal[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!String(url).startsWith('https://api.telegram.org/')) return originalFetch(url, init)
    if (url.endsWith('/getUpdates')) return new Promise((_, reject) => {
      polls.push(init.signal!)
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
    return Response.json({ ok: true, result: url.endsWith('/getMe')
      ? { is_bot: true, id: 123456, username: 'flowx_bot' } : { url: '' } })
  })
  const first = await startHost(config)
  t.after(() => first.stop())
  async function request(action: string, body?: unknown) {
    const response = await fetch(first.url + '/api/marketplace/repositories/flowx/' + action, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result.error))
    return result
  }
  const { plugins, revision } = await request('plugins')
  assert.ok(plugins.find((item: any) => item.name === name)?.image.startsWith('data:image/svg+xml'))
  const preview = await request('preview', { name, revision })
  assert.ok(preview.registrations.triggers.includes('trigger.telegram'))
  const installed = await request('install', { name, revision, fingerprint: preview.fingerprint })
  assert.equal(installed.restartRequired, false)
  assert.equal(installed.hotReloaded, true)
  const app = async () => (await (await fetch(first.url + '/api/apps?local=1')).json()).find((a: any) => a.id === 'telegram')
  const telegram = await app()
  assert.equal(telegram.category, '即时通讯')
  assert.equal((await fetch(first.url + telegram.icon)).status, 200)
  assert.equal((await fetch(first.url + '/flowx/client/flowx-telegram.js')).status, 200)
  const bound = await fetch(first.url + '/api/apps/telegram/bind', { method: 'POST',
    headers: { 'x-flowx-apps': '1', 'content-type': 'application/json' }, body: JSON.stringify({ token: '123456:test-token' }) })
  assert.equal(bound.status, 200, await bound.text())
  assert.equal(polls.length, 1)
  for (const enabled of [false, true]) {
    const result = await fetch(first.url + '/api/plugins/enabled', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, enabled }) })
    assert.equal((await result.json()).hotReloaded, true)
    assert.equal(!!(await app()), enabled)
    assert.ok(polls[0].aborted)
    assert.equal(polls.length, enabled ? 2 : 1)
    if (enabled) {
      assert.equal((await app()).status, 'connected')
      assert.ok(!polls[1].aborted)
    }
    assert.equal(!!first.ctx.nodes.entry('telegram.send'), enabled)
    assert.equal(!!first.ctx.triggers?.get('telegram'), enabled)
  }
})
