import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import type { NetworkInterfaceInfo } from 'node:os'
import test, { type TestContext } from 'node:test'
import { pluginStorage } from '../packages/host/src/storage.ts'
import { createKernel } from '../packages/kernel/src/index.ts'
import { apply, openSse } from '../packages/server/src/index.ts'
import { apply as deviceLink } from '../packages/device-link/src/index.ts'
import { apply as discovery } from '../packages/discovery/src/index.ts'
import { LanAccess } from '../packages/device-link/src/lan.ts'
import type { CloudflareTunnel } from '../packages/cloudflare-tunnel/src/index.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { codexOptions } from './agent-helpers.ts'
import { makeTempDir, waitFor } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

const path = '/api/device-link'
const headers = { 'x-flowx-desktop': 'fixture', 'content-type': 'application/json' }
const loopback = { address: '127.0.0.1', prefix: 8 }

async function start(t: TestContext, managed = true, directory = makeTempDir()) {
  const kernel = createKernel(ctx => pluginStorage(ctx, directory))
  const ctx = kernel.rootContext
  const stop = async () => { await kernel.shutdown(); closeFlowxDatabase(directory) }
  t.after(stop)
  ctx.plugin({ name: 'server', apply }, { port: 0 })
  ctx.plugin({ name: 'device-link', apply: deviceLink, inject: ['server'] }, { key: managed ? 'fixture' : undefined })
  ctx.plugin({ apply(ctx) {
    ctx.server.route('GET', '/', req => ({ host: req.headers.host, authorization: req.headers.authorization, cookie: req.headers.cookie }))
    ctx.server.route('POST', '/write', () => ({ ok: true }))
    ctx.server.route('GET', '/public', () => ({ ok: true }), { public: true })
    ctx.server.route('GET', '/stream', req => { openSse(req) })
  } })
  const { url } = await ctx.server.ready
  const set = (enabled: unknown, mode = 'lan') => fetch(url + path, { method: 'PUT', headers, body: JSON.stringify({ mode, enabled }) })
  return { ctx, url, set, stop }
}

test('desktop LAN candidates exclude loopback, VPNs, public, link-local and unusable IPv4 networks', () => {
  const ip = (address: string, prefix = 24, internal = false): NetworkInterfaceInfo => ({
    family: 'IPv4', address, cidr: address + '/' + prefix, netmask: '255.255.255.0', mac: '', internal,
  })
  const excluded = {
    lo0: [ip('127.0.0.1')], utun4: [ip('10.0.0.2')], bridge0: [ip('192.168.64.1')],
    en0: [ip('192.168.1.1', 24, true), ip('169.254.0.1'), ip('172.32.0.1'), ip('10.1.1.1', 32)],
  }
  assert.equal(LanAccess.network(excluded), undefined)
  for (const address of ['10.0.0.2', '172.31.1.2', '192.168.1.2']) {
    assert.deepEqual(LanAccess.network({ ...excluded, en1: [ip(address)] }), { address, prefix: 24 })
  }
})

test('only the managed desktop can read or change LAN access, and failures keep the local host available', async t => {
  const cli = await start(t, false)
  assert.equal((await fetch(cli.url + path, { headers })).status, 404)
  const { url, set } = await start(t)
  const read = () => fetch(url + path, { headers }).then(response => response.json())
  assert.deepEqual(await read(), { lan: null, remote: { state: 'unavailable' }, devices: [], durationHours: 720 })
  assert.equal((await fetch(url + path)).status, 403)
  assert.equal((await fetch(url + path, { method: 'PUT', headers: { ...headers, 'x-flowx-desktop': 'wrong' },
    body: '{"enabled":true}' })).status, 403)
  assert.equal((await fetch(url + path, { method: 'PUT', headers: { ...headers, origin: 'https://other.invalid' },
    body: '{"enabled":true}' })).status, 403)
  assert.equal((await set('yes')).status, 400)
  t.mock.method(LanAccess, 'network', () => undefined)
  const unavailable = await set(true)
  assert.equal(unavailable.status, 503)
  assert.equal((await unavailable.json()).error.code, 'LAN_UNAVAILABLE')
  assert.deepEqual(await read(), { lan: null, remote: { state: 'unavailable' }, devices: [], durationHours: 720 })
  assert.equal((await fetch(url)).status, 200)
})

test('a subnet change closes LAN access and does not silently re-open the listener', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let network = loopback
  t.mock.method(LanAccess, 'network', () => network)
  const { url, set } = await start(t)
  const { lan } = await (await set(true)).json()
  assert.ok(lan.url)
  network = { ...loopback, prefix: 24 }
  t.mock.timers.tick(3000)
  network = loopback
  t.mock.timers.tick(3000)
  assert.deepEqual(await (await fetch(url + path, { headers })).json(), { lan: null, remote: { state: 'unavailable' }, devices: [], durationHours: 720 })
  await assert.rejects(fetch(lan.url))
})

