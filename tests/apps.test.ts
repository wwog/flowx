import type { ProjectService } from '../packages/projects/src/index.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { createServer } from 'node:http'
import { statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { bundleApps } from '../scripts/bundle-apps.ts'
import { startHost } from '../packages/host/src/index.ts'
import { makeTempDir } from './helpers.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { hostFor, startExampleHost, type TestHost } from './host-helpers.ts'

const testIcon = new URL('../packages/client-modules/src/favicon.png', import.meta.url)

const enabledPlugins = ['flowx-server', 'flowx-apps', 'flowx-app-tapd', 'flowx-app-jira']
const local = {
  enabledPlugins,
  plugins: { 'flowx-app-jira': { callbackPort: 0 }, 'flowx-app-tapd': { allowOAuth: true, callbackPort: 0 } },
}
const tokenOptions = {
  enabledPlugins,
  plugins: { 'flowx-app-jira': { allowToken: true }, 'flowx-app-tapd': { allowToken: true } },
}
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
  const authorization = await response.json()
  const url = new URL(authorization.url)
  assert.equal(url.searchParams.get('client_id'), 'test-ID')
  assert.ok(!url.href.includes('test-SECRET'))
  const path = '/api/apps/' + id + '/callback'
  const redirect = new URL(url.searchParams.get('redirect_uri')!)
  assert.equal(redirect.pathname, path)
  assert.equal(redirect.hostname, '127.0.0.1')
  assert.notEqual(redirect.origin, host.base)
  assert.ok(Number(redirect.port) > 0)
  const state = url.searchParams.get('state')!
  const callback = async (params = 'code=sample', providedCookie = cookie) => {
    const result = await fetch(redirect.href + '?state=' + state + '&' + params, {
      headers: { cookie: providedCookie },
    })
    return result.text()
  }
  return { url, callback, state, redirect, cookie, ticket: authorization.ticket }
}

test('Apps discovers only loaded connectors and protects account operations', async t => {
  credentials(t, false)
  const h = await hostFor(t, { enabledPlugins: enabledPlugins.slice(0, 3) })
  const apps = await (await h.url('/api/apps')).json()
  assert.equal(apps.length, 1)
  assert.equal(apps[0].id, 'tapd')
  assert.equal(apps[0].icon, '/api/apps/tapd/icon')
  const icon = await h.url(apps[0].icon)
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml')
  assert.match(await icon.text(), /^<svg\b/)
  assert.equal((await h.url('/api/apps/jira/icon')).status, 404)
  assert.equal(apps[0].view, 'projects')
  assert.equal(apps[0].oauth, false)
  assert.match(apps[0].token.help.url, /personal_token/)
  assert.deepEqual(apps[0].token.fields, [])
  assert.doesNotMatch(apps[0].token.hint, /项目 ID/)
  assert.equal(apps[0].redirectUri, undefined)
  assert.equal((await h.url('/api/apps/tapd/bind', post)).status, 400)
  assert.equal((await h.url('/api/apps/jira/connect', post)).status, 404)
  assert.equal((await h.url('/api/apps/tapd/connect', post)).status, 409)
  assert.equal((await h.url('/api/apps/tapd/disconnect', { method: 'POST' })).status, 403)
  assert.equal((await h.url('/api/apps/tapd/disconnect-preview', { method: 'POST' })).status, 403)
  assert.deepEqual((await (await h.url('/api/apps/tapd/disconnect-preview', post)).json()).workflows, [])
})

test('Apps supplies a default icon but still requires a category, view and connection method', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  h.host.ctx.plugin({ name: 'category-app', inject: ['apps'], apply(ctx) {
    const meta = { id: 'tool', name: 'Tool', description: '', category: '其他' }
    assert.throws(() => ctx.apps.register({ ...meta, view: 'tool' }), /connection method/)
    const local = { ...meta, async local() {} }
    // @ts-expect-error JS plugins must also declare the view at runtime
    assert.throws(() => ctx.apps.register(local), /category view/)
    assert.throws(() => ctx.apps.register({ ...local, view: ' ' }), /category view/)
    assert.throws(() => ctx.apps.register({ ...local, category: ' ', view: 'tool' }), /needs a category/)
    assert.throws(() => ctx.apps.register({ ...local, view: 'tool', icon: new URL('https://example.org/icon.png') }), /local PNG/)
    assert.throws(() => ctx.apps.register({ ...local, view: 'tool', icon: new URL('./icon.jpg', import.meta.url) }), /local PNG/)
    ctx.apps.register({ ...local, view: 'tool' })
  } })
  assert.ok((await h.url('/api/apps/tool/connect', post)).ok)
  const [app] = await (await h.url('/api/apps')).json()
  assert.equal(app.status, 'connected')
  assert.equal(app.view, 'tool')
  assert.equal(app.icon, '/api/apps/tool/icon')
  const icon = await h.url(app.icon)
  assert.equal(icon.status, 200)
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml')
  assert.match(await icon.text(), /^<svg\b/)
  assert.equal((await h.url('/api/apps/tool/details', post)).status, 404)
})

