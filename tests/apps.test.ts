import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { startExampleHost, type TestHost } from './host-helpers.ts'

const enabledPlugins = ['flowx-server', 'flowx-apps', 'flowx-app-tapd', 'flowx-app-jira']
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }

function credentials(t: TestContext, enabled = true) {
  for (const provider of ['JIRA', 'TAPD']) {
    for (const key of ['ID', 'SECRET']) {
      const name = 'FLOWX_' + provider + '_CLIENT_' + key
      const old = process.env[name]
      if (enabled) process.env[name] = 'test-' + key
      else delete process.env[name]
      t.after(() => {
        if (old === undefined) delete process.env[name]
        else process.env[name] = old
      })
    }
  }
}

async function begin(host: TestHost, id: string) {
  const response = await host.url('/api/apps/' + id + '/connect', post)
  assert.equal(response.status, 200)
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!
  const url = new URL((await response.json()).url)
  assert.equal(url.searchParams.get('client_id'), 'test-ID')
  assert.ok(!url.href.includes('test-SECRET'))
  const path = '/api/apps/' + id + '/callback'
  assert.equal(url.searchParams.get('redirect_uri'), host.base + path)
  const state = url.searchParams.get('state')!
  const callback = async (params = 'code=sample', providedCookie = cookie) => {
    const result = await host.url(path + '?state=' + state + '&' + params, {
      auth: false, headers: { cookie: providedCookie },
    })
    return result.text()
  }
  return { url, callback, state }
}

test('Apps discovers only loaded connectors and protects account operations', async t => {
  credentials(t, false)
  const h = await startExampleHost({ enabledPlugins: enabledPlugins.slice(0, 3) })
  t.after(() => h.host.stop())
  assert.equal((await h.url('/api/apps', { auth: false })).status, 401)
  const apps = await (await h.url('/api/apps')).json()
  assert.equal(apps.length, 1)
  assert.equal(apps[0].id, 'tapd')
  assert.equal(apps[0].oauth, false)
  assert.deepEqual(apps[0].token.fields.map((f: { name: string }) => f.name), ['account', 'project'])
  assert.equal((await h.url('/api/apps/jira/connect', post)).status, 404)
  assert.equal((await h.url('/api/apps/tapd/connect', post)).status, 409)
  assert.equal((await h.url('/api/apps/tapd/disconnect', { method: 'POST' })).status, 403)
  assert.equal((await h.url('/api/apps/tapd/connect', { ...post, auth: false })).status, 401)
})

test('TAPD binds once per browser attempt, persists encrypted, and disconnects across restarts', async t => {
  credentials(t)
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  let exchanges = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    assert.equal(url, 'https://api.tapd.cn/tokens/request_token')
    assert.equal(new Headers(init.headers).get('authorization'), 'Basic ' + Buffer.from('test-ID:test-SECRET').toString('base64'))
    assert.equal((init.body as URLSearchParams).get('code'), 'sample')
    exchanges++
    if (exchanges > 1) return Response.json({ status: 0, info: 'private' })
    return Response.json({ status: 1, data: {
      access_token: 'private-grant', expires_in: 7200, resource: { workspace_id: 100 },
    } })
  })
  const attempt = await begin(h, 'tapd')
  assert.equal(attempt.url.origin, 'https://www.tapd.cn')
  assert.equal(attempt.url.searchParams.get('scope'), 'story#read bug#read')
  assert.match(await attempt.callback('code=sample', ''), /apps\/invalid/)
  assert.equal(exchanges, 0)
  assert.match(await attempt.callback(), /apps\/connected/)
  assert.match(await attempt.callback(), /apps\/invalid/)
  assert.equal(exchanges, 1)
  const db = openFlowxDatabase(h.dataDir)
  const payload = db.prepare('SELECT payload FROM app_connections').get()!.payload as Uint8Array
  assert.equal(Buffer.from(payload).includes('private-grant'), false)
  assert.equal(statSync(join(h.dataDir, 'apps.key')).mode & 0o777, 0o600)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  const body = await (await h.url('/api/apps')).text()
  assert.doesNotMatch(body, /private-grant|test-SECRET/)
  assert.match(body, /项目 100/)
  assert.match(await (await begin(h, 'tapd')).callback('error=access_denied'), /apps\/cancelled/)
  const failure = await (await begin(h, 'tapd')).callback()
  assert.match(failure, /apps\/failed/)
  assert.doesNotMatch(failure, /private/)
  assert.equal((await h.host.ctx.apps.connection('tapd'))?.accessToken, 'private-grant')
  const stale = await begin(h, 'tapd')
  const future = Date.now() + 7201_000
  const clock = t.mock.method(Date, 'now', () => future)
  assert.match(await stale.callback(), /apps\/invalid/)
  assert.equal(await h.host.ctx.apps.connection('tapd'), undefined)
  const expired = await (await h.url('/api/apps')).json()
  assert.equal(expired.find((app: { id: string }) => app.id === 'tapd').status, 'expired')
  clock.mock.restore()
  const pending = await begin(h, 'tapd')
  assert.ok((await h.url('/api/apps/tapd/disconnect', post)).ok)
  assert.match(await pending.callback(), /apps\/invalid/)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.equal(await h.host.ctx.apps.connection('tapd'), undefined)
})

