import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { makeTempDir } from './helpers.ts'
import { hostFor } from './host-helpers.ts'
import { file } from '../packages/resource-browser/src/files.ts'

async function setup(t: TestContext) {
  const host = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-resource-browser'] })
  const send = (action: string, body: object, headers: Record<string, string> = {}) =>
    host.url('/api/resources/' + action, { method: 'POST', body, headers: { 'x-flowx-resource': '1', ...headers } })
  return { host, send }
}

test('resource requests require the workbench header and same origin before reaching files or shells', async t => {
  const { send, host } = await setup(t)
  for (const action of ['file', 'save', 'search', 'changes', 'patch', 'blame', 'start', 'control', 'read', 'page', 'favicon']) {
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
  const preview = (path: string) => send('file', { path, imageOnly: true })
  assert.equal((await preview(path)).status, 415)
  assert.equal((await preview(image)).status, 200)
  const link = join(cwd, 'link.png')
  symlinkSync(image, link)
  assert.equal((await preview(link)).status, 404)
  const vector = join(cwd, '图.svg')
  writeFileSync(vector, '<svg/>')
  assert.deepEqual(await (await preview(vector)).json(), { image: 'data:image/svg+xml;base64,PHN2Zy8+' })
  assert.equal((await (await send('file', { path: vector })).json()).content, '<svg/>')
})

test('a failed or superseded resource save leaves the original file intact', async t => {
  const cwd = realpathSync(makeTempDir())
  const path = join(cwd, 'script')
  const alias = join(cwd, 'alias')
  writeFileSync(path, 'before', { mode: 0o750 })
  symlinkSync(path, alias)
  const { version } = await file({ path: alias }, false)
  const save = () => file({ path: alias, version, content: 'after' }, true)
  const handle = await open(path)
  const proto = Object.getPrototypeOf(handle)
  await handle.close()
  const write = t.mock.method(proto, 'writeFile', async function (this: FileHandle) {
    await this.write('partial')
    throw new Error('disk full')
  })
  await assert.rejects(save(), /disk full/)
  write.mock.restore()
  assert.equal(readFileSync(path, 'utf8'), 'before')
  assert.deepEqual(readdirSync(cwd).sort(), ['alias', 'script'])
  await save()
  assert.ok(lstatSync(alias).isSymbolicLink())
  assert.equal(readFileSync(path, 'utf8'), 'after')
  assert.equal(lstatSync(path).mode & 0o777, 0o750)

  writeFileSync(path, 'before')
  const sync = t.mock.method(proto, 'sync', async () => {
    writeFileSync(join(cwd, 'editor'), 'theirs')
    renameSync(join(cwd, 'editor'), path)
  })
  await assert.rejects(save(), { code: 'FILE_CHANGED' })
  sync.mock.restore()
  assert.equal(readFileSync(path, 'utf8'), 'theirs')
  assert.deepEqual(readdirSync(cwd).sort(), ['alias', 'script'])
  writeFileSync(path, 'before')
  linkSync(path, join(cwd, 'hardlink'))
  await assert.rejects(save(), { code: 'FILE_LINKED' })
  assert.equal(readFileSync(path, 'utf8'), 'before')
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
    if (req.url === '/icon') return res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([1, 2, 3]))
    if (req.url === '/icon.svg') return res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8' }).end('<svg/>')
    if (req.url === '/large') return res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.alloc(262145))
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
  const picture = await (await load(base + '/icon.svg')).json()
  assert.match(picture.content, /<img src="data:image\/svg\+xml;base64,PHN2Zy8\+"/)
  assert.doesNotMatch(picture.content, /<svg/)
  const icon = (path: string) => send('favicon', { url: base + path }, { cookie: 'device=1', authorization: 'Bearer test' })
  assert.deepEqual(await (await icon('/icon')).json(), { icon: 'data:image/png;base64,AQID' })
  assert.deepEqual(await (await icon('/icon.svg')).json(), { icon: 'data:image/svg+xml;base64,PHN2Zy8+' })
  assert.deepEqual(await (await icon('/large')).json(), { icon: null })
  assert.deepEqual(await (await icon('/hello')).json(), { icon: null })
  assert.equal((await icon('/private')).status, 403)
  assert.equal((await send('favicon', { url: host.base })).status, 403)
})

test('file tree filters names, searches literal text with masks and returns line offsets', async t => {
  const { send } = await setup(t)
  const cwd = realpathSync(makeTempDir())
  const path = join(cwd, 'a.ts')
  writeFileSync(path, 'let i = 1\n  Foo[0] = 2\n')
  writeFileSync(join(cwd, 'b.md'), 'foo[0]')
  writeFileSync(join(cwd, '.hidden.ts'), 'foo[0]')
  symlinkSync(path, join(cwd, 'link.ts'))
  writeFileSync(join(cwd, 'bin.ts'), 'foo[0]\0')
  const query = { cwd, contents: true, mask: '*.ts', query: 'foo[0]' }
  const found = await (await send('search', query)).json()
  assert.deepEqual(found.entries, [{ name: 'a.ts', path, line: 2, column: 2, length: 6, excerpt: 'Foo[0] = 2' }])
  const hidden = await (await send('search', { cwd, query: 'hidden', hidden: true })).json()
  assert.equal(hidden.entries[0].name, '.hidden.ts')
  assert.equal((await send('search', { ...query, query: 'a\nb' })).status, 400)
  assert.equal((await send('search', { ...query, mask: '../*' })).status, 400)
  writeFileSync(path, 'foo[0]\n'.repeat(101))
  const limited = await (await send('search', query)).json()
  assert.equal(limited.truncated, true)
  assert.equal(limited.entries.length, 100)
})

test('Git changes stay relative to the selected folder, with literal filenames and read-only history', async t => {
  const { send } = await setup(t)
  const repo = realpathSync(makeTempDir())
  const cwd = join(repo, 'src')
  const path = join(cwd, '- test[1].ts')
  mkdirSync(cwd)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '--quiet')
  writeFileSync(path, 'first\n')
  git('add', '.')
  git('-c', 'commit.gpgsign=false', '-c', 'user.name=Flowx Test', '-c', 'user.email=test@example.org', 'commit', '--quiet', '-m', 'first')
  writeFileSync(path, 'first\nsecond\n')
  writeFileSync(join(repo, 'skip.txt'), 'outside')
  writeFileSync(join(cwd, 'new.txt'), 'inside')
  const result = await (await send('changes', { cwd })).json()
  assert.deepEqual(result.entries, [
    { name: '- test[1].ts', path, status: 'M' },
    { name: 'new.txt', path: join(cwd, 'new.txt'), status: 'A' },
  ])
  assert.match((await (await send('patch', { path })).json()).content, /\+second/)
  assert.match((await (await send('blame', { path })).json()).content, /Flowx Test/)
})

test('binary previews have explicit types and cannot use the text save path', async t => {
  const { send } = await setup(t)
  const cwd = makeTempDir()
  for (const [ext, mime] of [['pdf', 'application/pdf'], ['zip', 'application/zip'], ['mp4', 'video/mp4'], ['wav', 'audio/wav']]) {
    const path = join(cwd, 'file.' + ext)
    const bytes = Buffer.of(0, 253, 254, 255)
    writeFileSync(path, bytes)
    assert.deepEqual(await (await send('file', { path })).json(), { mime, base64: bytes.toString('base64') })
    assert.equal((await send('save', { path, content: '', version: '' })).status, 400)
  }
})