test('Local checks honor connector ownership, cancellation and disconnect during a probe', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const ctx = h.host.ctx
  const checking = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  const connector = {
    id: 'local', name: 'Local', category: 'test', description: 'test', view: 'local', icon: testIcon,
    async local() { checking.resolve(); await ready.promise },
    async localDetails() { reading.resolve(); await ready.promise; return { email: 'old@example.org' } },
  }
  ctx.plugin({ name: 'local-app', inject: ['apps'], apply(child) { child.apps.register(connector) } })
  const status = async () => (await (await h.url('/api/apps')).json())[0].status
  const check = async () => true
  await assert.rejects(ctx.apps.checkLocal({ ...connector }, check), /未找到本机应用/)
  assert.equal(await ctx.apps.checkLocal(connector, check), true)
  const abort = new AbortController()
  const cancelled = ctx.apps.checkLocal(connector, check, abort.signal)
  abort.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal(await status(), 'connected')
  const pending = h.url('/api/apps/local/probe', post)
  const details = h.url('/api/apps/local/details', post)
  await Promise.all([checking.promise, reading.promise])
  assert.equal((await h.url('/api/apps/local/disconnect', post)).status, 200)
  ready.resolve()
  assert.equal((await pending).status, 409)
  const stale = await details
  assert.equal(stale.status, 409)
  assert.doesNotMatch(await stale.text(), /old@example/)
  assert.equal(await status(), 'disconnected')
  await assert.rejects(ctx.apps.checkLocal(connector, check), /已断开/)
  assert.equal((await h.url('/api/apps/local/connect', post)).status, 200)
  assert.equal(await status(), 'connected')
})

test('live token probes preserve the same account, reject changed IDs and ignore superseded results', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const { ctx } = h.host
  let resets = 0
  const initial = { label: 'first', resourceIds: ['stable'] }
  let probe: () => Promise<typeof initial | 'retrying'> = async () => 'retrying'
  ctx.plugin({ name: 'sample-live', inject: ['apps'], apply(child) {
    child.apps.register({
      id: 'live', name: 'Live', description: 'test', view: 'live', category: 'test',
      token: { fields: [], hint: 'test', verify: async () => initial, probe: () => probe() },
      onReset() { resets++ },
    })
  } })
  const bind = () => h.url('/api/apps/live/bind', { ...post, body: { token: 'secret' } })
  const check = () => h.url('/api/apps/live/probe', post)
  const meta = async () => (await (await h.url('/api/apps')).json())[0]
  assert.ok((await bind()).ok)
  const epoch = ctx.apps.bindingEpoch('live')
  const grant = (await ctx.apps.connection('live'))!
  const retry = await check()
  assert.equal(retry.status, 502)
  assert.equal((await retry.json()).error.code, 'VERIFY_RETRYING')
  assert.ok(ctx.apps.isCurrent('live', grant))
  assert.equal((await meta()).status, 'connected')
  probe = async () => ({ ...initial, label: 'renamed' })
  assert.ok((await check()).ok)
  assert.equal((await meta()).label, 'renamed')
  assert.equal(ctx.apps.bindingEpoch('live'), epoch)
  assert.equal(resets, 1)
  probe = async () => ({ label: 'renamed', resourceIds: ['other'] })
  assert.equal((await check()).status, 400)
  assert.equal((await meta()).status, 'unverified')
  probe = async () => 'retrying'
  assert.equal((await check()).status, 502)
  assert.equal(ctx.apps.isCurrent('live', grant), false)
  assert.deepEqual((await ctx.apps.connection('live'))?.resourceIds, ['stable'])
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<typeof initial>()
  probe = () => { started.resolve(); return late.promise }
  const pending = check()
  await started.promise
  assert.ok((await bind()).ok)
  late.resolve({ ...initial, label: 'stale' })
  assert.equal((await pending).status, 409)
  assert.equal((await meta()).label, 'first')
  assert.equal(resets, 2)
})

