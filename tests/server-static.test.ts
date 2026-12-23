import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKernel } from '../packages/kernel/src/index.ts'
import { apply as applyServer } from '../packages/server/src/index.ts'
import { makeTempDir } from './helpers.ts'

async function startServer(preferredPort?: number) {
  const kernel = createKernel()
  const ctx = kernel.rootContext
  ctx.plugin({
    name: 'test-server',
    inject: [],
    apply(pluginCtx) {
      applyServer(pluginCtx, { host: '127.0.0.1', port: 0, preferredPort })
    },
  })
  const server = ctx.server
  assert.ok(server)
  const address = await server.ready
  return { kernel, ctx, server, base: address.url }
}

test('an occupied preferred port falls back to a fresh local listener', async t => {
  const first = await startServer()
  t.after(() => first.kernel.shutdown())
  const second = await startServer(Number(new URL(first.base).port))
  t.after(() => second.kernel.shutdown())
  assert.notEqual(first.base, second.base)
  assert.equal((await fetch(second.base + '/healthz')).status, 200)
})

test('ctx.server.static serves files under a prefix, with MIME types, index.html and traversal protection', async (t) => {
  const dir = makeTempDir('server-static-')
  const staticDir = join(dir, 'public')
  mkdirSync(join(staticDir, 'nested'), { recursive: true })
  writeFileSync(join(staticDir, 'hello.txt'), 'hello static')
  writeFileSync(join(staticDir, 'index.html'), '<h1>index</h1>')
  writeFileSync(join(staticDir, 'nested', 'data.json'), '{"ok":true}')
  writeFileSync(join(dir, 'secret.txt'), 'top secret')

  const { kernel, ctx, base } = await startServer()
  t.after(() => kernel.shutdown())

  ctx.plugin({
    name: 'test-static-plugin',
    inject: ['server'],
    apply(pluginCtx) {
      pluginCtx.server.static('/assets', staticDir)
    },
  })

  const get = (path: string) => fetch(`${base}${path}`)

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
  // Encoded traversal must not escape the static root.
  const traversal = await get('/assets/..%2Fsecret.txt')
  assert.equal(traversal.status, 404)
  assert.notEqual(await traversal.text(), 'top secret')
})

test('ctx.server.static routes are removed when the owning plugin fiber is disposed', async (t) => {
  const dir = makeTempDir('server-static-lifecycle-')
  writeFileSync(join(dir, 'file.txt'), 'x')
  const { kernel, ctx, base } = await startServer()
  t.after(() => kernel.shutdown())
  const fiber = ctx.plugin({
    name: 'static-owner',
    inject: ['server'],
    apply(pluginCtx) {
      pluginCtx.server.static('/tmp-static', dir)
    },
  })
  const get = () => fetch(`${base}/tmp-static/file.txt`)
  assert.equal((await get()).status, 200)
  fiber.dispose()
  assert.equal((await get()).status, 404)
})