test('Jira Cloud verifies sites, serializes rotating refreshes and rejects stale writes', async t => {
  credentials(t)
  const h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  let count = 0
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    if (url === 'https://api.atlassian.com/oauth/token/accessible-resources') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer access-1')
      return Response.json([{ id: 'site1', name: 'Team', scopes: ['read:jira-work'] }])
    }
    assert.equal(url, 'https://auth.atlassian.com/oauth/token')
    const params = JSON.parse(String(init.body))
    assert.equal(params.client_secret, 'test-SECRET')
    if (count) assert.equal(params.refresh_token, 'rotation-' + count)
    else assert.equal(params.grant_type, 'authorization_code')
    count++
    if (count === 3) await blocked
    return Response.json({ access_token: 'access-' + count, refresh_token: 'rotation-' + count, expires_in: 60 })
  })
  const attempt = await begin(h, 'jira')
  assert.equal(attempt.url.origin, 'https://auth.atlassian.com')
  assert.match(attempt.url.searchParams.get('scope')!, /offline_access/)
  assert.match(await attempt.callback(), /apps\/connected/)
  clock.mock.mockImplementation(() => now + 61000)
  const service = h.host.ctx.apps
  const values = await Promise.all([service.connection('jira'), service.connection('jira')])
  assert.equal(count, 2)
  assert.equal(values[0]?.accessToken, 'access-2')
  assert.equal(values[1]?.label, 'Team')
  const list = await (await h.url('/api/apps')).text()
  assert.doesNotMatch(list, /access-2|rotation-2|test-SECRET/)
  clock.mock.mockImplementation(() => now + 122000)
  const pending = service.connection('jira')
  assert.ok((await h.url('/api/apps/jira/disconnect', post)).ok)
  release()
  assert.equal(await pending, undefined)
  assert.equal(await service.connection('jira'), undefined)
})