test('channel reminders acknowledge only their own failures and cannot outlive a binding', async t => {
  const { host: { ctx } } = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const health = ctx.apps.channelHealth(ctx.storage, 'test', () => 'redacted')
  const original = new AbortController()
  const first = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  const sent: string[] = []
  health.start(original.signal, text => {
    sent.push(text)
    return sent.length === 1 ? first.promise : late.promise
  })
  for (let i = 0; i < 25; i++) health.undelivered('send', new Error('private'))
  assert.equal(health.diagnostics().failures.length, 20)
  health.polled()
  health.polled()
  assert.equal(sent.length, 1)
  health.undelivered('send', new Error('private'))
  first.resolve()
  await first.promise
  health.polled()
  assert.equal(sent.length, 2)
  original.abort()
  health.reset()
  health.start(new AbortController().signal, async text => { sent.push(text) })
  late.reject(new Error('old session'))
  await late.promise.catch(() => {})
  health.polled()
  assert.equal(sent.length, 2)
  assert.deepEqual(health.diagnostics().failures, [])
  assert.doesNotMatch(sent.join(''), /private|old session/)
})

test('replacing a pending scan with OAuth rejects the late grant without consuming the OAuth ticket', async t => {
  credentials(t)
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const polling = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const outcomes: boolean[] = []
  h.host.ctx.plugin({ name: 'mixed-app', inject: ['apps'], apply(ctx) {
    ctx.apps.register({
      id: 'mixed', name: 'Mixed', category: 'test', view: 'mixed', description: '', icon: testIcon,
      qr: {
        async probe() {},
        async start() {
          return { image: 'qr', expires: Date.now() + 60_000, async poll() {
            polling.resolve()
            await release.promise
            return {
              grant: { method: 'qr', sessionId: 'old', fields: {}, label: 'stale', resourceIds: [] },
              bind() { assert.fail('a stale scan must not commit') },
              finish(ok) { outcomes.push(ok) },
            }
          } }
        },
      },
      oauth: {
        callbackPort: 0, clientIdEnv: 'FLOWX_JIRA_CLIENT_ID', clientSecretEnv: 'FLOWX_JIRA_CLIENT_SECRET',
        authorize({ clientId, redirectUri, state }) {
          return new URL('https://example.org/?' + new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state }))
        },
        async exchange() {
          return { accessToken: 'new', label: 'current', resourceIds: [], expiresAt: Date.now() + 60_000 }
        },
      },
    })
  } })
  const scan = '/api/apps/mixed/scan'
  const { ticket } = await (await h.url(scan, post)).json()
  const late = h.url(scan, { ...post, body: { ticket } })
  await polling.promise
  const oauth = await begin(h, 'mixed')
  release.resolve()
  assert.equal((await late).status, 409)
  assert.deepEqual(outcomes, [false])
  assert.equal(await h.host.ctx.apps.connection('mixed'), undefined)
  assert.match(await oauth.callback(), /授权成功/)
  assert.equal((await h.host.ctx.apps.connection('mixed'))?.label, 'current')
})

test('native device authorization keeps private credentials on the host and rejects late approvals', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const grant = {
    accessToken: 'private-token', deviceFields: { secret: 'private-client' },
    label: 'Signed in', resourceIds: ['account'], expiresAt: Date.now() + 3600_000,
  }
  const approvals: Array<ReturnType<typeof Promise.withResolvers<typeof grant>>> = []
  const previous: (string | undefined)[] = []
  const signals: AbortSignal[] = []
  const open = t.mock.method(childProcess, 'execFile', () => assert.fail('unexpected browser'))
  h.host.ctx.plugin({ name: 'native-test', inject: ['apps'], apply(ctx) {
    ctx.apps.register({
      id: 'native', name: 'Native', view: 'native', category: 'test', description: '',
      device: {
        clientId: 'test', issuer: 'https://example.org', nativeHint: '请在本机应用中确认',
        async start(signal, old) {
          signals.push(signal)
          previous.push(old?.deviceFields?.secret)
          const approval = Promise.withResolvers<typeof grant>()
          approvals.push(approval)
          return { expires: 60, wait: () => approval.promise }
        },
        async refresh(current) { return current },
        async probe() {},
      },
    })
  } })
  const path = '/api/apps/native/'
  const start = async () => {
    const result = await (await h.url(path + 'connect', { ...post, body: { openBrowser: true } })).json()
    assert.deepEqual(Object.keys(result), ['ticket'])
    return result.ticket
  }
  const status = async (ticket: string, cancel = false) =>
    (await (await h.url(path + 'authorization', { ...post, body: { ticket, cancel } })).json()).status
  assert.equal((await h.url(path + 'connect', { ...post, headers: { ...post.headers, origin: 'https://other.example' } })).status, 403)
  assert.equal((await h.url(path + 'scan', post)).status, 409)
  const first = await start()
  assert.equal(await status(first), 'pending')
  const second = await start()
  assert.equal(signals[0].aborted, true)
  approvals[0].resolve(grant)
  assert.equal(await status(first), 'invalid')
  assert.equal(await h.host.ctx.apps.connection('native'), undefined)
  approvals[1].resolve(grant)
  assert.equal(await status(second), 'connected')
  const apps = await (await h.url('/api/apps')).json()
  assert.equal(apps[0].nativeHint, '请在本机应用中确认')
  assert.doesNotMatch(JSON.stringify(apps), /private-|deviceFields|accessToken/)
  const third = await start()
  assert.deepEqual(previous, [undefined, undefined, 'private-client'])
  assert.equal(await status(third, true), 'cancelled')
  assert.equal(signals[2].aborted, true)
  approvals[2].resolve({ ...grant, label: 'late' })
  assert.equal((await h.host.ctx.apps.connection('native'))?.label, 'Signed in')
  assert.equal(open.mock.callCount(), 0)
})