test('a separate authenticated listener serves the workbench and can pause and resume without interrupting loopback', async t => {
  // Exercise real sockets on ephemeral ports without publishing a test host on the network.
  t.mock.method(LanAccess, 'network', () => loopback)
  const { ctx, url, set } = await start(t)
  const enable = async () => {
    const response = await set(true)
    assert.equal(response.status, 200)
    return (await response.json()).lan
  }
  const [lan, again] = await Promise.all([enable(), enable()])
  assert.deepEqual(again, lan)
  assert.notEqual(lan.url, url)
  assert.equal(ctx.server.url(), url)
  assert.deepEqual(await (await fetch(url + path, { headers })).json(), { lan, remote: { state: 'unavailable' }, devices: [], durationHours: 720 })
  const origin = new URL(lan.url).origin
  assert.match(lan.image, /^data:image\/gif;base64,/)
  const events: string[] = []
  ctx.on('flowx/client-invalidate', key => events.push(key))
  const pair = (link: string, from = origin) => fetch(link, {
    method: 'POST', headers: { origin: from, 'x-flowx-pair': new URL(link).hash.slice(1) },
  })
  const preview = await fetch(lan.url)
  assert.equal(preview.status, 200)
  assert.equal((await preview.text()).includes(new URL(lan.url).hash.slice(1)), false)
  assert.equal((await pair(lan.url, url)).status, 403)
  assert.deepEqual(events, [])
  const attempts = await Promise.all([pair(lan.url), pair(lan.url)])
  assert.deepEqual(attempts.map(it => it.status).sort(), [204, 410])
  const grant = attempts.find(it => it.ok)!
  assert.equal(grant.headers.get('cache-control'), 'no-store')
  assert.match(grant.headers.get('set-cookie')!, /^flowx-lan-device=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/)
  const auth = { cookie: grant.headers.get('set-cookie')!.split(';')[0] }
  const { lan: rotated } = await (await fetch(url + path, { headers })).json()
  assert.notEqual(rotated.url, lan.url)
  assert.notEqual(rotated.image, lan.image)
  assert.deepEqual(events, ['device-link'])
  assert.equal((await pair(lan.url)).status, 410)
  assert.equal((await pair(rotated.url)).status, 204)
  assert.equal((await fetch(origin + '/session')).headers.get('www-authenticate'), null)
  assert.equal((await fetch(origin + '/session', { headers: auth })).status, 204)
  for (const endpoint of ['/', '/healthz', '/public', '/stream']) {
    assert.equal((await fetch(origin + endpoint)).status, 401)
  }
  assert.equal((await fetch(origin, { headers: { authorization: 'Basic invalid' } })).status, 401)
  const home = await fetch(origin, { headers: auth })
  assert.deepEqual(await home.json(), { host: new URL(origin).host })
  assert.match(home.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
  assert.equal((await fetch(origin + path, { headers: { ...headers, ...auth } })).status, 403)
  const spoof = await new Promise<number | undefined>((resolve, reject) => {
    request(origin, { headers: { ...auth, host: new URL(url).host } }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject).end()
  })
  assert.equal(spoof, 403)
  const write = (from: string) => fetch(origin + '/write', { method: 'POST', headers: { ...auth, origin: from } })
  assert.equal((await fetch(origin + '/write', { method: 'POST', headers: auth })).status, 403)
  assert.equal((await write(url)).status, 403)
  assert.equal((await write(origin)).status, 200)
  const stream = await fetch(origin + '/stream', { headers: auth, signal: AbortSignal.timeout(5000) })
  const reader = stream.body!.getReader()
  assert.equal((await reader.read()).done, false)
  const offline = await (await set(false)).json()
  assert.equal(offline.lan, null)
  assert.deepEqual(offline.devices.map((device: { online: boolean }) => device.online), [false, false])
  await assert.rejects(reader.read(), /terminated|closed|socket/)
  await assert.rejects(fetch(origin, { headers: auth }))
  assert.equal((await fetch(url)).status, 200)

  const next = await enable()
  assert.notEqual(new URL(next.url).hash, new URL(lan.url).hash)
  assert.equal(new URL(next.url).origin, origin)
  assert.equal((await fetch(origin, { headers: auth })).status, 200)
  await ctx.server.close()
  await assert.rejects(fetch(next.url))
})

test('a revoked device cannot start queued writes after an asynchronous access check', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { ctx, url, set } = await start(t)
  const { lan } = await (await set(true)).json()
  const link = new URL(lan.url)
  const grant = await fetch(link, {
    method: 'POST', headers: { origin: link.origin, 'x-flowx-pair': link.hash.slice(1) },
  })
  const cookie = grant.headers.get('set-cookie')!.split(';')[0]
  const { devices } = await (await fetch(url + path, { headers })).json()
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let calls = 0
  ctx.plugin({ apply(ctx) {
    ctx.server.addAccessCheck(async req => {
      if (req.pathname === '/deferred') {
        entered.resolve()
        await resume.promise
      }
      return true
    })
    ctx.server.route('POST', '/deferred', () => { calls++ })
  } })
  const write = assert.rejects(fetch(link.origin + '/deferred', {
    method: 'POST', headers: { origin: link.origin, cookie },
  }))
  await entered.promise
  const removed = await fetch(url + path, { method: 'DELETE', headers, body: JSON.stringify({ id: devices[0].id }) })
  assert.equal(removed.status, 200)
  await write
  resume.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 0)
})