test('TAPD tokens work without OAuth, persist privately, and are replaced only on successful verification', async t => {
  credentials(t, false)
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  const requests: [string, string | null][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    const auth = new Headers(init.headers).get('authorization')
    requests.push([url, auth])
    if (auth === 'Bearer invalid-token') return Response.json({ status: 0, info: 'invalid-token' })
    if (url.includes('/bugs?')) return Response.json({ status: '1', data: [] })
    return Response.json({ status: 1, data: { nick: 'Dev' } })
  })
  const bind = (body: unknown) => h.url('/api/apps/tapd/bind', { ...post, body })
  assert.equal((await bind({ token: '  ' })).status, 400)
  assert.equal((await bind({ token: 'private-token', project: '1&limit=9' })).status, 400)
  assert.equal(requests.length, 0)
  assert.ok((await bind({ token: ' private-token ' })).ok)
  assert.deepEqual(requests[0], ['https://api.tapd.cn/users/info', 'Bearer private-token'])
  const payload = openFlowxDatabase(h.dataDir).prepare('SELECT payload FROM app_connections').get()!.payload as Uint8Array
  assert.equal(Buffer.from(payload).includes('private-token'), false)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  const failed = await bind({ token: 'invalid-token' })
  assert.equal(failed.status, 400)
  assert.doesNotMatch(await failed.text(), /invalid-token/)
  const list = await (await h.url('/api/apps')).text()
  assert.match(list, /Dev/)
  assert.doesNotMatch(list, /private-token|invalid-token/)
  assert.equal((await h.host.ctx.apps.connection('tapd'))?.accessToken, 'private-token')
  assert.ok((await bind({ account: 'api-user', token: 'other-token', project: '42' })).ok)
  assert.deepEqual(requests.at(-1), ['https://api.tapd.cn/bugs?workspace_id=42&limit=1&fields=id',
    'Basic ' + Buffer.from('api-user:other-token').toString('base64')])
  assert.doesNotMatch(await (await h.url('/api/apps')).text(), /api-user|other-token/)
})

test('Jira validates HTTPS destinations, pins probes to saved site, and discards a late bind on disconnect', async t => {
  credentials(t, false)
  const h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  let offline = false
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  let started!: () => void
  const verifying = new Promise<void>(resolve => { started = resolve })
  const requests: Array<[string, string | null]> = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    assert.equal(init.redirect, 'error')
    const auth = new Headers(init.headers).get('authorization')
    requests.push([url, auth])
    if (offline) throw new Error('internal details')
    if (auth === 'Bearer replacement') {
      started()
      await blocked
    }
    if (auth === 'Bearer expired-token') return new Response('expired-token', { status: 401 })
    return Response.json({ displayName: 'Team member' })
  })
  const bind = (url: string, token = 'personal-token', account?: string) =>
    h.url('/api/apps/jira/bind', { ...post, body: { url, token, account } })
  for (const invalid of ['', 'http://jira.org', 'https://a:b@jira.org', 'https://jira.org?x=1', 'https://jira.org/#x']) {
    assert.equal((await bind(invalid)).status, 400)
  }
  assert.equal(requests.length, 0)
  const site = 'https://team.atlassian.net'
  assert.ok((await bind(site, 'api-token', 'user@example.org')).ok)
  assert.deepEqual(requests[0], [site + '/rest/api/2/myself', 'Basic ' + Buffer.from('user@example.org:api-token').toString('base64')])
  offline = true
  const failedProbe = await h.url('/api/apps/jira/probe', post)
  assert.equal(failedProbe.status, 502)
  assert.doesNotMatch(await failedProbe.text(), /internal details/)
  assert.match(await (await h.url('/api/apps')).text(), /unverified/)
  offline = false
  const probe = await h.url('/api/apps/jira/probe', { ...post, body: { url: 'https://other.example.org' } })
  assert.ok(probe.ok)
  assert.deepEqual(requests.at(-1), requests[0])
  assert.doesNotMatch(await (await h.url('/api/apps')).text(), /unverified/)
  const failed = await bind(site, 'expired-token')
  assert.equal(failed.status, 400)
  assert.doesNotMatch(await failed.text(), /expired-token/)
  assert.equal((await h.host.ctx.apps.connection('jira'))?.accessToken, 'api-token')
  assert.ok((await bind('https://jira.org/team/')).ok)
  assert.deepEqual(requests.at(-1), ['https://jira.org/team/rest/api/2/myself', 'Bearer personal-token'])
  const pending = bind(site, 'replacement')
  await verifying
  assert.ok((await h.url('/api/apps/jira/disconnect', post)).ok)
  release()
  assert.equal((await pending).status, 409)
  assert.equal(await h.host.ctx.apps.connection('jira'), undefined)
  assert.equal((await h.url('/api/apps/jira/probe', post)).status, 409)
})