test('native device authorization refuses a public deployment even without openBrowser', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'],
    plugins: { 'flowx-apps': { publicOrigin: 'https://example.org' } } })
  h.host.ctx.plugin({ name: 'native-test', inject: ['apps'], apply(ctx) {
    ctx.apps.register({
      id: 'native', name: 'Native', view: 'native', category: 'test', description: '',
      device: {
        clientId: 'test', issuer: 'https://example.org', nativeHint: '等待授权',
        async start() { throw Error('unexpected launch') },
        async refresh(current) { return current },
        async probe() {},
      },
    })
  } })
  assert.equal((await h.url('/api/apps/native/connect', post)).status, 403)
})

test('Private Apps distribution supplies credentials without user setup and isolates issuers', async t => {
  credentials(t, false)
  const dir = makeTempDir('apps-release-')
  const destination = join(dir, 'plugins', 'flowx-apps')
  const jira = { plugin: 'flowx-app-jira', id: 'jira', clientId: 'release-id', clientSecret: 'release-secret' }
  const tapd = { plugin: 'flowx-app-tapd', id: 'tapd', clientId: 'tapd-id', clientSecret: 'tapd-secret' }
  assert.throws(() => bundleApps(destination, 'invalid-release-secret'), /^Error: Invalid flowx-apps OAuth client bundle$/)
  assert.throws(() => bundleApps(destination, JSON.stringify([jira, jira])), /Invalid flowx-apps/)
  bundleApps(destination, JSON.stringify([jira, tapd]))
  assert.equal(statSync(join(destination, 'oauth-clients.json')).mode & 0o777, 0o600)
  symlinkSync(resolve('plugins/flowx-apps/node_modules'), join(destination, 'node_modules'), 'dir')
  const config = join(dir, 'flowx.config.json')
  const launch = async (baseUrl?: string, useBundledClients = true) => {
    writeFileSync(config, JSON.stringify({
      externalPluginDirs: ['flowx-server', 'flowx-app-jira', 'flowx-app-tapd', 'flowx-client-modules']
        .map(name => resolve('plugins', name)),
      plugins: {
        ...local.plugins, 'flowx-apps': { useBundledClients }, 'flowx-app-jira': { callbackPort: 0, baseUrl },
      },
      listen: { host: '127.0.0.1', port: 0 },
    }))
    return startHost(config)
  }
  let host = await launch()
  t.after(() => host.stop())
  const request = (path: string, action = false) => fetch(host.server!.address()!.url + path, {
    method: action ? 'POST' : 'GET',
    headers: post.headers,
  })
  // Only the publisher had the app secrets. Exercise the token endpoint from the installed plugin.
  const network = globalThis.fetch
  let exchanged = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return network(url, init)
    assert.equal(url, 'https://api.tapd.cn/tokens/request_token')
    assert.equal(new Headers(init.headers).get('authorization'), 'Basic ' + Buffer.from('tapd-id:tapd-secret').toString('base64'))
    exchanged = true
    return Response.json({ status: 1, data: {
      access_token: 'release-grant', expires_in: 7200, resource: { workspace_id: 102 },
    } })
  })
  for (const app of [jira, tapd]) {
    const response = await request('/api/apps/' + app.id + '/connect', true)
    assert.equal(response.status, 200)
    const { url, ticket } = await response.json()
    assert.equal(new URL(url).searchParams.get('client_id'), app.clientId)
    assert.ok(ticket && !url.includes(ticket))
    assert.ok(!url.includes(app.clientSecret))
    if (app === tapd) {
      const params = new URL(url).searchParams
      const redirect = params.get('redirect_uri') + '?code=example&state=' + params.get('state')
      const cookie = response.headers.get('set-cookie')!.split(';')[0]
      assert.match(await (await fetch(redirect, { headers: { cookie } })).text(), /授权成功/)
      assert.equal(exchanged, true)
    }
  }
  for (const path of ['/api/apps', '/flowx/client/flowx-apps.js', '/']) {
    const response = await request(path)
    assert.equal(response.status, 200)
    assert.doesNotMatch(await response.text(), /release-secret|release-id|tapd-secret|tapd-id|release-grant/)
  }
  assert.equal((await request('/api/apps/jira/bind', true)).status, 409)
  assert.equal((await request('/flowx/client/flowx-apps/rev/oauth-clients.json')).status, 404)
  assert.equal((await request('/api/apps/jira/configure', true)).status, 404)
  await host.stop()
  host = await launch('https://another.example.org')
  assert.equal((await host.ctx.apps.connection('tapd'))?.label, '项目 102')
  assert.equal((await request('/api/apps/jira/connect', true)).status, 409)
  assert.equal((await request('/api/apps/jira/bind', true)).status, 409)
  await host.stop()
  host = await launch(undefined, false)
  assert.equal((await request('/api/apps/jira/connect', true)).status, 409)
})

