import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { duplexPair } from 'node:stream'
import test from 'node:test'
import { pluginStorage } from '../packages/host/src/storage.ts'
import { createKernel } from '../packages/kernel/src/index.ts'
import { apply as server } from '../packages/server/src/index.ts'
import { apply as deviceLink } from '../packages/device-link/src/index.ts'
import { LanAccess } from '../packages/device-link/src/lan.ts'
import { sendReply, receiveReplies } from '../packages/resource-browser/src/browser-wire.ts'
import { hostedBrowser } from '../packages/resource-browser/src/hosted.ts'
import { browserClient, browserContext, desktopBrowser } from '../packages/agent/src/browser.ts'
import type { TurnSink } from '../packages/agent/src/provider.ts'
import { waitFor } from './helpers.ts'

const route = '/api/resources/browser'
const client = () => 'hosted-' + randomUUID().replaceAll('-', '')
const headers = { 'content-type': 'application/json', 'x-flowx-resource': '1' }

test('standalone CLI has no hosted browser or desktop command transport', async t => {
  const kernel = createKernel()
  t.after(() => kernel.shutdown())
  const ctx = kernel.rootContext
  ctx.plugin({ name: 'server', apply: server }, { port: 0 })
  ctx.plugin({ name: 'browser', apply: hostedBrowser, inject: ['server'] })
  const { url } = await ctx.server.ready
  assert.equal(ctx.get('hostedBrowser'), undefined)
  assert.equal((await fetch(url + route, { method: 'POST', headers, body: '{}' })).status, 404)
  assert.equal(desktopBrowser(ctx), undefined)
})

