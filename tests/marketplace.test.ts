import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { defaultRepository, parseIndex, repositoryInput } from '../packages/marketplace/src/catalog.ts'
import { catalog as readCatalog, withRepository } from '../packages/marketplace/src/repository.ts'
import { makeTempDir } from './helpers.ts'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'

const base = '/api/marketplace/repositories'
const enabledPlugins = [...BASE_ENABLED, 'flowx-marketplace']
const listing = { name: 'test-page', title: '测试页面', dir: 'packages/test-page', version: '1', image: 'icon.svg' }
const second = { name: 'another', dir: 'other', image: 'https://example.org/icon.png' }

function repository(dir = '') {
  const repo = makeTempDir('market-repo-')
  const root = join(repo, dir)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  const plugin = (folder: string, name: string) => {
    const target = join(root, folder)
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'plugin.json'), JSON.stringify({ name, version: '1', client: 'client.js' }))
    writeFileSync(join(target, 'client.js'), 'export function apply() {}')
    return target
  }
  plugin(listing.dir, listing.name)
  plugin(second.dir, second.name)
  writeFileSync(join(root, 'icon.svg'), '<svg/>')
  function commit(index?: string) {
    if (index !== undefined) writeFileSync(join(root, 'index.jsonl'), index)
    git('add', '.')
    git('-c', 'user.name=flowx-test', '-c', 'user.email=flowx-test@example.test', 'commit', '-q', '-m', 'market')
    return git('rev-parse', 'HEAD')
  }
  const index = [listing, second].map(item => JSON.stringify(item)).join('\r\n\r\n') + '\n'
  return { root, commit, plugin, index, input: { url: pathToFileURL(repo).href, ref: 'main', dir } }
}

test('market indexes validate each line, repository addresses and relative paths', () => {
  const line = JSON.stringify(listing)
  assert.throws(() => parseIndex(line + '\n\ninvalid'), /第 3 行/)
  assert.throws(() => parseIndex(line + '\n' + line), /重复/)
  for (const dir of ['../outside', '/tmp', '.git/config', 'a/../b', 'a\\b', 'C:/temp', '', './test', 'a//b']) {
    assert.throws(() => parseIndex(JSON.stringify({ name: 'test', dir })), /目录/)
  }
  for (const image of ['javascript:alert(1)', 'file:///secret', 'http://example.org', '../secret']) {
    assert.throws(() => parseIndex(JSON.stringify({ ...listing, image })), /图片/)
  }
  for (const url of ['https://user:password@host/repo', 'ext::command', '--upload-pack', 'file://host/repo', 'file:relative']) {
    assert.throws(() => repositoryInput({ url }), /仓库地址/)
  }
  const url = 'https://example.org/repo.git'
  assert.throws(() => repositoryInput({ url, dir: '../' }), /目录/)
  assert.throws(() => repositoryInput({ url, ref: '-bad' }), /分支/)
  assert.deepEqual(repositoryInput({ url: url + '/' }), { url, ref: '', dir: '' })
})

test('the default market distinguishes a bundled index from a fully local installation', async () => {
  const { input, commit, index } = repository(defaultRepository.dir)
  const repo = { ...defaultRepository, ...input }
  const config = makeTempDir('market-config-')
  const local = join(config, repo.dir, listing.dir)
  mkdirSync(local, { recursive: true })
  writeFileSync(join(config, repo.dir, 'index.jsonl'), JSON.stringify(listing))
  writeFileSync(join(local, 'plugin.json'), JSON.stringify({ name: listing.name, version: '1', client: 'client.js' }))
  writeFileSync(join(local, 'client.js'), 'export function apply() { /* local */ }')
  const signal = new AbortController().signal
  commit()
  const bundled = await readCatalog(repo, config, signal)
  assert.equal(bundled.source, 'local-index')
  assert.equal(bundled.plugins.length, 1)
  const readClient = async (source: typeof repo, revision: string) =>
    withRepository(source, config, signal, revision, async snapshot => {
      const folder = await snapshot.pluginDirectory(listing.dir)
      return readFileSync(join(folder, 'client.js'), 'utf8')
    })
  assert.equal(await readClient(repo, bundled.revision), 'export function apply() {}')
  const offline = { ...repo, url: pathToFileURL(join(config, 'missing')).href }
  await assert.rejects(readClient(offline, bundled.revision), /无法下载市场仓库/)
  const preview = await readCatalog(offline, config, signal)
  assert.equal(preview.source, 'local')
  assert.match(await readClient(offline, preview.revision), /local/)
  const extra = join(config, repo.dir, 'extra')
  mkdirSync(extra)
  writeFileSync(join(extra, 'plugin.json'), JSON.stringify({ name: 'extra', client: 'client.js' }))
  writeFileSync(join(extra, 'client.js'), 'export function apply() {}')
  const indexPath = join(config, repo.dir, 'index.jsonl')
  writeFileSync(indexPath, JSON.stringify(listing) + '\n' + JSON.stringify({ name: 'extra', dir: 'extra' }))
  const unpublished = await readCatalog(repo, config, signal)
  assert.equal(unpublished.source, 'local')
  assert.equal(unpublished.plugins.length, 2)
  assert.match(await readClient(repo, unpublished.revision), /local/)
  writeFileSync(indexPath, JSON.stringify(listing))
  commit(index)
  assert.equal((await readCatalog(repo, config, signal)).source, 'git')
  await assert.rejects(readClient(repo, bundled.revision), /仓库已更新/)
})