test('a wall-clock jump past expiry blocks deferred writes and closes streams before the timer fires', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { ctx, url, set } = await start(t)
  const link = new URL((await (await set(true)).json()).lan.url)
  const pair = await fetch(link, {
    method: 'POST', headers: { origin: link.origin, 'x-flowx-pair': link.hash.slice(1) },
  })
  const auth = { cookie: pair.headers.get('set-cookie')!.split(';')[0], origin: link.origin }
  const [device] = await (await fetch(url + path + '/devices', { headers })).json()
  const stream = await fetch(link.origin + '/stream', { headers: auth, signal: AbortSignal.timeout(5000) })
  const reader = stream.body!.getReader()
  assert.equal((await reader.read()).done, false)
  let calls = 0
  ctx.plugin({ apply(ctx) {
    ctx.server.addAccessCheck(async req => {
      // Model a Mac waking after the deadline, without advancing monotonic timers.
      if (req.pathname === '/deferred') t.mock.timers.enable({ apis: ['Date'], now: device.expiresAt })
      return true
    })
    ctx.server.route('POST', '/deferred', () => { calls++ })
  } })
  const write = await fetch(link.origin + '/deferred', { method: 'POST', headers: auth })
  assert.equal(calls, 0)
  assert.equal(write.status, 401)
  assert.equal(write.headers.get('x-flowx-pair'), 'required')
  // An expired browser cookie is omitted even from the next heartbeat.
  const beat = await fetch(link.origin + path + '/heartbeat', { method: 'POST', headers: { origin: link.origin } })
  assert.equal(beat.status, 401)
  await assert.rejects(reader.read(), /terminated|closed|socket/)
  assert.deepEqual(await (await fetch(url + path + '/devices', { headers })).json(), [])
})

test('aborted LAN changes cannot open a listener or close an existing one', async t => {
  const { ctx, set } = await start(t)
  const device = ctx.deviceLink!
  const opening = new AbortController()
  const network = t.mock.method(LanAccess, 'network', () => {
    // Abort while start() is binding, after leaving the serial queue.
    queueMicrotask(() => opening.abort())
    return loopback
  })
  await assert.rejects(device.set('lan', true, opening.signal), { name: 'AbortError' })
  assert.equal(device.status().lan, false)
  network.mock.mockImplementation(() => loopback)
  const { lan } = await (await set(true)).json()
  const closing = new AbortController()
  const pending = device.set('lan', false, closing.signal)
  closing.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal((await fetch(lan.url)).status, 200)
})

test('cancelling at tunnel readiness releases only an unclaimed remote listener', async t => {
  const { ctx, set } = await start(t)
  const attempts: Array<(origin: string) => void> = []
  let stops = 0
  ctx.provide<CloudflareTunnel>('cloudflareTunnel', {
    installed: () => true,
    start(_, ready) { attempts.push(ready); return () => { stops++ } },
  })
  const device = ctx.deviceLink!
  const origin = 'https://mock.trycloudflare.com'
  for (const shared of [false, true]) {
    const cancel = new AbortController()
    const pending = device.set('remote', true, cancel.signal)
    const other = shared && device.set('remote', true, new AbortController().signal)
    const ready = await waitFor(() => attempts[Number(shared)])
    ready(origin)
    cancel.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    if (other) assert.equal(new URL((await other)!).origin, origin)
    assert.equal(device.status().remote, shared ? 'running' : 'stopped')
    assert.equal(stops, 1)
  }
  await set(false, 'remote')
  await set(true, 'remote')
  const ready = await waitFor(() => attempts[2])
  const cancel = new AbortController()
  const pending = device.set('remote', true, cancel.signal)
  ready(origin)
  cancel.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(device.status().remote, 'running')
  assert.equal(stops, 2)
})

