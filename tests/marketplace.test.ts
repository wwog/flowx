import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { defaultRepository, parseIndex, repositoryInput } from '../packages/marketplace/src/catalog.ts'
import { catalog as readCatalog, withRepository } from '../packages/marketplace/src/repository.ts'
import { MarketUpdates } from '../packages/marketplace/src/updates.ts'
import { isNewer } from '../packages/plugin-manager/src/version.ts'
import { makeTempDir, sleep } from './helpers.ts'
import { BASE_ENABLED, hostFor, type TestHost } from './host-helpers.ts'

const base = '/api/marketplace/repositories'
const updates = '/api/marketplace/updates'
const enabledPlugins = [...BASE_ENABLED, 'flowx-marketplace']
const listing = {
  name: 'test-page', title: '测试页面', dir: 'packages/test-page', version: '1', image: 'icon.svg',
  types: ['功能增强', '工作流节点'], banner: '测试推荐',
}
const second = { name: 'another', dir: 'other', image: 'https://example.org/icon.png' }

async function checked(url: TestHost['url'], id?: string) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const state = await (await url(updates)).json()
    if (id ? !state.catalogs.find((item: any) => item.repository.id === id).checking : !state.checking) return state
    await sleep(20)
  }
  assert.fail('market refresh timed out')
}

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
  const parse = (extra: object) => parseIndex(JSON.stringify({ ...second, ...extra }))[0]
  assert.deepEqual(parse({ types: [' 页面 ', '页面', '', '节点'] }).types, ['页面', '节点'])
  assert.equal(parse({ types: [] }).types, undefined)
  assert.equal(parse({ banner: ' 推荐 ' }).banner, '推荐')
  for (const types of ['页面', null, ['有效', 123]]) assert.throws(() => parse({ types }), /插件类型/)
  for (const banner of [' ', {}, 1]) assert.throws(() => parse({ banner }), /推荐文案/)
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
  const published = await readCatalog(repo, config, signal)
  assert.equal(published.source, 'git')
  assert.equal(await readCatalog(repo, config, signal, published), published)
  await assert.rejects(readCatalog(offline, config, signal, published), /无法下载市场仓库/)
  await assert.rejects(readClient(repo, bundled.revision), /仓库已更新/)
})

test('a Git market installs only the selected plugin, publishes the client and persists across restart', async t => {
  const { commit, input, index } = repository('nested/market')
  const revision = commit(index)
  const first = await hostFor(t, { enabledPlugins: null })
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
  const next = await hostFor(t, { enabledPlugins: null, dataDir })
  assert.deepEqual((await (await next.url(base)).json()).repositories, [...initial, catalog.repository])
  assert.deepEqual(await (await next.url(path + '/plugins')).json(), catalog)
  assert.equal((await next.url(path, { method: 'DELETE' })).status, 200)
  assert.equal((await next.url(path + '/plugins')).status, 404)
  assert.equal((await next.url('/flowx/client/test-page.js')).status, 200)
  assert.deepEqual((await (await next.url(base)).json()).repositories, initial)
})

test('a failed startup refresh keeps the last full catalog and thumbnails until a successful refresh', async t => {
  const source = repository(defaultRepository.dir)
  const originalUrl = defaultRepository.url
  defaultRepository.url = source.input.url
  t.after(() => { defaultRepository.url = originalUrl })
  const revision = source.commit(source.index)
  const path = base + '/flowx'
  const first = await hostFor(t, { enabledPlugins })
  const initial = await (await first.url(path + '/plugins')).json()
  assert.equal(initial.revision, revision)
  assert.match(initial.plugins[0].image, /^data:image\/svg\+xml;base64,/)
  assert.equal(initial.plugins[1].version, undefined)
  await first.host.stop()

  source.commit('invalid')
  const next = await hostFor(t, { enabledPlugins, dataDir: first.dataDir })
  const failed = await checked(next.url)
  assert.deepEqual(failed.failed, ['flowx'])
  assert.equal(failed.catalogs[0].revision, revision)
  const list = async () => (await next.url(path + '/plugins')).json()
  assert.deepEqual(await list(), initial)
  const latest = source.commit(JSON.stringify({ ...listing, title: '新标题' }))
  assert.deepEqual(await list(), initial)
  assert.equal((await next.url(path + '/refresh', { method: 'POST' })).status, 200)
  const refreshed = await checked(next.url)
  assert.deepEqual(refreshed.failed, [])
  assert.equal(refreshed.catalogs[0].revision, latest)
  assert.equal((await list()).plugins[0].title, '新标题')
})

