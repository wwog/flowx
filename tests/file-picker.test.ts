import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { expectLength } from './assertions.ts'
import { makeTempDir } from './helpers.ts'
import { expectStatus, hostFor } from './host-helpers.ts'
import { directoryRead } from '../packages/server/src/index.ts'

test('blocked directory reads leave worker capacity for DNS and skip cancelled callers', async t => {
  const block = Promise.withResolvers<void>()
  const started: number[] = []
  const read = (id: number, signal?: AbortSignal) => directoryRead(async () => {
    started.push(id)
    if (id < 3) await block.promise
    if (id === 4) throw new Error('denied')
  }, signal)
  const first = read(1)
  const second = read(2)
  const controller = new AbortController()
  const third = read(3, controller.signal)
  const fourth = read(4)
  const fifth = read(5)
  controller.abort()
  await assert.rejects(third, { name: 'AbortError' })
  assert.deepEqual(started, [1, 2])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const late = read(6)
  t.mock.timers.tick(10000)
  await assert.rejects(late, { code: 'DIRECTORY_BUSY' })
  block.resolve()
  await Promise.all([first, second, assert.rejects(fourth, /denied/), fifth])
  assert.deepEqual(started, [1, 2, 4, 5])
})

test('File picker lists one host directory with folders first and never sends file contents', async t => {
  const host = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-file-picker'] })
  const cwd = realpathSync(makeTempDir('picker-'))
  const folder = join(cwd, '项目 A')
  mkdirSync(folder)
  mkdirSync(join(cwd, '.hidden'))
  writeFileSync(join(cwd, '1.txt'), 'private file content')
  symlinkSync(join(cwd, 'missing'), join(cwd, 'broken'))
  const endpoint = '/api/file-picker/list'
  const list = (body: object) => host.url(endpoint, { method: 'POST', headers: { 'x-flowx-file-picker': '1' }, body })
  await expectStatus(host.url(endpoint, { method: 'POST', body: { mode: 'file', path: cwd } }), 403)
  for (const invalid of [{ path: '../' }, { path: null }, { mode: 'any' }, { hidden: 1 }, { offset: -1 }]) {
    await expectStatus(list({ path: cwd, mode: 'directory', ...invalid }), 400)
  }
  const directory = { name: '项目 A', path: folder, directory: true }
  assert.deepEqual(await (await list({ path: cwd, mode: 'directory' })).json(),
    { cwd, parent: dirname(cwd), total: 1, entries: [directory] })
  const files = await (await list({ path: cwd, mode: 'file' })).json()
  assert.deepEqual(files.entries, [directory, { name: '1.txt', path: join(cwd, '1.txt'), directory: false }])
  await expectStatus(list({ path: files.entries[1].path, mode: 'file' }), 404)
  assert.equal((await (await list({ path: cwd, hidden: true, mode: 'directory' })).json()).total, 2)
  const page = { path: folder, mode: 'file' }
  assert.deepEqual(await (await list(page)).json(), { cwd: folder, parent: cwd, total: 0, entries: [] })
  for (let i = 0; i <= 200; i++) writeFileSync(join(folder, 'file-' + i), '')
  const first = await (await list(page)).json()
  assert.equal(first.total, 201)
  expectLength(first.entries, 200)
  assert.equal((await (await list({ ...page, offset: first.entries.length })).json()).entries[0].name, 'file-200')
})