test('discovery controls only managed pairing, waits for readiness and keeps links out of desktop cards and tool output', async t => {
  const { ctx, url, set } = await start(t)
  ctx.plugin({ name: 'discovery', apply: discovery })
  const cards: unknown[] = []
  const attempts: Array<(origin: string) => void> = []
  let stopped = 0
  const session = ctx.discovery!.session({ scope: 'manage', signal: new AbortController().signal,
    approval: 'full-access', present: card => cards.push(card), async approve() { assert.fail() } })
  const id = 'action:deviceLink.set'
  const args = { mode: 'remote', enabled: true }
  const enable = (signal?: AbortSignal) => session.tools[2].execute({ id, args }, signal)
  const query = () => session.tools[1].execute({ id: 'capability:deviceLink' })
  const lookup = await session.tools[0].execute({ kind: 'skill', query: '互联协议' })
  assert.match(lookup.text, /skill:device-link/)
  const guide = await session.tools[1].execute({ id: 'skill:device-link' })
  assert.match(guide.text, /openTunnel/)
  assert.match(guide.text, /Debug information/)
  assert.match((await query()).text, /skill:device-link/)
  assert.match((await enable()).text, /Cloudflare Tunnel/)
  ctx.provide<CloudflareTunnel>('cloudflareTunnel', {
    installed: () => true,
    start(_, ready) { attempts.push(ready); return () => { stopped++ } },
  })
  for (const scope of ['manage', 'read'] as const) {
    const deny = ctx.discovery!.session({ scope, approval: 'provider', signal: session.signal, approve: async () => false })
    assert.equal((await deny.tools[2].execute({ id, args })).success, false)
  }
  assert.equal((await session.tools[2].execute({ id, args: { ...args, port: 1000 } })).success, false)
  assert.equal((await session.tools[2].execute({ id, args: { ...args, channel: 'weixin' } })).success, false)
  assert.equal(ctx.deviceLink!.status().remote, 'stopped')
  const cancel = new AbortController()
  const aborted = enable(cancel.signal)
  await waitFor(() => attempts[0])
  cancel.abort()
  assert.equal((await aborted).success, false)
  assert.equal(stopped, 1)
  assert.equal(ctx.deviceLink!.status().remote, 'stopped')
  await set(true, 'remote')
  const started = await waitFor(() => attempts[1])
  const request = enable()
  assert.match((await query()).text, /starting/)
  assert.equal(cards.length, 0)
  started('https://mock.trycloudflare.com')
  const result = await request
  assert.equal(result.success, true, result.text)
  assert.match((await query()).text, /running/)
  const state = await (await fetch(url + path, { headers })).json()
  assert.match(state.remote.link.url, /pair#/)
  assert.deepEqual(cards, [{ kind: 'deviceLink', id: 'remote', title: '远程访问配对链接', data: { mode: 'remote' } }])
  assert.doesNotMatch(JSON.stringify([result, cards, await query()]), /trycloudflare|pair#|image\/gif|fixture/)
  assert.equal((await enable()).success, true)
  assert.equal(attempts.length, 2)
  assert.equal((await session.tools[2].execute({ id, args: { ...args, enabled: false } })).success, true)
  assert.equal(ctx.deviceLink!.status().remote, 'stopped')
  assert.equal(stopped, 2)
  const cli = await start(t, false)
  cli.ctx.plugin({ name: 'discovery', apply: discovery })
  const standalone = cli.ctx.discovery!.session({ scope: 'manage', signal: session.signal, approve: async () => true })
  assert.equal((await standalone.tools[1].execute({ id })).success, false)
})

function tunnelClient(port: number, host: string) {
  return (endpoint: string, fields: Record<string, string> = {}, method = 'GET') =>
    new Promise<{ status: number; body: string; setCookie?: string }>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: endpoint, method, headers: { host, ...fields } }, res => {
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode!, body, setCookie: res.headers['set-cookie']?.[0] }))
      }).on('error', reject).end()
    })
}

test('paired devices can read subscription usage only from their own origin, without gaining Apps management', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const config = codexOptions()
  config.enabledPlugins.push('flowx-apps', 'flowx-device-link')
  const h = await hostFor(t, { ...config, desktopKey: 'fixture' })
  const apps = { 'x-flowx-apps': '1' }
  assert.ok((await h.url('/api/apps/codex/connect', { method: 'POST', headers: apps })).ok)
  const ctx = h.host.ctx
  const link = ctx.deviceLink!
  const host = 'usage.example.test'
  const origin = 'https://' + host
  const endpoint = link.openTunnel(ctx, origin)
  const server = createServer(endpoint.handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const visit = tunnelClient(address.port, host)
  const quotas = '/api/apps/quotas'
  assert.equal((await visit(quotas, { ...apps, origin }, 'POST')).status, 401)
  const grant = await visit('/pair', { origin, 'x-flowx-pair': new URL(endpoint.link.url).hash.slice(1) }, 'POST')
  assert.equal(grant.status, 204)
  const cookie = grant.setCookie!.split(';')[0]!
  const paired = { ...apps, cookie, origin }
  const summary = await visit(quotas, paired, 'POST')
  assert.equal(summary.status, 200)
  assert.equal(JSON.parse(summary.body)[0].quota.windows[0].used, 12)
  assert.doesNotMatch(summary.body, /private|exclude-me|email/)
  assert.equal((await visit('/api/apps/codex/details', paired, 'POST')).status, 200)
  assert.equal((await visit(quotas, { ...apps, cookie }, 'POST')).status, 403)
  assert.equal((await visit(quotas, { cookie, origin }, 'POST')).status, 403)
  assert.equal((await visit(quotas, { ...paired, origin: h.base }, 'POST')).status, 403)
  assert.equal((await visit('/api/apps/codex/disconnect', paired, 'POST')).status, 403)
  assert.equal((await h.url(quotas, { method: 'POST', headers: { ...apps, origin } })).status, 403)

  const lan = new URL((await link.set('lan', true, new AbortController().signal))!)
  const local = await fetch(lan, { method: 'POST', headers: { origin: lan.origin, 'x-flowx-pair': lan.hash.slice(1) } })
  const headers = { ...apps, origin: lan.origin, cookie: local.headers.get('set-cookie')!.split(';')[0]! }
  const read = await fetch(lan.origin + quotas, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'codex', wait: false }) })
  assert.equal(read.status, 200)
  assert.deepEqual(await read.json(), JSON.parse(summary.body))
})