test('concurrent previews adopt the downloaded index and install the reviewed revisions without a manual refresh', async t => {
  const source = repository(defaultRepository.dir)
  execFileSync('git', ['config', 'uploadpack.allowFilter', 'true'], { cwd: source.root })
  const originalUrl = defaultRepository.url
  defaultRepository.url = source.input.url
  t.after(() => { defaultRepository.url = originalUrl })
  const old = source.commit(source.index)
  const { url, dataDir } = await hostFor(t, { enabledPlugins })
  const path = base + '/flowx'
  const list = async () => (await url(path + '/plugins')).json()
  const post = (action: string, body: unknown) => url(path + '/' + action, { method: 'POST', body })
  assert.equal((await list()).revision, old)

  const moved = { ...listing, dir: 'moved/plugin', title: '新位置' }
  const folder = source.plugin(moved.dir, moved.name)
  writeFileSync(join(folder, 'asset.txt'), 'from the new directory')
  writeFileSync(join(source.root, 'icon.svg'), '<svg id="latest"/>')
  const revision = source.commit([moved, second].map(item => JSON.stringify(item)).join('\n'))
  const [batch, single] = await Promise.all([
    post('preview', { revision: old, items: [{ name: moved.name }] }),
    post('preview', { revision: old, name: second.name }),
  ])
  const first = await batch.json()
  const other = await single.json()
  for (const preview of [first, other]) {
    assert.equal(preview.revision, revision)
    assert.equal(preview.source, 'git')
  }
  const saved = await list()
  assert.equal(saved.revision, revision)
  assert.equal(saved.plugins[0].title, moved.title)
  assert.equal(saved.plugins[0].image, 'data:image/svg+xml;base64,' + Buffer.from('<svg id="latest"/>').toString('base64'))
  assert.equal((await (await url(updates)).json()).catalogs[0].revision, revision)
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
  const responses = await Promise.all([first.results[0], other].map(({ plugin, fingerprint }) =>
    post('install', { name: plugin.name, revision, fingerprint })))
  for (const response of responses) assert.equal(response.status, 200, await response.text())
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')).sort(), [second.name, moved.name])
  assert.equal(readFileSync(join(dataDir, 'plugins', moved.name, 'asset.txt'), 'utf8'), 'from the new directory')
})

test('market reads share a pending refresh and removal discards its result', async () => {
  const saved = new Map<string, unknown>()
  const repo = { ...defaultRepository, id: 'custom' }
  const cached = { repository: repo, revision: 'old', source: 'git' as const, plugins: [] }
  const finish = Promise.withResolvers<void>()
  const signal = new AbortController().signal
  let reads = 0
  const market = new MarketUpdates({
    get: key => saved.get(key), set: (key, value) => saved.set(key, value),
    delete: key => saved.delete(key), entries: () => [...saved],
  }, async () => {
    reads++
    await finish.promise
    return { ...cached, revision: 'new' }
  }, () => {})
  market.remember(cached)
  market.check([repo], signal)
  market.check([repo], signal)
  assert.deepEqual(await market.getCatalog(repo.id), cached)
  assert.deepEqual(await market.getCatalog(repo.id), cached)
  assert.equal(reads, 1)
  market.remove(repo.id)
  finish.resolve()
  await sleep(0)
  assert.equal(saved.size, 0)
  assert.equal(market.summary(new Map(), []).checking, false)
})

test('a late background check cannot replace a previewed catalog or mark it as failed', async () => {
  const saved = new Map<string, unknown>()
  const repo = defaultRepository
  const before = { repository: repo, revision: 'old', source: 'git' as const, plugins: [] }
  const current = { ...before, revision: 'previewed' }
  for (const fails of [false, true]) {
    const finish = Promise.withResolvers<void>()
    const market = new MarketUpdates({
      get: key => saved.get(key), set: (key, value) => saved.set(key, value),
      delete: key => saved.delete(key), entries: () => [...saved],
    }, async () => {
      await finish.promise
      if (fails) throw new Error('offline')
      return { ...before, revision: 'intermediate' }
    }, () => {})
    market.remember(before)
    market.check([repo], new AbortController().signal)
    market.remember(current)
    finish.resolve()
    await sleep(0)
    const summary = market.summary(new Map(), [repo])
    assert.equal(summary.checking, false)
    assert.deepEqual(summary.failed, [])
    assert.equal(summary.catalogs[0].revision, current.revision)
    assert.deepEqual(await market.getCatalog(repo.id), current)
  }
})

