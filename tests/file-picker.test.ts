import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { makeTempDir } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('File picker lists one host directory with folders first and never sends file contents', async t => {
  const host = await startExampleHost({ enabledPlugins: ['flowx-server', 'flowx-file-picker'] })
  t.after(() => host.host.stop())
  const cwd = realpathSync(makeTempDir('picker-'))
  const folder = join(cwd, '项目 A')
  mkdirSync(folder)
  mkdirSync(join(cwd, '.hidden'))
  writeFileSync(join(cwd, '1.txt'), 'private file content')
  symlinkSync(join(cwd, 'missing'), join(cwd, 'broken'))
  const endpoint = '/api/file-picker/list'
  const list = (body: object) => host.url(endpoint, { method: 'POST', headers: { 'x-flowx-file-picker': '1' }, body })
  assert.equal((await host.url(endpoint, { method: 'POST', body: { mode: 'file', path: cwd } })).status, 403)
  for (const invalid of [{ path: '../' }, { path: null }, { mode: 'any' }, { hidden: 1 }, { offset: -1 }]) {
    assert.equal((await list({ path: cwd, mode: 'directory', ...invalid })).status, 400)
  }
  const directory = { name: '项目 A', path: folder, directory: true }
  assert.deepEqual(await (await list({ path: cwd, mode: 'directory' })).json(),
    { cwd, parent: dirname(cwd), total: 1, entries: [directory] })
  const files = await (await list({ path: cwd, mode: 'file' })).json()
  assert.deepEqual(files.entries, [directory, { name: '1.txt', path: join(cwd, '1.txt'), directory: false }])
  assert.equal((await list({ path: files.entries[1].path, mode: 'file' })).status, 404)
  assert.equal((await (await list({ path: cwd, hidden: true, mode: 'directory' })).json()).total, 2)
  const page = { path: folder, mode: 'file' }
  assert.deepEqual(await (await list(page)).json(), { cwd: folder, parent: cwd, total: 0, entries: [] })
  for (let i = 0; i <= 200; i++) writeFileSync(join(folder, 'file-' + i), '')
  const first = await (await list(page)).json()
  assert.equal(first.total, 201)
  assert.equal(first.entries.length, 200)
  assert.equal((await (await list({ ...page, offset: first.entries.length })).json()).entries[0].name, 'file-200')
})