test('remote pairing is confined to the dedicated tunnel port and its own grants and event subscriptions', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { ctx, url, set } = await start(t)
  let stopped = 0
  const attempts: Array<{ port: number; ready: (origin: string) => void; fail: (message: string) => void }> = []
  ctx.provide<CloudflareTunnel>('cloudflareTunnel', {
    installed: () => true,
    start(port, ready, fail) {
      attempts.push({ port, ready, fail })
      return () => { stopped++ }
    },
  })
  const status = () => fetch(url + path, { headers }).then(res => res.json())
  assert.equal((await set(true, 'other')).status, 400)
  assert.equal((await fetch(url + path, { method: 'PUT', headers,
    body: JSON.stringify({ enabled: true, mode: 'remote', port: ctx.server.address()!.port }) })).status, 400)
  const { lan } = await (await set(true)).json()
  assert.equal((await status()).remote.state, 'stopped')
  assert.equal((await (await set(true, 'remote')).json()).remote.state, 'starting')
  const first = await waitFor(() => attempts[0])
  assert.notEqual(first.port, ctx.server.address()!.port)
  await set(false, 'remote')
  const host = 'mock-link.trycloudflare.com'
  const origin = 'https://' + host
  first.ready(origin)
  assert.equal((await status()).remote.state, 'stopped')
  await set(true, 'remote')
  const current = await waitFor(() => attempts[1])
  current.ready(origin)
  first.fail('stale error')
  const { remote } = await status()
  assert.equal(remote.state, 'running')
  assert.equal(new URL(remote.link.url).origin, origin)
  const visit = tunnelClient(current.port, host)
  const pair = (link: string) => visit('/pair', { origin, 'x-flowx-pair': new URL(link).hash.slice(1) }, 'POST')
  assert.equal((await visit('/', { host: new URL(url).host })).status, 403)
  assert.equal((await visit('/public')).status, 401)
  assert.equal((await pair(lan.url)).status, 410)
  const grant = await pair(remote.link.url)
  assert.equal(grant.status, 204)
  assert.equal(grant.body, '')
  assert.match(grant.setCookie!, /^__Host-flowx-device=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/)
  assert.equal((await pair(remote.link.url)).status, 410)
  const next = await status()
  assert.deepEqual(next.lan, lan)
  assert.notEqual(remote.link.image, next.remote.link.image)
  const auth = { cookie: grant.setCookie!.split(';')[0] }
  assert.equal((await visit('/session', auth)).status, 204)
  assert.equal((await visit('/session')).status, 401)
  assert.equal((await visit('/pair', { ...auth, origin: url }, 'POST')).status, 403)
  assert.equal((await visit('/pair', { ...auth, origin }, 'POST')).status, 204)
  for (const link of [remote.link, next.remote.link]) {
    const result = await visit('/pair', { ...auth, origin, 'x-flowx-pair': new URL(link.url).hash.slice(1) }, 'POST')
    assert.equal(result.status, 204)
    assert.equal(result.setCookie, undefined)
  }
  assert.deepEqual(await status(), next)
  assert.equal((await visit('/pair', { origin }, 'POST')).status, 401)
  assert.match((await visit('/', { accept: 'text/html' })).body, /正在连接工作台/)
  assert.equal((await visit('/', { cookie: auth.cookie + '; ' + auth.cookie })).status, 401)
  assert.deepEqual(JSON.parse((await visit('/', { cookie: 'other=kept; ' + auth.cookie })).body), { host, cookie: 'other=kept' })
  assert.equal((await fetch(new URL(lan.url).origin, { headers: auth })).status, 401)
  assert.deepEqual(JSON.parse((await visit('/', auth)).body), { host })
  assert.equal((await visit(path, { ...auth, ...headers })).status, 403)
  assert.equal((await visit('/write', auth, 'POST')).status, 403)
  assert.equal((await visit('/write', { ...auth, origin: url }, 'POST')).status, 403)
  assert.equal((await visit('/write', { ...auth, origin }, 'POST')).status, 200)
  assert.equal((await visit(path + '/heartbeat', { ...auth, origin: url }, 'POST')).status, 403)
  assert.equal((await visit(path + '/heartbeat', { ...auth, origin }, 'POST')).status, 204)
  assert.ok((await status()).devices[0].online)
  assert.equal((await visit(path + '/devices', { ...auth, ...headers })).status, 403)
  let send!: (name: string) => void
  let closed = false
  ctx.plugin({ apply(ctx) {
    ctx.server.route('GET', '/events', req => {
      const events = openSse(req)
      events.send('hello', {})
      send = name => events.send(name, 7)
      events.onClose(() => { closed = true })
    })
  } })
  const batch = JSON.parse((await visit('/events', auth)).body)
  assert.deepEqual(batch.events, [['hello', '{}']])
  send('refresh')
  const follow = { ...auth, 'x-flowx-events': batch.id }
  assert.equal((await visit('/other', follow)).status, 410)
  const another = await pair(next.remote.link.url)
  const cookie = another.setCookie!.split(';')[0]
  assert.equal((await visit('/events', { ...follow, cookie })).status, 410)
  assert.deepEqual(JSON.parse((await visit('/events', follow)).body).events, [['refresh', '7']])
  const devices = (await status()).devices
  assert.equal(devices[0].mode, 'remote')
  const removed = await (await fetch(url + path, {
    method: 'DELETE', headers, body: JSON.stringify({ id: devices[0].id }),
  })).json()
  assert.deepEqual(removed.devices, [devices[1]])
  assert.equal(closed, true)
  assert.equal((await visit('/events', follow)).status, 401)
  assert.equal((await visit(path + '/heartbeat', { ...auth, origin }, 'POST')).status, 401)
  assert.equal((await visit('/', auth)).status, 401)
  assert.equal((await visit('/', { cookie })).status, 200)
  assert.equal(removed.remote.state, 'running')
  assert.deepEqual(removed.lan, lan)
  closed = false
  await visit('/events', { cookie })
  current.fail('断开')
  assert.deepEqual((await status()).devices, [{ ...devices[1], online: false }])
  assert.equal(closed, true)
  assert.deepEqual((await status()).remote, { state: 'failed', error: '断开' })
  await assert.rejects(visit('/', auth))
  assert.equal((await fetch(lan.url)).status, 200)
  await set(true, 'remote')
  await waitFor(() => attempts[2])
  await ctx.server.close()
  assert.equal(stopped, 3)
})