test('Desktop Jira starts once in the system browser and requires that browser’s callback cookie', async t => {
  credentials(t)
  const h = await hostFor(t, local)
  const launches: string[] = []
  let failed = true
  t.mock.method(childProcess, 'execFile', (file: string, args: string[], _options: unknown, done: (err?: Error) => void) => {
    assert.equal(file, process.platform === 'darwin' ? '/usr/bin/open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open')
    launches.push(args.at(-1)!)
    done(failed ? new Error('private launch details') : undefined)
  })
  const connect = () => h.url('/api/apps/jira/connect', { ...post, body: { openBrowser: true, url: 'https://ignored.invalid' } })
  const error = await connect()
  assert.equal(error.status, 503)
  assert.doesNotMatch(await error.text(), /private launch details|start=/)
  await assert.rejects(fetch(launches[0]), /fetch failed/)
  failed = false
  const result = await connect()
  const { ticket, url } = await result.json()
  assert.ok(ticket)
  assert.equal(url, undefined)
  assert.equal(result.headers.get('set-cookie'), null)
  assert.equal(launches.length, 2)
  const start = new URL(launches[1])
  assert.equal(start.hostname, '127.0.0.1')
  assert.equal(start.pathname, '/api/apps/jira/callback')
  assert.deepEqual([...start.searchParams.keys()], ['start'])
  assert.ok(!start.href.includes(ticket))
  const wrong = await fetch(start.origin + start.pathname + '?start=bad', { redirect: 'manual' })
  assert.equal(wrong.headers.get('location'), null)
  const opened = await fetch(start, { redirect: 'manual' })
  assert.equal(opened.status, 302)
  assert.equal(opened.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(opened.headers.get('cache-control'), 'no-store')
  const consent = new URL(opened.headers.get('location')!)
  assert.equal(consent.origin, 'https://auth.atlassian.com')
  assert.ok(!consent.href.includes(ticket) && !consent.href.includes(start.searchParams.get('start')!))
  const cookie = opened.headers.get('set-cookie')!
  assert.match(cookie, /HttpOnly; SameSite=Lax; Path=\/api\/apps\/jira\/callback/)
  assert.equal((await fetch(start, { redirect: 'manual' })).headers.get('location'), null)
  const callback = new URL(consent.searchParams.get('redirect_uri')!)
  assert.equal(callback.href, start.origin + start.pathname)
  callback.searchParams.set('state', consent.searchParams.get('state')!)
  callback.searchParams.set('error', 'access_denied')
  assert.match(await (await fetch(callback)).text(), /已失效/)
  const check = async () => (await h.url('/api/apps/jira/authorization', { ...post, body: { ticket } })).json()
  assert.deepEqual(await check(), { status: 'pending' })
  const landing = await fetch(callback, { headers: { cookie: cookie.split(';')[0] } })
  assert.match(await landing.text(), /已取消授权/)
  assert.match(landing.headers.get('set-cookie')!, /Max-Age=0/)
  assert.deepEqual(await check(), { status: 'cancelled' })
})

test('Desktop token help opens only the registered HTTPS destination', async t => {
  credentials(t, false)
  const h = await hostFor(t, { enabledPlugins })
  const opened: string[] = []
  t.mock.method(childProcess, 'execFile', (_command: string, args: string[], _opts: unknown, done: () => void) => {
    opened.push(args.at(-1)!)
    done()
  })
  const path = '/api/apps/jira/token-help'
  assert.equal((await h.url(path, { method: 'POST' })).status, 403)
  assert.ok((await h.url(path, { ...post, body: { url: 'https://untrusted.invalid' } })).ok)
  assert.deepEqual(opened, ['https://id.atlassian.com/manage-profile/security/api-tokens'])
})

test('Browser authorization reports only the matching outcome after a verified callback', async t => {
  credentials(t)
  const h = await hostFor(t, local)
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return network(url, init)
    assert.equal(url, 'https://api.tapd.cn/tokens/request_token')
    return Response.json({ status: 1, data: {
      access_token: 'popup-grant', expires_in: 7200, resource: { workspace_id: 101 },
    } })
  })
  const path = '/api/apps/tapd/authorization'
  const check = async (ticket: string, cancel = false) =>
    (await h.url(path, { ...post, body: { ticket, cancel } })).json()
  const a = await begin(h, 'tapd')
  assert.ok(a.ticket && !a.url.href.includes(a.ticket))
  assert.equal((await h.url(path, { method: 'POST', body: { ticket: a.ticket } })).status, 403)
  assert.deepEqual(await check(a.state, true), { status: 'invalid' })
  assert.match(await a.callback('code=sample', ''), /授权请求已失效/)
  assert.deepEqual(await check(a.ticket), { status: 'pending' })
  const html = await a.callback()
  assert.match(html, /window.close\(\)/)
  assert.doesNotMatch(html, /popup-grant|sample|http-equiv="refresh"/)
  assert.deepEqual(await check(a.ticket), { status: 'connected' })
  const b = await begin(h, 'tapd')
  assert.deepEqual(await check(a.ticket, true), { status: 'invalid' })
  assert.match(await b.callback('error=access_denied'), /window.close/)
  assert.deepEqual(await check(b.ticket), { status: 'cancelled' })
  const c = await begin(h, 'tapd')
  assert.deepEqual(await check(c.ticket, true), { status: 'cancelled' })
  await assert.rejects(c.callback(), /fetch failed/)
  assert.equal((await h.host.ctx.apps.connection('tapd'))?.accessToken, 'popup-grant')
})

