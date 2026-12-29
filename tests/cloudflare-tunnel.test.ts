import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apply, findCloudflared, quickTunnelOrigin, type CloudflareTunnel } from '../packages/cloudflare-tunnel/src/index.ts'
import { createKernel } from '../packages/kernel/src/index.ts'
import { makeTempDir, waitFor } from './helpers.ts'

test('Cloudflare Tunnel accepts only an exact Quick Tunnel HTTPS origin in cloudflared output', () => {
  assert.equal(quickTunnelOrigin('2026 INF |  https://an-example.trycloudflare.com  |'), 'https://an-example.trycloudflare.com')
  for (const value of ['http://abc.trycloudflare.com', 'https://x.trycloudflare.com.example.org',
    'https://x.trycloudflare.com/path', 'https://other.example.org', 'https://a.b.trycloudflare.com']) {
    assert.equal(quickTunnelOrigin(value), undefined)
  }
})

test('the built-in Cloudflare Tunnel plugin starts only on demand and releases the child on shutdown', async t => {
  const dir = makeTempDir()
  const binary = join(dir, 'cloudflared')
  const report = join(dir, 'report.json')
  writeFileSync(binary, '#!' + process.execPath + '\n' + `
    import fs from 'node:fs'
    fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({ args: process.argv.slice(2), pid: process.pid }))
    process.stderr.write('INF | https://test-instance.trycloudflare.com |\\n')
    setInterval(() => {}, 1000)
  `, { mode: 0o755 })
  const oldPath = process.env.PATH
  process.env.PATH = dir
  const kernel = createKernel()
  t.after(() => {
    process.env.PATH = oldPath
    kernel.shutdown()
  })
  assert.equal(findCloudflared(), binary)
  kernel.rootContext.plugin({ name: 'flowx-cloudflare-tunnel', apply })
  const tunnels = kernel.rootContext.get<CloudflareTunnel>('cloudflareTunnel')!
  assert.equal(tunnels.installed(), true)
  assert.equal(existsSync(report), false)
  const result = Promise.withResolvers<string>()
  const failures: string[] = []
  assert.throws(() => tunnels.start(0, result.resolve, result.reject))
  tunnels.start(34567, result.resolve, message => { failures.push(message); result.reject(new Error(message)) })
  assert.equal(await result.promise, 'https://test-instance.trycloudflare.com')
  const { args, pid } = JSON.parse(readFileSync(report, 'utf8'))
  assert.deepEqual(args, ['tunnel', '--url', 'http://127.0.0.1:34567', '--protocol', 'http2', '--no-autoupdate'])
  kernel.shutdown()
  await waitFor(() => {
    try { process.kill(pid, 0); return false } catch { return true }
  })
  assert.deepEqual(failures, [])
})