test('deleting one LAN pairing revokes its streams and credentials without consuming the invite or affecting peers', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { url, set } = await start(t)
  const status = () => fetch(url + path, { headers }).then(res => res.json())
  await set(true)
  const pair = async (agent: string) => {
    const link = new URL((await status()).lan.url)
    const res = await fetch(link, {
      method: 'POST', headers: { origin: link.origin, 'x-flowx-pair': link.hash.slice(1), 'user-agent': agent },
    })
    return { cookie: res.headers.get('set-cookie')!.split(';')[0] }
  }
  const phone = await pair('Mozilla/5.0 (iPhone; CPU iPhone OS 18) Version/18.0 Mobile Safari/604.1')
  const laptop = await pair('Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537')
  const { devices, lan } = await status()
  const origin = new URL(lan.url).origin
  assert.equal(devices.length, 2)
  assert.deepEqual(Object.keys(devices[0]).sort(), ['expiresAt', 'id', 'lastSeenAt', 'mode', 'name', 'online', 'pairedAt'])
  assert.equal(devices[0].name, 'iPhone · Safari')
  assert.equal(devices[1].name, 'Mac · Chrome')
  assert.equal(devices[0].mode, 'lan')
  assert.ok(devices[0].pairedAt <= Date.now())
  assert.notEqual(devices[0].id, devices[1].id)
  const stream = await fetch(origin + '/stream', { headers: phone, signal: AbortSignal.timeout(5000) })
  const reader = stream.body!.getReader()
  assert.equal((await reader.read()).done, false)
  const revoke = { method: 'DELETE', headers, body: JSON.stringify({ id: devices[0].id }) }
  assert.equal((await fetch(origin + path, { ...revoke, headers: { ...headers, ...laptop } })).status, 403)
  assert.equal((await fetch(url + path, { ...revoke, headers: {} })).status, 403)
  assert.equal((await fetch(url + path, { ...revoke, body: '{}' })).status, 400)
  assert.equal((await fetch(origin, { headers: phone })).status, 200)
  const removed = await (await fetch(url + path, revoke)).json()
  assert.deepEqual(removed.devices, [devices[1]])
  assert.deepEqual(removed.lan, lan)
  await assert.rejects(reader.read(), /terminated|closed|socket/)
  assert.equal((await fetch(origin, { headers: phone })).status, 401)
  assert.equal((await fetch(origin + '/session', { headers: phone })).status, 401)
  assert.equal((await fetch(origin + '/healthz', { headers: phone })).headers.get('x-flowx-pair'), 'required')
  assert.equal((await fetch(origin, { headers: laptop })).status, 200)
  assert.deepEqual(await (await fetch(url + path, revoke)).json(), removed)
  const again = await pair('iPhone Safari')
  assert.equal((await fetch(origin, { headers: again })).status, 200)
  assert.equal((await fetch(origin, { headers: phone })).status, 401)
  assert.equal((await (await set(false)).json()).devices.length, 2)
})