test('TAPD binds once per browser attempt, persists encrypted, and disconnects across restarts', async t => {
  credentials(t)
  let h = await startExampleHost(local)
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  let exchanges = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return network(url, init)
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
  assert.match(await attempt.callback('code=sample', ''), /授权请求已失效/)
  assert.equal(exchanges, 0)
  const wrongPort = await h.url(attempt.redirect.pathname + '?state=' + attempt.state + '&code=sample', {
    headers: { cookie: attempt.cookie },
  })
  assert.match(await wrongPort.text(), /授权请求已失效/)
  const success = await attempt.callback()
  assert.match(success, /授权成功/)
  assert.doesNotMatch(success, /sample|private-grant/)
  await assert.rejects(attempt.callback(), /fetch failed/)
  assert.equal(exchanges, 1)
  const db = openFlowxDatabase(h.dataDir)
  const payload = db.prepare('SELECT payload FROM app_connections').get()!.payload as Uint8Array
  assert.equal(Buffer.from(payload).includes('private-grant'), false)
  assert.equal(statSync(join(h.dataDir, 'apps.key')).mode & 0o777, 0o600)
  await h.host.stop()
  h = await startExampleHost({ ...local, dataDir: h.dataDir })
  const body = await (await h.url('/api/apps')).text()
  assert.doesNotMatch(body, /private-grant|test-SECRET/)
  assert.match(body, /项目 100/)
  assert.deepEqual(await h.host.ctx.get<ProjectService>('projects:tapd')!.projects(), [{ site: '', key: '100', name: '项目 100' }])
  assert.equal((await h.host.ctx.apps.connection('tapd'))?.method, 'oauth')
  assert.match(await (await begin(h, 'tapd')).callback('error=access_denied'), /已取消授权/)
  const failure = await (await begin(h, 'tapd')).callback()
  assert.match(failure, /授权失败/)
  assert.doesNotMatch(failure, /private/)
  assert.equal((await h.host.ctx.apps.connection('tapd'))?.accessToken, 'private-grant')
  const stale = await begin(h, 'tapd')
  const future = Date.now() + 7201_000
  const clock = t.mock.method(Date, 'now', () => future)
  assert.match(await stale.callback(), /授权请求已失效/)
  assert.equal(await h.host.ctx.apps.connection('tapd'), undefined)
  const expired = await (await h.url('/api/apps')).json()
  assert.equal(expired.find((app: { id: string }) => app.id === 'tapd').status, 'expired')
  clock.mock.restore()
  const pending = await begin(h, 'tapd')
  assert.ok((await h.url('/api/apps/tapd/disconnect', post)).ok)
  await assert.rejects(pending.callback(), /fetch failed/)
  await h.host.stop()
  h = await startExampleHost({ ...local, dataDir: h.dataDir })
  assert.equal(await h.host.ctx.apps.connection('tapd'), undefined)
})