test('hosted browser binds a window to its pairing, routes only approved agent jobs and cancels in-flight access on revoke', async t => {
  t.mock.method(LanAccess, 'network', () => ({ address: '127.0.0.1', prefix: 8 }))
  const [browser, desktop] = duplexPair()
  const kernel = createKernel(ctx => pluginStorage(ctx, ':memory:'))
  const ctx = kernel.rootContext
  const messages: Array<{ id: string; workspace: string; kind: string; data?: { op?: string; stun?: string | null } }> = []
  const lines = createInterface({ input: desktop })
  lines.on('line', line => {
    const message = JSON.parse(line)
    messages.push(message)
    if (message.kind === 'user') {
      const result = message.data.op === 'frame' ? { frame: 3, jpeg: Buffer.from('pixels') }
        : message.data.op === 'video' ? { video: Buffer.from([0, 255, 1, 0]) } : { ok: true }
      sendReply(desktop, { id: message.id, result })
    }
  })
  t.after(async () => { await kernel.shutdown(); lines.close(); browser.destroy(); desktop.destroy() })
  ctx.provide('desktop', { browser })
  ctx.plugin({ name: 'server', apply: server }, { port: 0 })
  ctx.plugin({ name: 'device', apply: deviceLink, inject: ['server'] }, { key: 'test' })
  ctx.plugin({ name: 'browser', apply: hostedBrowser, inject: ['server'] })
  const lifetime = new AbortController()
  const sink = { item() {} } as unknown as TurnSink
  let execute: ReturnType<NonNullable<ReturnType<typeof desktopBrowser>>>
  ctx.plugin({ apply(ctx) {
    const createTool = desktopBrowser(ctx, 'test')!
    ctx.server.route('POST', '/bind', req => {
      const id = browserClient(ctx, req, (req.body as { client: string }).client)
      execute = id ? createTool(id, 'chat', 'auto', sink, lifetime.signal) : undefined
      return { available: !!execute }
    })
  } })
  const { url } = await ctx.server.ready
  const manage = (method: string, data: object) => fetch(url + '/api/device-link', {
    method, headers: { ...headers, 'x-flowx-desktop': 'test' }, body: JSON.stringify(data),
  }).then(res => res.json())
  async function pair() {
    const link = new URL((await manage('PUT', { mode: 'lan', enabled: true })).lan.url)
    const response = await fetch(link, { method: 'POST', headers: { origin: link.origin, 'x-flowx-pair': link.hash.slice(1) } })
    const cookie = response.headers.get('set-cookie')!.split(';')[0]
    return (key: string, body: object, path = route) => fetch(link.origin + path, { method: 'POST',
      headers: { ...headers, cookie, origin: link.origin }, body: JSON.stringify({ client: key, ...body }) })
  }
  const first = await pair(), second = await pair()
  const [device] = (await manage('PUT', { mode: 'lan', enabled: true })).devices
  const key = client(), other = client()
  assert.equal((await first(key, { op: 'connect' })).status, 200)
  assert.equal((await second(key, { op: 'connect' })).status, 410)
  assert.equal((await second(key, {}, '/bind')).status, 410)
  assert.equal((await second(other, { op: 'connect' })).status, 200)
  assert.notEqual(messages[0].workspace, messages[1].workspace)
  const picture = await first(key, { op: 'frame', kind: 'agent', workspace: messages[1].workspace })
  assert.equal(picture.headers.get('content-type'), 'image/jpeg')
  assert.equal(picture.headers.get('x-flowx-frame'), '3')
  assert.equal(await picture.text(), 'pixels')
  assert.equal(messages[2].kind, 'user')
  assert.equal(messages[2].workspace, messages[0].workspace)
  const read = { op: 'video', action: 'read', sequence: 0 }
  assert.equal((await second(key, read)).status, 410)
  const video = await first(key, read)
  assert.equal(video.headers.get('content-type'), 'application/octet-stream')
  assert.match(video.headers.get('cache-control')!, /no-store/)
  assert.deepEqual([...new Uint8Array(await video.arrayBuffer())], [0, 255, 1, 0])
  const offer = { op: 'video', action: 'start', stun: 'stun:example.invalid:3478' }
  await first(key, offer)
  assert.equal(messages.at(-1)?.data?.stun, null, 'LAN ignores user-provided discovery services')
  assert.equal((await second(key, { op: 'ping' })).status, 410)
  assert.equal((await first(key, { op: 'ping' })).status, 200)
  assert.equal(messages.at(-1)?.data?.op, 'video', 'RTT probes never wake the guest')
  assert.equal((await first(key, { op: 'poll' }, '/api/agent/desktop-browser')).status, 403)
  assert.deepEqual(await (await first(key, {}, '/bind')).json(), { available: true })
  const running = execute!.execute({ action: 'tabs', title: 'List tabs' })
  await waitFor(() => messages.some(m => m.kind === 'agent'))
  assert.equal(messages.at(-1)?.workspace, messages[0].workspace)
  await manage('DELETE', { id: device.id })
  assert.equal((await running).success, false)
  assert.equal((await execute!.execute({ action: 'tabs', title: 'List tabs' })).success, false)
  lifetime.abort()
  assert.equal((await first(key, { op: 'frame' })).status, 401)
  assert.equal((await first(key, read)).status, 401)
  assert.equal((await second(other, { op: 'frame' })).status, 200)
  assert.ok(messages.some(m => m.kind === 'dispose' && m.workspace === messages[0].workspace))
  await manage('PUT', { mode: 'lan', enabled: false })
  await waitFor(() => messages.some(m => m.kind === 'dispose' && m.workspace === messages[1].workspace))
})

test('only mentioned page titles appear in display metadata and cannot inject browser instructions', () => {
  const context = browserContext({
    mentions: ['abcdef012345', '012345abcdef'],
    titles: { abcdef012345: 'Sample title', '012345abcdef': 'Hidden page' },
  }, 'check @Browser[abcdef012345]')
  assert.deepEqual(context.titles, { abcdef012345: 'Sample title' })
  assert.doesNotMatch(context.prefix, /Sample title|Hidden page/)
})

test('desktop replies preserve arbitrary video bytes, large frames and coalesced replies', async t => {
  const [reader, writer] = duplexPair()
  const packets: unknown[] = []
  const detach = receiveReplies(reader, message => packets.push(message), () => assert.fail('wire closed early'))
  t.after(() => { detach(); reader.destroy(); writer.destroy() })
  const frame = Buffer.alloc(512 * 1024, 10)
  const replies = [
    { id: 'image', result: { jpeg: frame } },
    { id: 'idle', result: { video: Buffer.alloc(0) } },
    { id: 'error', error: 'closed' },
  ]
  for (const reply of replies) sendReply(writer, reply)
  await waitFor(() => packets.length === replies.length)
  assert.deepEqual(packets, replies)
})