test('a Git market installs only the selected plugin, publishes the client and persists across restart', async t => {
  const { commit, input, index } = repository('nested/market')
  const revision = commit(index)
  const first = await startExampleHost({ enabledPlugins: null })
  t.after(() => first.host.stop())
  const { url, dataDir } = first
  const initial = (await (await url(base)).json()).repositories
  assert.deepEqual(initial, [{
    id: 'flowx', url: 'https://github.com/wwog/flowx.git', ref: 'main', dir: 'examples/external-plugins',
  }])
  assert.equal((await url(base + '/flowx', { method: 'DELETE' })).status, 403)
  const { plugins } = await (await url('/api/plugins')).json()
  const market = plugins.find((p: {name: string}) => p.name === 'flowx-marketplace')
  assert.equal(market.source, 'system')
  assert.equal(market.active, true)
  assert.ok(market.host.requires.includes('pluginInstaller'))
  assert.equal((await url('/api/plugins/remove', { method: 'POST', body: { name: market.name } })).status, 403)

  const added = await url(base, { method: 'POST', body: input })
  assert.equal(added.status, 200, await added.clone().text())
  const catalog = await added.json()
  const path = base + '/' + catalog.repository.id
  assert.equal(catalog.revision, revision)
  assert.equal(catalog.source, 'git')
  assert.deepEqual(catalog.plugins, [
    { ...listing, image: 'data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64'), description: '' },
    { ...second, description: '' },
  ])
  assert.equal((await url(base, { method: 'POST', body: input })).status, 409)
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
  const install = (name: string) => url(path + '/install', { method: 'POST', body: { name, revision, dir: 'other' } })
  assert.equal((await install('not-in-market')).status, 404)
  const result = await install(listing.name)
  assert.equal(result.status, 200, await result.clone().text())
  const installed = await result.json()
  assert.equal(installed.plugin.source, 'installed')
  assert.equal(installed.plugin.active, true)
  assert.equal(installed.hotReloaded, true)
  assert.equal(installed.restartRequired, false)
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [listing.name])
  assert.deepEqual(readdirSync(installed.plugin.dir).sort(), ['client.js', 'plugin.json'])
  assert.equal(await (await url('/flowx/client/test-page.js')).text(), 'export function apply() {}')
  assert.equal((await install(listing.name)).status, 409)

  await first.host.stop()
  const next = await startExampleHost({ enabledPlugins: null, dataDir })
  t.after(() => next.host.stop())
  assert.deepEqual((await (await next.url(base)).json()).repositories, [...initial, catalog.repository])
  assert.deepEqual(await (await next.url(path + '/plugins')).json(), catalog)
  assert.equal((await next.url(path, { method: 'DELETE' })).status, 200)
  assert.equal((await next.url(path + '/plugins')).status, 404)
  assert.equal((await next.url('/flowx/client/test-page.js')).status, 200)
  assert.deepEqual((await (await next.url(base)).json()).repositories, initial)
})

test('a broken index is not saved, changed revisions, wrong manifests, links and invalid clients are rejected', async t => {
  const { root, commit, input, index, plugin } = repository()
  const { host, url, dataDir } = await startExampleHost({ enabledPlugins })
  t.after(() => host.stop())
  commit(index + '{')
  const add = () => url(base, { method: 'POST', body: { url: input.url } })
  assert.equal((await add()).status, 400)
  assert.equal((await (await url(base)).json()).repositories.length, 1)
  const revision = commit(index)
  const path = base + '/' + (await (await add()).json()).repository.id + '/install'
  const install = (name: string, revision: string) => url(path, { method: 'POST', body: { name, revision } })
  const link = plugin('linked', 'linked')
  symlinkSync('../icon.svg', join(link, 'icon.svg'))
  symlinkSync('linked', join(root, 'alias'))
  const broken = plugin('broken', 'broken')
  writeFileSync(join(broken, 'client.js'), 'export const wrong = true')
  const updated = commit([
    { ...listing, version: '2' },
    { name: 'spoofed', dir: second.dir },
    { name: 'linked', dir: 'linked' },
    { name: 'alias', dir: 'alias' },
    { name: 'broken', dir: 'broken' },
  ].map(item => JSON.stringify(item)).join('\n'))
  assert.equal((await install(listing.name, revision)).status, 409)
  for (const [name, code] of [
    [listing.name, 'PLUGIN_MISMATCH'], ['spoofed', 'PLUGIN_MISMATCH'], ['linked', 'INVALID_PLUGIN'],
    ['alias', 'INVALID_MARKET_PATH'], ['broken', 'PLUGIN_CHECK_FAILED'],
  ]) {
    const response = await install(name, updated)
    assert.equal(response.status, 400, await response.clone().text())
    assert.equal((await response.json()).error.code, code)
  }
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
  assert.ok(!readdirSync(dataDir).some(name => name.startsWith('.plugin-install-')))
})