test('Jira Cloud verifies sites, serializes rotating refreshes and rejects stale writes', async t => {
  credentials(t)
  const h = await hostFor(t, local)
  const network = globalThis.fetch
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  let count = 0
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return network(url, init)
    if (url === 'https://api.atlassian.com/ex/jira/site1/rest/api/2/myself') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer access-1')
      return Response.json({ displayName: 'Alex', accountId: 'private-user-id' })
    }
    if (url === 'https://api.atlassian.com/oauth/token/accessible-resources') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer access-1')
      return Response.json([{ id: 'site1', name: 'Team', scopes: ['read:jira-work', 'read:jira-user', 'write:jira-work'] }])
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
  assert.equal(attempt.url.searchParams.get('scope'), 'read:jira-work read:jira-user write:jira-work offline_access')
  assert.match(await attempt.callback(), /授权成功/)
  clock.mock.mockImplementation(() => now + 61000)
  const service = h.host.ctx.apps
  const preview = await (await h.url('/api/apps?local=1')).text()
  assert.equal(count, 1)
  assert.match(preview, /Team/)
  assert.doesNotMatch(preview, /access-1|rotation-1|test-SECRET|private-user-id/)
  const values = await Promise.all([service.connection('jira'), service.connection('jira')])
  assert.equal(count, 2)
  assert.equal(values[0]?.accessToken, 'access-2')
  assert.equal(values[1]?.label, 'Team')
  const list = await (await h.url('/api/apps')).text()
  assert.doesNotMatch(list, /access-2|rotation-2|test-SECRET|private-user-id/)
  assert.deepEqual(JSON.parse(list).find((a: { id: string }) => a.id === 'jira').workspaces,
    [{ site: 'site1', name: 'Team', account: 'Alex', reauthorize: false }])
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
  assert.equal(requests.length, 0)
  assert.ok((await bind({ token: ' private-token ' })).ok)
  assert.deepEqual(requests[0], ['https://api.tapd.cn/users/info', 'Bearer private-token'])
  assert.ok((await h.url('/api/apps/tapd/probe', post)).ok)
  assert.deepEqual(requests[1], requests[0])
  const payload = openFlowxDatabase(h.dataDir).prepare('SELECT payload FROM app_connections').get()!.payload as Uint8Array
  assert.equal(Buffer.from(payload).includes('private-token'), false)
  await h.host.stop()
  h = await startExampleHost({ ...tokenOptions, dataDir: h.dataDir })
  const failed = await bind({ token: 'invalid-token' })
  assert.equal(failed.status, 400)
  assert.doesNotMatch(await failed.text(), /invalid-token/)
  const list = await (await h.url('/api/apps')).text()
  assert.match(list, /Dev/)
  assert.doesNotMatch(list, /private-token|invalid-token/)
  assert.equal((await h.host.ctx.apps.connection('tapd'))?.accessToken, 'private-token')
  assert.ok((await bind({ account: 'api-user', token: 'other-token' })).ok)
  assert.deepEqual(requests.at(-1), ['https://api.tapd.cn/users/info',
    'Basic ' + Buffer.from('api-user:other-token').toString('base64')])
  assert.doesNotMatch(await (await h.url('/api/apps')).text(), /api-user|other-token/)
})

for (const { oauth, allowToken, token } of [
  { oauth: false, allowToken: false, token: false },
  { oauth: true, allowToken: undefined, token: false },
  { oauth: true, allowToken: true, token: true },
]) {
  test(`Jira token binding with OAuth=${oauth} and allowToken=${allowToken}`, async t => {
    credentials(t, oauth)
    const h = await hostFor(t, {
      enabledPlugins: ['flowx-server', 'flowx-apps', 'flowx-app-jira'],
      plugins: { 'flowx-app-jira': { allowToken } },
    })
    const [jira] = await (await h.url('/api/apps')).json()
    assert.equal(jira.oauth, oauth)
    assert.equal(!!jira.token, token)
    const response = await h.url('/api/apps/jira/bind', post)
    assert.equal((await response.json()).error.code, token ? 'INVALID_BINDING' : 'NO_TOKEN_METHOD')
  })
}

test('Jira without OAuth accepts tokens by default, pins HTTPS probes and discards a late bind on disconnect', async t => {
  credentials(t, false)
  const h = await hostFor(t, { enabledPlugins })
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
  const { fingerprint } = await (await h.url('/api/apps/jira/disconnect-preview', post)).json()
  assert.ok((await bind('https://jira.org/team/')).ok)
  const stale = await h.url('/api/apps/jira/disconnect', { ...post, body: { confirmation: fingerprint } })
  assert.equal(stale.status, 409)
  assert.equal((await h.host.ctx.apps.connection('jira'))?.accessToken, 'personal-token')
  assert.deepEqual(requests.at(-1), ['https://jira.org/team/rest/api/2/myself', 'Bearer personal-token'])
  const pending = bind(site, 'replacement')
  await verifying
  assert.ok((await h.url('/api/apps/jira/disconnect', post)).ok)
  release()
  assert.equal((await pending).status, 409)
  assert.equal(await h.host.ctx.apps.connection('jira'), undefined)
  assert.equal((await h.url('/api/apps/jira/probe', post)).status, 409)
})