test('presence is isolated per grant, expires at 60s and recovers only on an authenticated same-origin heartbeat', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { url, set } = await start(t)
  const startTime = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: startTime })
  const status = () => fetch(url + path, { headers }).then(res => res.json())
  const devices = () => fetch(url + path + '/devices', { headers }).then(res => res.json())
  const { lan } = await (await set(true)).json()
  const origin = new URL(lan.url).origin
  async function pair(link: string) {
    const res = await fetch(link, {
      method: 'POST', headers: { origin, 'x-flowx-pair': new URL(link).hash.slice(1) },
    })
    return res.headers.get('set-cookie')!.split(';')[0]
  }
  const first = await pair(lan.url)
  await pair((await status()).lan.url)
  const before = await status()
  assert.equal(before.devices[0].lastSeenAt, startTime)
  assert.equal(before.devices[0].online, true)
  assert.deepEqual(await devices(), before.devices)
  assert.equal((await fetch(url + path + '/devices')).status, 403)
  const beat = (token: string, from = origin) => fetch(origin + path + '/heartbeat', {
    method: 'POST', headers: { cookie: token, origin: from },
  })
  t.mock.timers.tick(59_999)
  assert.equal((await devices())[0].online, true)
  assert.equal((await beat(first, url)).status, 403)
  assert.equal((await beat('flowx-lan-device=invalid')).status, 401)
  assert.equal((await fetch(origin + '/healthz', { headers: { cookie: first } })).status, 200)
  t.mock.timers.tick(1)
  const expired = await devices()
  assert.equal(expired[0].online, false)
  assert.equal(expired[0].lastSeenAt, startTime)
  assert.equal((await beat(first)).status, 204)
  const current = await status()
  assert.deepEqual(current.devices[0], { ...before.devices[0], lastSeenAt: startTime + 60_000 })
  assert.deepEqual(current.devices[1], expired[1])
  assert.deepEqual(current.lan, before.lan)
  t.mock.timers.tick(20_000)
  assert.equal((await beat(first)).status, 204)
  t.mock.timers.tick(40_000)
  assert.equal((await devices())[0].online, true)
  t.mock.timers.tick(20_000)
  assert.equal((await devices())[0].online, false)
})

test('the configured lifetime is frozen at issue, survives a host restart, and can be revoked while offline', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const directory = makeTempDir()
  const first = await start(t, true, directory)
  const put = (body: object) => fetch(first.url + path, { method: 'PUT', headers, body: JSON.stringify(body) })
  for (const durationHours of [0, -1, 0.5, 123456, '24', false]) {
    assert.equal((await put({ durationHours })).status, 400)
  }
  assert.equal((await put({ durationHours: 24, enabled: true })).status, 400)
  const { lan } = await (await first.set(true)).json()
  const link = new URL(lan.url)
  const pair = (link: URL) => fetch(link, { method: 'POST', headers: {
    origin: link.origin, 'x-flowx-pair': link.hash.slice(1),
  } })
  const issued = await (await put({ durationHours: 1 })).json()
  assert.deepEqual(issued.lan, lan)
  const short = await pair(link)
  assert.match(short.headers.get('set-cookie')!, /Max-Age=3600$/)
  const auth = { cookie: short.headers.get('set-cookie')!.split(';')[0] }
  const updated = await (await put({ durationHours: 168 })).json()
  assert.equal(updated.devices[0].expiresAt - updated.devices[0].pairedAt, 3_600_000)
  const long = await pair(new URL(updated.lan.url))
  assert.match(long.headers.get('set-cookie')!, /Max-Age=604800$/)
  const grant = { cookie: long.headers.get('set-cookie')!.split(';')[0] }
  const records = () => openFlowxDatabase(directory).prepare("SELECT key,value FROM plugin_storage WHERE plugin='device-link' AND key LIKE 'device/%'").all()
  assert.equal(records().length, 2)
  for (const data of [auth.cookie.split('=')[1], grant.cookie.split('=')[1], link.hash.slice(1)]) {
    assert.equal(JSON.stringify(records()).includes(data), false)
  }
  await first.stop()
  const second = await start(t, true, directory)
  const status = () => fetch(second.url + path, { headers }).then(res => res.json())
  const before = await status()
  assert.equal(before.durationHours, 168)
  assert.equal(before.lan, null)
  assert.deepEqual(before.devices[0], { ...updated.devices[0], online: false })
  assert.equal(before.devices[1].online, false)
  const { lan: reopened } = await (await second.set(true)).json()
  assert.equal(new URL(reopened.url).origin, link.origin)
  assert.equal((await fetch(link.origin, { headers: auth })).status, 200)
  assert.equal((await fetch(link.origin + path + '/heartbeat', { method: 'POST', headers: { ...grant, origin: link.origin } })).status, 204)
  const [old, current] = (await status()).devices
  assert.equal(old.online, false)
  assert.equal(current.online, true)
  assert.equal(current.expiresAt, before.devices[1].expiresAt)
  t.mock.timers.enable({ apis: ['Date'], now: old.expiresAt })
  assert.equal((await fetch(link.origin, { headers: auth })).status, 401)
  assert.equal((await fetch(link.origin, { headers: grant })).status, 200)
  await second.set(false)
  const removed = await fetch(second.url + path, {
    method: 'DELETE', headers, body: JSON.stringify({ id: current.id }),
  })
  assert.deepEqual((await removed.json()).devices, [])
  await second.stop()
  const third = await start(t, true, directory)
  await third.set(true)
  assert.equal((await fetch(link.origin, { headers: grant })).status, 401)
  assert.equal((await fetch(link.origin + '/pair', { method: 'POST', headers: { ...grant, origin: link.origin } })).status, 410)
})

