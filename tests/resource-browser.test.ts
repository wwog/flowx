import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { makeTempDir } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

async function setup(t: TestContext) {
  const host = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-resource-browser'] })
  const send = (action: string, body: object, headers: Record<string, string> = {}) =>
    host.url('/api/resources/' + action, { method: 'POST', body, headers: { 'x-flowx-resource': '1', ...headers } })
  return { host, send }
}

test('resource requests require the workbench header and same origin before reaching files or shells', async t => {
  const { send, host } = await setup(t)
  for (const action of ['file', 'save', 'search', 'start', 'control', 'read', 'page']) {
    assert.equal((await host.url('/api/resources/' + action, { method: 'POST', body: {} })).status, 403)
    assert.equal((await send(action, {}, { origin: 'null' })).status, 403)
  }
  assert.equal((await send('file', { path: '../etc' })).status, 400)
  assert.equal((await send('start', { cols: 0, rows: 10 })).status, 400)
  assert.equal((await send('control', { id: 'missing', action: 'write', data: 'z' })).status, 410)
})

test('resource search skips links and hidden trees, file saves refuse stale revisions and preserve bytes', async t => {
  const { send } = await setup(t)
  const cwd = realpathSync(makeTempDir())
  mkdirSync(join(cwd, 'src'))
  const path = join(cwd, 'src', '应用.ts')
  writeFileSync(path, 'const value = "数字"\r\n')
  writeFileSync(join(cwd, '.应用.ts'), 'hidden')
  symlinkSync(cwd, join(cwd, 'recursive'))
  const found = await (await send('search', { cwd, query: '应用.TS' })).json()
  assert.deepEqual(found, { entries: [{ path, directory: false, name: 'src/应用.ts' }], truncated: false })
  const first = await (await send('file', { path })).json()
  assert.equal(first.content, 'const value = "数字"\r\n')
  const content = '行\r\n'
  const saved = await (await send('save', { path, version: first.version, content })).json()
  assert.notEqual(first.version, saved.version)
  assert.equal(readFileSync(path, 'utf8'), content)
  assert.equal((await send('save', { path, version: first.version, content: 'lost' })).status, 409)
  assert.equal(readFileSync(path, 'utf8'), content)
  writeFileSync(path, 'a\0b')
  assert.equal((await send('file', { path })).status, 415)
  writeFileSync(path, Buffer.alloc(2 * 1024 * 1024 + 1))
  assert.equal((await send('file', { path })).status, 413)
  const image = join(cwd, '图.png')
  writeFileSync(image, Buffer.of(137, 80, 78, 71))
  assert.match((await (await send('file', { path: image })).json()).image, /^data:image\/png;base64,/)
  assert.equal((await send('save', { path: image, version: 'x', content })).status, 400)
})

test('terminal resizes a real PTY, keeps cwd and shell state, and acknowledges output only after reading', {
  skip: process.platform === 'win32', timeout: 15000,
}, async t => {
  const { send } = await setup(t)
  const cwd = realpathSync(makeTempDir())
  const previous = process.env.SHELL
  process.env.SHELL = '/bin/sh'
  t.after(() => {
    if (previous) process.env.SHELL = previous
    else delete process.env.SHELL
  })
  const { id } = await (await send('start', { cwd, cols: 80, rows: 24 })).json()
  assert.ok(id)
  const control = (action: string, options = {}) => send('control', { id, action, ...options })
  assert.equal((await control('resize', { cols: 91, rows: 31 })).status, 200)
  const read = async (offset: number) => (await (await send('read', { cursors: [{ id, offset }] })).json())[0]
  await control('write', { data: 'X=42; pwd; stty size\r' })
  const first = await read(0)
  assert.ok((await read(0)).data.startsWith(first.data))
  let data = first.data
  while (!data.includes('31 91')) data += (await read(data.length)).data
  assert.ok(data.includes(cwd))
  await control('write', { data: 'echo result=$X; exit 7\r' })
  let rest = ''
  for (;;) {
    const result = await read(data.length + rest.length)
    rest += result.data
    if (result.exit !== undefined) { assert.equal(result.exit, 7); break }
  }
  assert.match(rest, /result=42/)
  assert.equal((await control('close')).status, 200)
  assert.equal((await read(0)).missing, true)
})

test('proxy returns inert JSON, follows relative redirects without credentials and blocks private destinations', async t => {
  const { send, host } = await setup(t)
  const seen: string[] = []
  const fixture = createServer((req, res) => {
    seen.push(req.url!)
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers.authorization, undefined)
    if (req.url === '/redirect') return res.writeHead(302, { location: '/hello' }).end()
    if (req.url === '/private') return res.writeHead(302, { location: 'http://10.0.0.1/' }).end()
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'secret=1', 'x-frame-options': 'DENY' })
    res.end('<h1>网页</h1>')
  })
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  t.after(() => { fixture.close() })
  const address = fixture.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  const load = (url: string) => send('page', { url }, { cookie: 'device=1', authorization: 'Bearer test' })
  const response = await load(base + '/redirect')
  assert.match(response.headers.get('content-type')!, /^application\/json/)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.deepEqual(await response.json(), { url: base + '/hello', plain: false, content: '<h1>网页</h1>', status: 200 })
  for (const invalid of ['javascript:alert(1)', 'file:///etc', 'https://user:pass@example.com/']) {
    assert.equal((await load(invalid)).status, 400)
  }
  for (const invalid of [host.base, base + '/private', 'http://169.254.169.254/', 'http://[::ffff:127.0.0.1]/']) {
    assert.equal((await load(invalid)).status, 403)
  }
  assert.deepEqual(seen, ['/redirect', '/hello', '/private'])
})
