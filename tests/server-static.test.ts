import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKernel } from '../packages/kernel/src/index.ts'
import { apply as applyServer, HttpResult } from '../packages/server/src/index.ts'
import { makeTempDir } from './helpers.ts'

function bind(t: TestContext, preferredPort?: number) {
  const kernel = createKernel()
  t.after(() => kernel.shutdown())
  const ctx = kernel.rootContext
  ctx.plugin({ name: 'test-server', apply: applyServer }, { port: 0, preferredPort })
  return ctx
}

async function startServer(t: TestContext, preferredPort?: number) {
  const ctx = bind(t, preferredPort)
  const { url, port } = await ctx.server.ready
  return { ctx, port, get: (path: string) => fetch(url + path) }
}

test('an occupied preferred port falls back to a fresh local listener', async t => {
  const first = await startServer(t)
  const second = await startServer(t, first.port)
  assert.notEqual(first.port, second.port)
  assert.equal((await second.get('/healthz')).status, 200)
})

test('closing during preferred port fallback releases the eventual listener', async t => {
  const first = await startServer(t)
  const { server } = bind(t, first.port)
  const closed = server.close()
  assert.equal(server.close(), closed)
  const { port } = await server.ready
  await closed
  const rebound = await startServer(t, port)
  assert.equal(rebound.port, port)
})

test('explicit JSON responses preserve primitive values and status', async t => {
  const { ctx, get } = await startServer(t)
  ctx.plugin({ apply(ctx) {
    ctx.server.route('GET', '/value', req => HttpResult.json(req.query.get('key'), { status: 201 }))
  } })
  const value = await get('/value?key=hello')
  assert.equal(value.status, 201)
  assert.equal(await value.json(), 'hello')
  assert.equal(await (await get('/value')).json(), null)
})

test('ctx.server.static serves files under a prefix, with MIME types, index.html and traversal protection', async (t) => {
  const dir = makeTempDir('server-static-')
  const staticDir = join(dir, 'public')
  mkdirSync(join(staticDir, 'nested'), { recursive: true })
  writeFileSync(join(staticDir, 'hello.txt'), 'hello static')
  writeFileSync(join(staticDir, 'index.html'), '<h1>index</h1>')
  writeFileSync(join(staticDir, 'nested', 'data.json'), '{"ok":true}')
  writeFileSync(join(dir, 'secret.txt'), 'top secret')

  const { ctx, get } = await startServer(t)
  const owner = ctx.plugin({ apply(ctx) { ctx.server.static('/assets', staticDir) } })
  const text = await get('/assets/hello.txt')
  assert.equal(text.status, 200)
  assert.equal(await text.text(), 'hello static')
  assert.match(text.headers.get('content-type') ?? '', /text\/plain/)
  assert.equal(text.headers.get('x-content-type-options'), 'nosniff')

  const index = await get('/assets/')
  assert.equal(index.status, 200)
  assert.equal(await index.text(), '<h1>index</h1>')
  assert.match(index.headers.get('content-type') ?? '', /text\/html/)

  const json = await get('/assets/nested/data.json')
  assert.equal(json.status, 200)
  assert.match(json.headers.get('content-type') ?? '', /application\/json/)
  assert.deepEqual(await json.json(), { ok: true })

  assert.equal((await get('/assets/missing.txt')).status, 404)
  symlinkSync(join(dir, 'secret.txt'), join(staticDir, 'outside.txt'))
  symlinkSync(join(staticDir, 'hello.txt'), join(staticDir, 'inside.txt'))
  assert.equal((await get('/assets/outside.txt')).status, 404)
  assert.equal(await (await get('/assets/inside.txt')).text(), 'hello static')
  // Encoded traversal must not escape the static root.
  const traversal = await get('/assets/..%2Fsecret.txt')
  assert.equal(traversal.status, 404)
  assert.notEqual(await traversal.text(), 'top secret')
  owner.dispose()
  assert.equal((await get('/assets/hello.txt')).status, 404)
})