test('a broken index is not saved, changed revisions, wrong manifests, links and invalid clients are rejected', async t => {
  const { root, commit, input, index, plugin } = repository()
  const { url, dataDir } = await hostFor(t, { enabledPlugins })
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

test('market versions compare numeric components and prereleases, ignoring build metadata', () => {
  for (const [candidate, current] of [
    ['1.10.0', '1.9.9'], ['2', '1.99'], ['v1.2.3', '1.2.3-rc.2'], ['1.2.3-rc.10', '1.2.3-rc.2'],
    ['1.2.3-beta', '1.2.3-1'], ['2.0.0-alpha.1', '2.0.0-alpha'],
  ]) {
    assert.equal(isNewer(candidate, current), true)
    assert.equal(isNewer(current, candidate), false)
  }
  for (const version of [undefined, '1.0.0', '1.0', '1.0.0+build.2', 'latest', '2.01', '2.0.0-01', '2.x']) {
    assert.equal(isNewer(version, '1'), false)
  }
  assert.equal(isNewer('3', 'unknown'), false)
})

test('market update requires a reviewed newer installation and handles batch failures independently', async t => {
  const { root, commit, index, input } = repository()
  const original = commit(index)
  const { url, dataDir } = await hostFor(t, { enabledPlugins: null })
  const post = (path: string, body: unknown) => url(path, { method: 'POST', body })
  const repo = (await (await post(base, input)).json()).repository
  const path = base + '/' + repo.id
  const list = async () => (await (await url(path + '/plugins')).json()).plugins
  const items = [listing, second]
  for (const item of items) {
    const choice = { name: item.name, revision: original }
    const preview = await (await post(path + '/preview', choice)).json()
    assert.equal(preview.plugin.version, '1')
    assert.equal(preview.currentVersion, undefined)
    const response = await post(path + '/install', { ...choice, fingerprint: preview.fingerprint })
    assert.equal(response.status, 200, await response.clone().text())
  }
  assert.ok((await list()).every((item: any) => !item.updateFrom))
  assert.equal((await post('/api/plugins/enabled', { name: second.name, enabled: false })).status, 200)
  const newer = items.map(item => ({ ...item, version: '1.10.0' }))
  for (const item of newer) {
    writeFileSync(join(root, item.dir, 'plugin.json'), JSON.stringify({
      name: item.name, version: item.version, client: 'client.js',
    }))
    writeFileSync(join(root, item.dir, 'client.js'), item.name === second.name
      ? 'export const wrong = true' : "export function apply(ctx) { ctx.slots.register('new-view', () => {}) }")
  }
  const revision = commit(newer.map(item => JSON.stringify(item)).join('\n'))
  assert.ok((await list()).every((item: any) => !item.updateFrom))
  assert.equal((await post(path + '/refresh', {})).status, 200)
  const state = await checked(url, repo.id)
  assert.deepEqual(state.catalogs.find((item: any) => item.repository.id === repo.id).updateFrom,
    { [listing.name]: '1', [second.name]: '1' })
  assert.deepEqual((await list()).map((item: any) => item.updateFrom), ['1', '1'])
  const choices = items.map(item => ({ name: item.name, updateFrom: '1' }))
  assert.equal((await post(path + '/install', { revision, name: listing.name })).status, 409)
  assert.equal((await post(path + '/update', { revision, ...choices[0] })).status, 400)
  const preview = await (await post(path + '/preview', { revision, items: choices })).json()
  assert.deepEqual(preview.results[0].registrations.views, ['new-view'])
  const approved = choices.map((choice, i) => ({ ...choice, fingerprint: preview.results[i].fingerprint }))
  const update = (choice: object) => post(path + '/update', { revision, ...choice })
  assert.equal((await update({ ...approved[0], updateFrom: '0.9' })).status, 409)
  assert.equal((await update({ ...approved[0], fingerprint: 'changed' })).status, 409)
  assert.equal(await (await url('/flowx/client/test-page.js')).text(), 'export function apply() {}')
  const { results } = await (await update({ items: approved.toReversed() })).json()
  assert.equal(results[0].error.code, 'PLUGIN_CHECK_FAILED')
  assert.equal(results[1].hotReloaded, true)
  assert.equal(results[1].plugin.version, '1.10.0')
  assert.match(await (await url('/flowx/client/test-page.js')).text(), /new-view/)
  assert.equal((await update(approved[0])).status, 409)
  assert.deepEqual((await list()).map((item: any) => item.updateFrom), [undefined, '1'])
  const old = join(dataDir, 'plugins', second.name, 'plugin.json')
  assert.equal(JSON.parse(readFileSync(old, 'utf8')).version, '1')
  writeFileSync(join(root, second.dir, 'client.js'), 'export function apply() {}')
  const fixed = commit()
  const stale = await update(approved[1])
  assert.equal(stale.status, 409)
  assert.equal((await stale.json()).error.code, 'MARKET_CHANGED')
  assert.equal((await (await url(path + '/plugins')).json()).revision, fixed)
  const review = await (await post(path + '/preview', { ...choices[1], revision })).json()
  assert.equal(review.revision, fixed)
  const result = await (await post(path + '/update', {
    ...choices[1], revision: fixed, fingerprint: review.fingerprint,
  })).json()
  assert.equal(result.plugin.enabled, false)
  assert.equal(result.plugin.active, false)
  assert.equal(result.plugin.version, '1.10.0')
  assert.ok(!readdirSync(dataDir).some(name => name.startsWith('.plugin-install-')))
})

test('startup checks all saved markets in the background, deduplicates names and never installs updates', async t => {
  const builtin = repository(defaultRepository.dir)
  const originalUrl = defaultRepository.url
  defaultRepository.url = builtin.input.url
  t.after(() => { defaultRepository.url = originalUrl })
  const other = repository()
  const broken = repository()
  for (const source of [builtin, other, broken]) source.commit(source.index)
  const first = await hostFor(t, { enabledPlugins })
  const add = async (input: typeof other.input) =>
    (await (await first.url(base, { method: 'POST', body: input })).json()).repository.id
  const customId = await add(other.input)
  const brokenId = await add(broken.input)
  const { dataDir } = first
  for (const item of [listing, second]) {
    const response = await first.url('/api/plugins/install/local', {
      method: 'POST', body: { path: join(other.root, item.dir) },
    })
    assert.equal(response.status, 200)
  }
  assert.deepEqual((await (await first.url(updates)).json()).plugins, [])
  await first.host.stop()
  const nextListing = JSON.stringify({ ...listing, version: '2' })
  const revision = builtin.commit(nextListing)
  const otherRevision = other.commit([nextListing, JSON.stringify({ ...second, version: '1.1' })].join('\n'))
  broken.commit('not a valid index')
  const next = await hostFor(t, { enabledPlugins, dataDir })
  const summary = async () => (await next.url(updates)).json()
  const initial = await checked(next.url)
  assert.equal(initial.count, 2)
  assert.deepEqual(initial.repositories, { flowx: 1, [customId]: 2 })
  assert.deepEqual(initial.failed, [brokenId])
  assert.deepEqual(initial.plugins[1].types, listing.types)
  assert.equal(initial.plugins[1].banner, undefined)
  assert.equal(initial.plugins[1].image, undefined)
  // Equal versions consistently prefer the first configured market.
  assert.deepEqual(initial.plugins.map((p: any) => [p.name, p.version, p.updateFrom, p.repository.id, p.revision, p.source]), [
    [second.name, '1.1', '1', customId, otherRevision, 'git'],
    [listing.name, '2', '1', 'flowx', revision, 'git'],
  ])
  builtin.commit(JSON.stringify({ ...listing, version: '2.9.0' }))
  const newestRevision = other.commit(JSON.stringify({ ...listing, version: '2.10.0' }))
  assert.equal((await next.url(updates + '/refresh', { method: 'POST' })).status, 200)
  const refreshed = await checked(next.url)
  assert.equal(refreshed.count, 1)
  assert.deepEqual(refreshed.repositories, { flowx: 1, [customId]: 1 })
  assert.equal(refreshed.plugins[0].version, '2.10.0')
  assert.equal(refreshed.plugins[0].repository.id, customId)
  assert.equal(refreshed.plugins[0].revision, newestRevision)
  for (const item of [listing, second]) {
    const manifest = JSON.parse(readFileSync(join(dataDir, 'plugins', item.name, 'plugin.json'), 'utf8'))
    assert.equal(manifest.version, '1')
  }
  assert.equal((await next.url(base + '/' + customId, { method: 'DELETE' })).status, 200)
  const remaining = await summary()
  assert.equal(remaining.count, 1)
  assert.deepEqual(remaining.repositories, { flowx: 1 })
  assert.equal(remaining.plugins[0].version, '2.9.0')
  const remove = await next.url('/api/plugins/remove', { method: 'POST', body: { name: listing.name } })
  assert.equal(remove.status, 200)
  assert.deepEqual((await summary()).plugins, [])
})