test('OAuth callback port conflicts are explicit, retries replace attempts and teardown releases the listener', async t => {
  credentials(t)
  const occupied = createServer()
  await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', resolve))
  t.after(() => { occupied.close() })
  const address = occupied.address()
  assert.ok(address && typeof address === 'object')
  const h = await hostFor(t, { enabledPlugins, plugins: { 'flowx-app-jira': { callbackPort: address.port } } })
  const unavailable = await h.url('/api/apps/jira/connect', post)
  assert.equal(unavailable.status, 409)
  assert.equal((await unavailable.json()).error.code, 'CALLBACK_UNAVAILABLE')
  await new Promise<void>(resolve => occupied.close(() => resolve()))
  const first = await begin(h, 'jira')
  assert.equal(first.redirect.port, String(address.port))
  const second = await begin(h, 'jira')
  assert.notEqual(second.state, first.state)
  assert.match(await first.callback(), /授权请求已失效/)
  assert.equal((await fetch(second.redirect.origin + '/api/apps')).status, 404)
  assert.match(await second.callback('error=access_denied'), /已取消授权/)
  await assert.rejects(second.callback(), /fetch failed/)
  const last = await begin(h, 'jira')
  await h.host.stop()
  await assert.rejects(last.callback(), /fetch failed/)
})

test('Self-hosted HTTPS origin uses the existing host callback and does not publish OAuth secrets', async t => {
  credentials(t)
  const publicOrigin = 'https://flows.example.org'
  const h = await hostFor(t, { enabledPlugins, plugins: { 'flowx-apps': { publicOrigin } } })
  const list = await (await h.url('/api/apps')).text()
  assert.doesNotMatch(list, /test-SECRET|test-ID/)
  assert.equal((await h.url('/api/apps/jira/connect', { ...post, body: { openBrowser: true } })).status, 403)
  const response = await h.url('/api/apps/jira/connect', {
    ...post, headers: { ...post.headers, origin: publicOrigin },
  })
  const authorize = new URL((await response.json()).url)
  const path = '/api/apps/jira/callback'
  assert.equal(authorize.searchParams.get('redirect_uri'), publicOrigin + path)
  const cookie = response.headers.get('set-cookie')!
  assert.match(cookie, /; Secure/)
  const callback = await h.url(path + '?error=access_denied&state=' + authorize.searchParams.get('state'), {
    headers: { cookie: cookie.split(';')[0] },
  })
  assert.match(await callback.text(), /已取消授权/)
})

test('Jira Data Center keeps authorization, refresh and project requests on the configured instance', async t => {
  credentials(t)
  const site = 'https://issues.example.org/jira'
  let h = await startExampleHost({
    enabledPlugins, plugins: { 'flowx-app-jira': { callbackPort: 0, baseUrl: site + '/' } },
  })
  t.after(() => h.host.stop())
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  const attempt = await begin(h, 'jira')
  assert.equal(attempt.url.origin + attempt.url.pathname, site + '/rest/oauth2/latest/authorize')
  assert.equal(attempt.url.searchParams.get('scope'), 'WRITE')
  const network = globalThis.fetch
  const destinations: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return network(url, init)
    destinations.push(url)
    if (url === site + '/rest/oauth2/latest/token') {
      const body = init.body as URLSearchParams
      assert.equal(body.get('redirect_uri'), attempt.redirect.href)
      assert.equal(body.get('client_secret'), 'test-SECRET')
      const refresh = body.get('grant_type') === 'refresh_token'
      if (refresh) assert.equal(body.get('refresh_token'), 'dc-refresh')
      else assert.equal(body.get('code'), 'sample')
      return Response.json({ access_token: refresh ? 'renewed' : 'initial', refresh_token: 'dc-refresh', expires_in: 60 })
    }
    if (url === site + '/rest/api/2/myself') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer initial')
      return Response.json({ displayName: 'Example' })
    }
    assert.equal(url, site + '/rest/api/2/project/DEMO')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer renewed')
    return Response.json({ key: 'DEMO', name: 'Project' })
  })
  assert.match(await attempt.callback(), /授权成功/)
  clock.mock.mockImplementation(() => now + 61000)
  assert.deepEqual(await h.host.ctx.get<ProjectService>('projects:jira')!.project('', 'DEMO'), { site, key: 'DEMO', name: 'Project' })
  await h.host.stop()
  h = await startExampleHost({ ...local, dataDir: h.dataDir })
  clock.mock.mockImplementation(() => now + 122000)
  assert.equal(await h.host.ctx.apps.connection('jira'), undefined)
  assert.equal(destinations.length, 4)
})

test('OAuth callback listener is removed when the authorization window expires', async t => {
  credentials(t)
  const h = await hostFor(t, local)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const attempt = await begin(h, 'tapd')
  t.mock.timers.tick(600000)
  t.mock.timers.reset()
  await assert.rejects(attempt.callback(), /fetch failed/)
})
