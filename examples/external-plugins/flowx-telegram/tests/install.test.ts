import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { makeTempDir } from '../../../../tests/helpers.ts'
import { BASE_ENABLED } from '../../../../tests/host-helpers.ts'
import { loadHostConfig, startHost } from '../../../../packages/host/src/index.ts'
import { defaultRepository } from '../../../../packages/marketplace/src/catalog.ts'

test('default marketplace previews and installs the standalone folder, then exposes Apps on restart', async t => {
  const dataDir = makeTempDir()
  const name = 'flowx-telegram'
  const config = { ...loadHostConfig('flowx.config.json'), dataDir, workflowsDir: join(dataDir, 'workflows'),
    enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-marketplace'], listen: { host: '127.0.0.1', port: 0 } }
  // Exercise the bundled default index without contacting the published repository.
  const original = defaultRepository.url
  defaultRepository.url = pathToFileURL(join(dataDir, 'offline')).href
  t.after(() => { defaultRepository.url = original })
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
  assert.equal(installed.restartRequired, true)
  await first.stop()
  const next = await startHost({ ...config, enabledPlugins: [...config.enabledPlugins, name] })
  t.after(() => next.stop())
  const apps = await (await fetch(next.url + '/api/apps')).json()
  assert.equal(apps[0].id, 'telegram')
  assert.equal(apps[0].category, '即时通讯')
  assert.equal((await fetch(next.url + apps[0].icon)).status, 200)
  assert.equal((await fetch(next.url + '/flowx/client/flowx-telegram.js')).status, 200)
})
