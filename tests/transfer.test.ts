import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expectLength } from './assertions.ts'
import { BASE_ENABLED, expectJson, expectStatus, hostFor } from './host-helpers.ts'
import { makeTempDir, writeGraph } from './helpers.ts'

test('export includes the active external node revision and assets once, and saves without overwriting', async t => {
  const external = makeTempDir('transfer-plugins-')
  const dir = join(external, 'provider')
  mkdirSync(join(dir, 'assets'), { recursive: true })
  const plugin = { name: 'fixture-provider', version: '1', entry: 'index.mjs', hotReload: true }
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(plugin))
  writeFileSync(join(dir, 'index.mjs'), [
    "export const inject = ['nodes']",
    'export function apply(ctx) {',
    "  ctx.nodes.register({ name: 'fixture.read', input: ctx.nodes.z.unknown(), output: ctx.nodes.z.null(),",
    "    effect: 'pure', execute() { return null } })",
    '}',
  ].join('\n'))
  writeFileSync(join(dir, '.env'), 'private')
  writeFileSync(join(dir, 'assets', 'binary'), Buffer.from([0, 254, 255]))
  mkdirSync(join(external, 'other'))
  writeFileSync(join(external, 'other', 'plugin.json'), JSON.stringify({ name: 'other', version: '1', client: 'file.js' }))
  writeFileSync(join(external, 'other', 'file.js'), 'export function apply() {}')
  const workflowDir = makeTempDir('transfer-workflows-')
  const graph = {
    nodes: [
      { id: 'a', type: 'fixture.read' }, { id: 'b', type: 'fixture.read' },
      { id: 'c', type: 'delay', config: { durationMs: 0 } },
    ],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
  }
  writeGraph(workflowDir, { id: 'share', title: '报告/日报', graph })
  const source = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, plugin.name], externalPluginDirs: [external] })
  writeFileSync(join(dir, 'index.mjs'), 'unsaved changes')
  const endpoint = '/api/workflows/share/export'
  const spec = await source.json(endpoint)
  expectLength(spec.plugins, 1)
  const [pkg] = spec.plugins
  assert.equal(pkg.name, plugin.name)
  assert.deepEqual(pkg.files.map((f: {path: string}) => f.path), ['assets/binary', 'index.mjs', 'plugin.json'])
  assert.equal(pkg.files[0].contentBase64, 'AP7/')
  assert.match(Buffer.from(pkg.files[1].contentBase64, 'base64').toString(), /fixture.read/)
  assert.deepEqual(await source.json('/api/plugins/fixture-provider/export'), pkg)
  await expectStatus(source.url('/api/plugins/flowx-node-delay/export'), 403)

  const directory = makeTempDir('transfer-dest-')
  const pluginEndpoint = '/api/plugins/fixture-provider/export'
  const savePlugin = (directory: string, path = pluginEndpoint) => source.url(path, {
    method: 'POST', headers: { 'x-flowx-export': '1' }, body: { directory },
  })
  await expectStatus(source.url(pluginEndpoint, { method: 'POST', body: { directory } }), 403)
  await expectStatus(savePlugin(directory, '/api/plugins/flowx-node-delay/export'), 403)
  await expectStatus(savePlugin('../'), 400)
  await expectStatus(savePlugin(dir), 400)
  const link = join(directory, 'link')
  symlinkSync(join(dir, 'assets'), link, 'dir')
  await expectStatus(savePlugin(link), 400)
  const pluginOutput = join(realpathSync(directory), 'fixture-provider.flowx-plugin.json')
  assert.equal((await expectJson(savePlugin(directory))).path, pluginOutput)
  assert.deepEqual(JSON.parse(readFileSync(pluginOutput, 'utf8')), pkg)
  writeFileSync(pluginOutput, 'existing')
  assert.match((await (await savePlugin(directory)).json()).path, /fixture-provider \(2\)\.flowx-plugin\.json$/)
  assert.equal(readFileSync(pluginOutput, 'utf8'), 'existing')

  const revision = source.ctx.definitions.get('share')!.revision
  const save = (path: string, match = revision) => source.url(endpoint, {
    method: 'POST', body: { directory: path }, headers: { 'x-flowx-export': '1', 'if-match': JSON.stringify(match) },
  })
  await expectStatus(source.url(endpoint, { method: 'POST', body: { directory } }), 403)
  await expectStatus(save(directory, 'stale'), 412)
  await expectStatus(save(workflowDir), 400)
  await expectStatus(save('../'), 400)
  const original = join(directory, '报告_日报.flowx.json')
  writeFileSync(original, 'original')
  const { path } = await expectJson(save(directory))
  assert.match(path, /报告_日报 \(2\)\.flowx\.json$/)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), spec)
  assert.equal(readFileSync(original, 'utf8'), 'original')

  const target = await hostFor(t, { enabledPlugins: null })
  const submit = (path: string, body: unknown) => target.url('/api/' + path, { method: 'POST', body })
  await expectStatus(submit('workflows/preview', { ...spec, extra: 1 }), 400)
  const preview = await (await submit('workflows/preview', spec)).json()
  expectLength(preview.check.issues, 2)
  expectLength(target.ctx.definitions.list(), 0)
  const { workflow } = await (await submit('workflows/import', spec)).json()
  expectLength(workflow.check.issues, 2)
  assert.equal(existsSync(join(target.dataDir, 'plugins', plugin.name)), false)
  assert.equal(JSON.parse(readFileSync(target.ctx.definitions.get(workflow.id)!.sourcePath, 'utf8')).plugins, undefined)
  const { fingerprint } = await (await submit('plugins/preview/local', { files: pkg.files })).json()
  assert.ok(fingerprint)
  await expectStatus(submit('plugins/install/local', { files: pkg.files, fingerprint }), 200)
  assert.deepEqual((await (await submit('workflows/preview', spec)).json()).check.issues, [])
})

test('export refuses linked files and upload rejects malformed base64', async t => {
  const dataDir = makeTempDir('transfer-links-')
  const dir = join(dataDir, 'plugins', 'linked')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'linked', version: '1', client: 'entry.js' }))
  writeFileSync(join(dir, 'entry.js'), 'export function apply() {}')
  symlinkSync(join(dir, 'entry.js'), join(dir, 'alias'))
  const host = await hostFor(t, { dataDir })
  await expectStatus(host.url('/api/plugins/linked/export'), 400)
  const res = await host.url('/api/plugins/preview/local', { method: 'POST', body: {
    files: [{ path: 'plugin.json', contentBase64: 'invalid!' }],
  } })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error.message, /Base64/)
})

test('upload rejects conflicting file and directory names before staging', async t => {
  const host = await hostFor(t)
  for (const paths of [['assets/icon', 'assets'], ['assets', 'assets/icon']]) {
    const files = ['plugin.json', ...paths].map(path => ({ path, contentBase64: 'e30=' }))
    assert.equal((await expectJson(host.url('/api/plugins/preview/local', { method: 'POST', body: { files } }), 400)).error.code, 'BAD_REQUEST')
  }
})
