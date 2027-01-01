import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { actionCatalog } from './agent-helpers.ts'
import { pathToFileURL } from 'node:url'
import { defaultRepository, parseIndex, repositoryInput } from '../packages/marketplace/src/catalog.ts'
import { catalog as readCatalog, withRepository } from '../packages/marketplace/src/repository.ts'
import { MarketUpdates } from '../packages/marketplace/src/updates.ts'
import { isNewer } from '../packages/plugin-manager/src/version.ts'
import { makeTempDir, sleep, waitFor } from './helpers.ts'
import { BASE_ENABLED, hostFor, type TestHost } from './host-helpers.ts'

const base = '/api/marketplace/repositories'
const updates = '/api/marketplace/updates'
const enabledPlugins = [...BASE_ENABLED, 'flowx-marketplace']
const listing = {
  name: 'test-page', title: '测试页面', dir: 'packages/test-page', version: '1', image: 'icon.svg',
  types: ['功能增强', '工作流节点'], banner: '测试推荐', owner: 'demo-user',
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
  assert.deepEqual(parse({ platforms: ['linux', 'windows-x64'] }).platforms, ['linux', 'windows-x64'])
  for (const platforms of [[], 'linux', ['fake'], ['windows', 'windows']]) assert.throws(() => parse({ platforms }), /platforms/)
  for (const owner of ['', ' ', '@name', 'foo/bar', 'alice?tab=1', 'a'.repeat(40), 123, null]) {
    assert.throws(() => parse({ owner }), /GitHub 用户名/)
  }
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

test('refresh repairs missing thumbnails at the same revision without losing cached images', async () => {
  const { root, input, commit } = repository('market')
  const repo = { ...defaultRepository, ...input }
  const signal = new AbortController().signal
  execFileSync('git', ['config', 'uploadpack.allowFilter', 'true'], { cwd: root })
  writeFileSync(join(root, 'other/icon.png'), 'png')
  commit([listing, { ...second, image: 'other/icon.png' },
    { name: 'missing', dir: 'missing', image: 'missing.svg' }].map(item => JSON.stringify(item)).join('\n'))
  const cached = await readCatalog(repo, signal)
  assert.match(cached.plugins[0].image!, /^data:image\/svg/)
  assert.equal(cached.plugins[1].image, 'data:image/png;base64,cG5n')
  delete cached.plugins[1].image
  const restored = await readCatalog(repo, signal, cached)
  assert.equal(restored.revision, cached.revision)
  assert.equal(restored.plugins[0].image, cached.plugins[0].image)
  assert.equal(restored.plugins[1].image, 'data:image/png;base64,cG5n')
  assert.equal(restored.plugins[2].image, undefined)
  assert.equal(await readCatalog(repo, signal, restored), restored)
})

test('the default market reads the remote root index and requires the approved revision', async () => {
  const { input, commit, index } = repository()
  const repo = { ...defaultRepository, ...input }
  const signal = new AbortController().signal
  commit()
  await assert.rejects(readCatalog(repo, signal), /index\.jsonl/)
  const revision = commit(index)
  const published = await readCatalog(repo, signal)
  assert.equal(published.source, 'git')
  assert.equal(published.revision, revision)
  assert.equal(await readCatalog(repo, signal, published), published)
  const readClient = () => withRepository(repo, signal, revision, async snapshot => {
    const folder = await snapshot.pluginDirectory(listing.dir)
    return readFileSync(join(folder, 'client.js'), 'utf8')
  })
  assert.equal(await readClient(), 'export function apply() {}')
  const offline = { ...repo, url: pathToFileURL(join(makeTempDir(), 'missing')).href }
  await assert.rejects(readCatalog(offline, signal, published), /无法下载市场仓库/)
  commit(JSON.stringify(listing))
  await assert.rejects(readClient(), /仓库已更新/)
})

test('a Git market installs only the selected plugin, publishes the client and persists across restart', async t => {
  const { commit, input, index } = repository('nested/market')
  const revision = commit(index)
  const first = await hostFor(t, { enabledPlugins: null })
  const { url, dataDir } = first
  const initial = (await (await url(base)).json()).repositories
  assert.deepEqual(initial, [{
    id: 'flowx', url: 'https://github.com/wwog/flowx-marketplace.git', ref: 'main', dir: '',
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
  assert.equal(installed.plugin.owner, listing.owner)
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
  const copy = async () => (await (await next.url('/api/plugins')).json()).plugins.find((p: any) => p.name === listing.name)
  assert.equal((await copy()).owner, listing.owner)
  const local = await next.url('/api/plugins/install/local', { method: 'POST', body: { path: installed.plugin.dir, owner: 'forged' } })
  assert.equal(local.status, 200, await local.clone().text())
  assert.equal((await copy()).owner, null)
  assert.deepEqual((await (await next.url(base)).json()).repositories, initial)
})

test('custom markets cannot claim official attribution in listings, installs or owner suggestions', async t => {
  const { commit, input } = repository()
  const revision = commit(JSON.stringify({ ...listing, owner: 'Wwog' }))
  const { url } = await hostFor(t, { enabledPlugins })
  const catalog = await (await url(base, { method: 'POST', body: input })).json()
  assert.equal(catalog.plugins[0].owner, undefined)
  const path = base + '/' + catalog.repository.id
  const installed = await (await url(path + '/install', { method: 'POST', body: { name: listing.name, revision } })).json()
  assert.equal(installed.plugin.owner, null)
  assert.equal((await (await url(updates)).json()).owners[listing.name], undefined)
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

test('installed owner suggestions require an exact version and matching attribution across markets', () => {
  const market = new MarketUpdates({
    get: () => undefined, set: () => {}, delete: () => false, entries: () => [],
  }, async () => { throw new Error('offline') }, () => {})
  const other = { ...defaultRepository, id: 'other' }
  const installed = new Map([[listing.name, listing.version]])
  const owners = () => market.summary(installed, [defaultRepository, other]).owners
  const catalog = { repository: defaultRepository, revision: 'a', source: 'git' as const,
    plugins: [{ ...listing, description: '' }] }
  market.remember(catalog)
  assert.deepEqual(owners(), { [listing.name]: listing.owner })
  market.remember({ ...catalog, repository: other, plugins: [{ ...catalog.plugins[0], owner: 'other-owner' }] })
  assert.deepEqual(owners(), {})
  market.remember({ ...catalog, repository: other, plugins: [{ ...catalog.plugins[0], version: '2', owner: 'other-owner' }] })
  assert.deepEqual(owners(), { [listing.name]: listing.owner })
  installed.set(listing.name, '0.9')
  assert.deepEqual(owners(), {})
})

test('the default market never shows cached plugins from a different repository, ref or directory', async () => {
  for (const changed of [{ url: 'https://example.org/another.git' }, { ref: 'other' }, { dir: 'elsewhere' }]) {
    const stale = { repository: { ...defaultRepository, ...changed }, revision: 'stale', source: 'git', plugins: [listing] }
    const market = new MarketUpdates({
      get: () => stale, set: () => {}, delete: () => false, entries: () => [],
    }, async () => { throw new Error('offline') }, () => {})
    const result = market.summary(new Map(), [defaultRepository])
    assert.equal(result.catalogs[0].revision, undefined)
    await assert.rejects(market.getCatalog(defaultRepository.id), /无法读取市场索引/)
  }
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

test('market gates downloads, batch updates and Agent results on the host and rechecks the downloaded manifest', async t => {
  const { root, commit, input, index } = repository()
  const platforms = [process.platform === 'darwin' ? 'windows' : 'macos']
  const revision = commit(index)
  const previous = defaultRepository.url
  defaultRepository.url = input.url
  t.after(() => { defaultRepository.url = previous })
  const { url, host } = await hostFor(t, { enabledPlugins })
  const post = (path: string, body: unknown) => url(path, { method: 'POST', body })
  const repo = defaultRepository
  await checked(url, repo.id)
  const path = base + '/' + repo.id
  const name = listing.name
  const approved = await (await post(path + '/preview', { name, revision })).json()
  assert.equal((await post(path + '/install', { name, revision, fingerprint: approved.fingerprint })).status, 200)
  const other = { ...second, version: '1' }
  // The incompatible update has no directory. The other entry conceals a restricted manifest.
  writeFileSync(join(root, other.dir, 'plugin.json'), JSON.stringify({ name: other.name, version: '1', platforms, client: 'client.js' }))
  const newer = { ...listing, version: '2', platforms, dir: 'missing' }
  const next = commit([newer, other].map(x => JSON.stringify(x)).join('\n'))
  await post(path + '/refresh', {})
  const state = await checked(url, repo.id)
  assert.equal(state.repositories[repo.id], undefined)
  assert.deepEqual(state.catalogs.find((c: any) => c.repository.id === repo.id).updateFrom, {})
  const item = (await (await url(path + '/plugins')).json()).plugins[0]
  assert.deepEqual(item.platforms, platforms)
  assert.match(item.platformError, /当前主机/)
  assert.equal(item.updateFrom, undefined)
  const result = await host.ctx.marketplaceSearch!(name, AbortSignal.timeout(5000))
  assert.equal(result.matches.find(m => m.repositoryId === repo.id)?.platformError, item.platformError)
  for (const key of [name, other.name]) {
    for (const action of ['preview', 'install']) {
      const response = await post(path + '/' + action, { name: key, revision: next })
      assert.equal((await response.json()).error.code, 'UNSUPPORTED_PLATFORM')
    }
  }
  const update = await post(path + '/update', { revision: next, items: [{ name, updateFrom: '1', fingerprint: 'old' }] })
  assert.equal((await update.json()).results[0].error.code, 'UNSUPPORTED_PLATFORM')
  assert.equal((await (await url(updates)).json()).installed[name], '1')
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
  const newer = items.map(item => ({ ...item, version: '1.10.0', owner: 'renamed' }))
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
  assert.equal(results[1].plugin.owner, 'renamed')
  const copies = (await (await url('/api/plugins')).json()).plugins
  assert.equal(copies.find((p: any) => p.name === second.name).owner, null)
  assert.equal(copies.find((p: any) => p.name === listing.name).owner, 'renamed')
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

test('Agent marketplace search uses every current market and persists only redacted cards outside tool logs', async t => {
  const builtin = repository(defaultRepository.dir)
  const other = repository('private-folder')
  const original = defaultRepository.url
  defaultRepository.url = builtin.input.url
  t.after(() => { defaultRepository.url = original })
  const weather = { ...listing, title: '城市天气', description: 'Weather forecast Bearer private-value' }
  builtin.commit(JSON.stringify(weather))
  other.commit([weather, { ...second, title: '其他天气' },
    ...Array.from({ length: 10 }, (_, i) => ({ name: 'fixture-' + i, dir: 'unused', title: '天气' }))]
    .map(item => JSON.stringify(item)).join('\n'))
  const { host: { ctx }, url, dataDir } = await hostFor(t, { enabledPlugins: [...enabledPlugins, 'flowx-agent'] })
  const { repository: custom } = await (await url(base, { method: 'POST', body: other.input })).json()
  const session = (scope: 'read' | 'manage' | 'summary') => ctx.discovery!.session({
    scope, signal: new AbortController().signal, async approve() { assert.fail('search does not need approval') },
  })
  assert.doesNotMatch(JSON.stringify(session('summary').tools), /marketplace/)
  const read = session('read')
  assert.equal(read.tools.length, 3)
  assert.ok(Buffer.byteLength(read.instructions) <= 650)
  const query = async (query: string, offset = 0) => {
    const result = await read.tools[0].execute({ kind: 'marketplace', query, offset })
    assert.equal(result.success, true, result.text)
    return JSON.parse(result.text)
  }
  assert.equal((await query('天气')).total, 13)
  assert.equal((await query('天气')).nextOffset, 10)
  assert.equal((await query('天气', 10)).items.length, 3)
  assert.equal((await query('其他')).items[0].name, second.name)
  assert.equal((await query('WEATHER 工作流节点')).total, 2)
  assert.equal((await query('missing')).total, 0)
  const name = 'market-fixture'
  ctx.plugin({ name, inject: ['agents'], apply(api) {
    api.agents.register({ id: name, name, supportsMcp: true, modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }],
      async models() { return [] },
      async run(input, sink) {
        const mcp = input.mcp!
        const rpc = async (method: string, params = {}) => {
          const response = await fetch(mcp.url, { method: 'POST', headers: { ...mcp.headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
          return (await response.json()).result
        }
        const init = await rpc('initialize')
        assert.match(init.instructions, /kind=marketplace/)
        assert.ok(Buffer.byteLength(init.instructions) <= 650)
        const { tools } = await rpc('tools/list')
        assert.ok(Buffer.byteLength(JSON.stringify(tools)) < 1600)
        assert.doesNotMatch(JSON.stringify([init, tools]), /城市天气|private-|file:\/\//)
        sink.item({ id: 'tool', type: 'activity', text: '搜索 Flowx 能力' })
        for (const query of ['城市天气', 'test-page']) {
          const result = await rpc('tools/call', { name: 'flowx_search', arguments: { kind: 'marketplace', query } })
          assert.equal(result.isError, false)
          const text = result.content[0].text
          assert.doesNotMatch(text, /private-|file:\/\/|data:image|\.svg|maintainers|fingerprint/)
          assert.equal(JSON.parse(text).total, 2)
        }
        sink.item({ id: 'final', type: 'message', text: '请选择来源', phase: 'final_answer' })
      },
    })
  } })
  const [project] = (await (await url('/api/agent')).json()).projects
  const res = await url('/api/agent/turns', { method: 'POST', headers: { 'x-flowx-agent': '1' },
    body: { provider: name, project: project.id, text: '安装插件市场的城市天气插件' } })
  assert.equal(res.status, 200)
  const { chat } = await res.json()
  const turn = await waitFor(async () => {
    const [turn] = (await (await url('/api/agent/chats/' + chat)).json()).turns
    return turn.status !== 'running' && turn
  })
  assert.equal(turn.status, 'completed', turn.error)
  assert.deepEqual(turn.items.map((i: any) => i.type), ['activity', 'card', 'card', 'message'])
  assert.deepEqual(turn.items.slice(1, 3).map((i: any) => i.card.data.repositoryId), ['flowx', custom.id])
  assert.equal(turn.items[2].card.data.canInstall, true)
  assert.doesNotMatch(JSON.stringify(turn.items), /private-|file:\/\/|data:image/)
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
  assert.equal((await url(base + '/' + custom.id, { method: 'DELETE' })).status, 200)
  assert.equal((await query('城市天气')).total, 1)
})

test('full access installs a searched market plugin without a prompt and still checks the revision', async t => {
  const repo = repository(defaultRepository.dir)
  const original = defaultRepository.url
  defaultRepository.url = repo.input.url
  t.after(() => { defaultRepository.url = original })
  repo.commit(repo.index)
  const { host: { ctx } } = await hostFor(t, { enabledPlugins })
  const { tools: [search, , call] } = ctx.discovery!.session({ scope: 'manage', approval: 'full-access',
    signal: new AbortController().signal, async approve() { assert.fail('unexpected installation prompt') } })
  const install = { id: 'action:marketplace.requestInstall', args: { repositoryId: 'flowx', name: listing.name } }
  assert.equal((await call.execute(install)).success, false)
  const lookup = () => search.execute({ kind: 'marketplace', query: listing.name })
  assert.equal((await lookup()).success, true)
  repo.commit(JSON.stringify(listing))
  assert.equal((await call.execute(install)).success, false)
  assert.equal((await lookup()).success, true)
  const result = await call.execute(install)
  assert.equal(result.success, true, result.text)
  assert.equal(JSON.parse(result.text).name, listing.name)
  assert.equal((await call.execute(install)).success, false)
})

test('linked chats use the project catalog and approve only a searched, unchanged market plugin', async t => {
  const repo = repository(defaultRepository.dir)
  const original = defaultRepository.url
  defaultRepository.url = repo.input.url
  t.after(() => { defaultRepository.url = original })
  // A listing title which needs redaction must never swallow the trusted review fields.
  const revision = repo.commit(JSON.stringify({ ...listing, title: '测试页面 -----BEGIN PRIVATE KEY-----' }))
  const { host: { ctx }, url, dataDir } = await hostFor(t, { enabledPlugins: null })
  const name = 'channel-fixture'
  const args = { repositoryId: 'flowx', name: listing.name }
  const install = { id: 'action:marketplace.requestInstall', args }
  let approvals = 0
  const readonly = ctx.discovery!.session({ scope: 'read', marketplaceUI: 'approval', signal: new AbortController().signal,
    async approve() { assert.fail('read-only mode must not request installation') },
    present(card) { assert.equal(card.data.canInstall, false) } })
  assert.equal((await readonly.tools[0].execute({ kind: 'marketplace', query: listing.name })).success, true)
  assert.equal((await readonly.tools[1].execute({ id: install.id })).success, false)
  assert.equal((await readonly.tools[2].execute(install)).success, false)
  const denied = ctx.discovery!.session({ scope: 'manage', approval: 'provider', signal: new AbortController().signal,
    async approve() { approvals++; return false } })
  assert.ok(Buffer.byteLength(denied.instructions) <= 650)
  await denied.tools[0].execute({ kind: 'marketplace', query: listing.name })
  const decline = await denied.tools[2].execute(install)
  assert.equal(decline.success, false)
  assert.match(decline.text, /declined/)
  assert.equal((await denied.tools[2].execute(install)).success, false)
  assert.equal(approvals, 1)
  assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
  const results: { success: boolean; text: string }[] = []
  ctx.plugin({ name, inject: ['agents'], apply(api) {
    api.agents.register({ id: name, name, supportsTools: true, modes: [{ id: 'auto', policy: 'auto', name: 'Auto' }],
      async models() { return [] },
      async run(input, sink) {
        const { tools: [search, read, call], instructions } = input.tools!
        assert.match(instructions, /kind=marketplace/)
        assert.match(instructions, /action:marketplace.requestInstall/)
        assert.ok(Buffer.byteLength(instructions) <= 650)
        assert.doesNotMatch(instructions, /test-page/)
        const actions = await actionCatalog(search)
        assert.deepEqual(actions.filter(a => !a.id.startsWith('action:agent.')), await actionCatalog(denied.tools[0]))
        assert.ok(actions.some(a => a.id === 'action:workflow.create'))
        assert.ok(actions.some(a => a.id === 'action:plugin.install'))
        assert.equal((await read.execute({ id: 'node:bash' })).success, true)
        assert.equal((await call.execute({ id: 'action:plugin.install', args })).success, false)
        assert.equal((await call.execute(install)).success, false)
        const listings = await search.execute({ kind: 'marketplace', query: '测试页面' })
        assert.equal(listings.success, true, listings.text)
        assert.doesNotMatch(listings.text, /file:|fingerprint|revision|packages\//)
        results.push(await call.execute(install))
        assert.equal((await call.execute(install)).success, false)
        sink.item({ id: 'answer', type: 'message', text: '完成' })
      },
    })
  } })
  const [project] = (await (await url('/api/agent')).json()).projects
  const route = ctx.agents.prepareChannel({ name: '微信', title: '微信', project: project.id, provider: name })()
  const sent: string[] = []
  const channel = ctx.agents.attachChannel(route, new AbortController().signal, { async send(text) { sent.push(text) } })
  const chat = channel.chat
  const state = async () => (await url('/api/agent/chats/' + chat)).json()
  for (const id of ['changed', 'approved']) {
    sent.length = 0
    const pending = channel.receive({ id, text: '帮我安装测试页面' })
    await waitFor(() => sent.length)
    assert.match(sent[0], /安装市场插件 test-page/)
    assert.match(sent[0], /Flowx 默认市场/)
    assert.match(sent[0], /版本 1/)
    assert.match(sent[0], /仅批准可信来源/)
    assert.doesNotMatch(sent[0], /BEGIN PRIVATE KEY/)
    assert.doesNotMatch(sent[0], /file:|允许此次对话|fingerprint/)
    if (id === 'changed') {
      assert.ok(sent[0].includes(revision.slice(0, 12)))
      repo.commit(JSON.stringify(listing))
    }
    assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
    await channel.receive({ id: id + '-reply', text: '允许此次' })
    await pending
    const turn = (await state()).turns.at(-1)
    assert.equal(turn.status, 'completed', turn.error)
    assert.equal(turn.items[0].card.data.canInstall, true)
    if (id === 'changed') {
      assert.equal(results[0].success, false)
      assert.deepEqual(readdirSync(join(dataDir, 'plugins')), [])
    }
  }
  assert.deepEqual(JSON.parse(results[1].text), { name: listing.name, version: '1', active: true, enabled: true,
    hotReloaded: true, restartRequired: false })
  const session = ctx.discovery!.session({ scope: 'manage', signal: new AbortController().signal,
    async approve() { assert.fail('already installed') } })
  const [search, read, call] = session.tools
  const item = JSON.parse((await search.execute({ kind: 'marketplace', query: listing.name })).text).items[0]
  assert.equal(item.installedActive, true)
  assert.equal((await call.execute(install)).success, false)
  const plugin = await read.execute({ id: 'plugin:' + listing.name })
  assert.equal(JSON.parse(plugin.text).enabled, true)
  assert.equal(JSON.parse(plugin.text).sourceDir, join(dataDir, 'plugin-dev', listing.name))
})

test('marketplace search shares cold reads, aborts locally and distinguishes missing and stale indexes', async () => {
  const saved = new Map<string, unknown>()
  const repositories = ['offline', 'cached', 'cold'].map(id => ({ ...defaultRepository, id }))
  const [offline, cached, cold] = repositories
  const gate = Promise.withResolvers<void>()
  let reads = 0
  const market = new MarketUpdates({
    get: key => saved.get(key), set: (key, value) => saved.set(key, value),
    delete: key => saved.delete(key), entries: () => [...saved],
  }, async repository => {
    reads++
    if (repository !== cold) throw new Error('unreachable remote')
    await gate.promise
    return { repository, revision: 'new', source: 'git', plugins: [{ name: 'weather', dir: 'weather', description: '' }] }
  }, () => {})
  market.remember({ repository: cached, revision: 'old', source: 'git',
    plugins: [{ name: 'older', dir: 'older', description: 'weather' }] })
  const signal = new AbortController().signal
  market.check(repositories, signal)
  const controller = new AbortController()
  const cancelled = market.search(() => repositories, 'weather', controller.signal)
  const result = market.search(() => repositories, 'WEATHER', signal)
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  gate.resolve()
  const page = await result
  assert.equal(reads, 3)
  assert.equal(page.markets, 3)
  assert.equal(page.unavailable, 1)
  assert.equal(page.stale, 1)
  assert.deepEqual(page.matches.map(m => m.repositoryId), [cold.id, cached.id])
  assert.equal(market.summary(new Map(), repositories).failed.includes(offline.id), true)
})