test('additional HTTPS tunnel plugins share expiry, origin isolation and desktop revocation with built-in links', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { ctx, url, set } = await start(t)
  const link = ctx.deviceLink!
  const host = 'tunnel.example.test'
  const origin = 'https://' + host
  const owner = ctx.plugin({ name: 'other-tunnel', apply() {} })
  assert.throws(() => link.openTunnel(owner.ctx, 'http://' + host))
  assert.throws(() => link.openTunnel(owner.ctx, origin + '/path'))
  let endpoint = link.openTunnel(owner.ctx, origin)
  const server = createServer((req, res) => endpoint.handle(req, res))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const visit = tunnelClient(address.port, host)
  const update = (method: string, body: object) => fetch(url + path, { method, headers, body: JSON.stringify(body) })
  await update('PUT', { durationHours: 24 })
  const invite = new URL(endpoint.link.url)
  const issued = await visit('/pair', { origin, 'x-flowx-pair': invite.hash.slice(1) }, 'POST')
  assert.match(issued.setCookie!, /Secure; HttpOnly; SameSite=Strict; Max-Age=86400$/)
  const auth = { cookie: issued.setCookie!.split(';')[0] }
  assert.equal((await visit('/', auth)).status, 200)
  endpoint.close()
  assert.equal((await visit('/', auth)).status, 403)
  endpoint = link.openTunnel(owner.ctx, 'https://different.example.test')
  assert.equal((await visit('/', { ...auth, host: 'different.example.test' })).status, 401)
  endpoint.close()
  endpoint = link.openTunnel(owner.ctx, origin)
  assert.equal((await visit('/pair', { ...auth, origin }, 'POST')).status, 204)
  const { lan } = await (await set(true)).json()
  const local = new URL(lan.url)
  const result = await fetch(local, {
    method: 'POST', headers: { origin: local.origin, 'x-flowx-pair': local.hash.slice(1) },
  })
  const cookie = result.headers.get('set-cookie')!.split(';')[0]
  const { devices } = await (await fetch(url + path, { headers })).json()
  assert.equal(devices.length, 2)
  assert.equal((await update('DELETE', { ids: [devices[0].id, 5] })).status, 400)
  assert.equal((await visit('/', auth)).status, 200)
  const removed = await update('DELETE', { ids: devices.map((d: { id: string }) => d.id) })
  assert.deepEqual((await removed.json()).devices, [])
  assert.equal((await visit('/', auth)).status, 401)
  assert.equal((await fetch(local.origin, { headers: { cookie } })).status, 401)
  owner.dispose()
  assert.equal((await visit('/pair')).status, 403)
})

test('expiry closes active streams and a busy LAN port does not transfer trust to a replacement origin', async t => {
  t.mock.method(LanAccess, 'network', () => loopback)
  const { url, set } = await start(t)
  await fetch(url + path, { method: 'PUT', headers, body: JSON.stringify({ durationHours: 1 }) })
  const link = new URL((await (await set(true)).json()).lan.url)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const pair = await fetch(link, { method: 'POST', headers: { origin: link.origin, 'x-flowx-pair': link.hash.slice(1) } })
  const auth = { cookie: pair.headers.get('set-cookie')!.split(';')[0] }
  const stream = await fetch(link.origin + '/stream', { headers: auth })
  const reader = stream.body!.getReader()
  assert.equal((await reader.read()).done, false)
  const pending = assert.rejects(reader.read(), /terminated|closed|socket/)
  t.mock.timers.tick(3_600_000)
  await pending
  assert.equal((await fetch(link.origin, { headers: auth })).status, 401)
  t.mock.timers.reset()
  const second = new URL((await (await set(true)).json()).lan.url)
  const other = await fetch(second, { method: 'POST', headers: { origin: second.origin, 'x-flowx-pair': second.hash.slice(1) } })
  const cookie = other.headers.get('set-cookie')!.split(';')[0]
  await set(false)
  const occupied = createServer()
  occupied.listen(Number(link.port), '127.0.0.1')
  await once(occupied, 'listening')
  t.after(() => { occupied.close(); occupied.closeAllConnections() })
  const next = new URL((await (await set(true)).json()).lan.url)
  assert.notEqual(next.origin, link.origin)
  assert.equal((await fetch(next.origin, { headers: { cookie } })).status, 401)
})
