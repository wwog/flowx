import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { device, type GitHub } from '../packages/app-github/src/index.ts'
import { defaultRepository } from '../packages/marketplace/src/catalog.ts'
import { delisting } from '../packages/marketplace/src/delisting.ts'
import { HttpError } from '../packages/server/src/index.ts'
import { review, type Submission } from '../packages/marketplace/src/github.ts'
import { blobId, inspectFiles, publication, submissionCopy } from '../packages/marketplace/src/publication.ts'
import { expectFields, expectLength } from './assertions.ts'
import { BASE_ENABLED, expectStatus, hostFor } from './host-helpers.ts'
import { makeTempDir, sleep, waitFor } from './helpers.ts'

const github = '/api/apps/github/'
const base = '/api/marketplace/submissions'
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const indexPath = 'index.jsonl'
const listing = 'listings/demo.json'
const manifest = { version: '1.0.0', name: 'demo', entry: './index.mjs' }
const fields = { title: '测试', description: '简介', types: ['页面'], notes: '首次发布', image: '' }
const auth = { access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 28800, scope: 'public_repo' }
const repo = '/repos/wwog/flowx-marketplace'

function fixture() {
  const dir = makeTempDir('submission-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString().trim()
  git('init', '-q', '-b', 'main')
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Flowx', '-c', 'user.email=test@example.com', 'commit', '-qm', 'market')
    return git('rev-parse', 'HEAD')
  }
  writeFileSync(join(dir, indexPath), '')
  const sha = commit()
  return { dir, sha, commit }
}

function mockProvider(t: TestContext, rest: (path: string, method: string, body: any) => Response | Promise<Response>, account = { id: 123, login: 'author' }) {
  const local = fetch
  t.mock.method(globalThis, 'fetch', (path: string, init: RequestInit = {}) => {
    if (path.startsWith('http://127.0.0.1')) return local(path, init)
    const target = new URL(path)
    assert.equal(init.redirect, 'error')
    if (target.origin === 'https://github.com') {
      const params = init.body as URLSearchParams
      assert.equal(params.get('client_id'), device.clientId)
      assert.equal(params.has('client_secret'), false)
      if (target.pathname === '/login/device/code') {
        assert.equal(params.get('scope'), 'public_repo')
        return Response.json({ user_code: '1234-ABCD', device_code: 'private-device', interval: 1,
          verification_uri: 'https://github.com/login/device', expires_in: 90 })
      }
      assert.equal(target.pathname, '/login/oauth/access_token')
      return Response.json(auth)
    }
    assert.equal(target.origin, 'https://api.github.com')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer private-access')
    if (target.pathname === '/user') return Response.json(account)
    return rest(target.pathname, init.method || 'GET', init.body && JSON.parse(String(init.body)))
  })
}

test('desktop device login opens the verified GitHub URL once and handles launch failures', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-github'] })
  mockProvider(t, () => { throw new Error('unexpected GitHub API call') })
  const launches: string[] = []
  t.mock.method(childProcess, 'execFile', (_file: string, args: string[], _options: unknown, done: (err?: Error) => void) => {
    launches.push(args.at(-1)!)
    done(launches.length === 1 ? new Error('browser failed') : undefined)
  })
  const connect = () => h.url(github + 'connect', { ...post, body: { openBrowser: true, url: 'https://ignored.invalid' } })
  await expectStatus(connect(), 503)
  const { ticket, userCode, url } = await (await connect()).json()
  assert.equal(userCode, '1234-ABCD')
  assert.equal(url, undefined)
  assert.deepEqual(launches, Array(2).fill('https://github.com/login/device'))
  const result = await h.url(github + 'authorization', { ...post, body: { ticket, cancel: true } })
  assert.equal((await result.json()).status, 'cancelled')
})

test('device OAuth, immutable preview, interrupted PR, revisions, reviews, merge and subsequent upgrade', async t => {
  const repository = fixture()
  const original = defaultRepository.url
  defaultRepository.url = pathToFileURL(repository.dir).href
  t.after(() => { defaultRepository.url = original })
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-github', 'flowx-marketplace'] })
  const source = join(h.dataDir, 'plugin-dev/demo')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest))
  writeFileSync(join(source, 'index.mjs'), 'throw new Error("must not execute")')
  let forked = false, head = '', branch = '', tree = '', count = 0, creates = 0
  let merged = false, changes = false, conflict = false, lost = true
  let files: any[] = []
  const account = { id: 123, login: 'author' }
  let published: any[] = []
  const index = Buffer.from('stale generated listing')
  const pull = () => ({ number: 8 + creates, user: { id: 123 }, head: { ref: branch, sha: head, repo: { owner: { id: 123 } } },
    state: merged ? 'closed' : 'open', merged, mergeable: !conflict, base: { repo: { full_name: 'wwog/flowx-marketplace' }, ref: 'main' } })
  const missing = () => new Response('', { status: 404 })
  const writes: string[] = []
  let onUpdate: (() => Promise<unknown>) | undefined
  mockProvider(t, (path, method, body) => {
    if (method !== 'GET') writes.push(path)
    const ok = Response.json.bind(Response)
    if (path === repo + '/git/ref/heads/main') return ok({ object: { sha: 'base' } })
    if (path === repo + '/commits/main') return ok({ sha: 'base', commit: { tree: { sha: 'root' } } })
    if (path === repo + '/git/trees/root') return ok({ sha: 'root', tree: [
      { path: indexPath, mode: '100644', sha: 'aggregate-must-not-be-read', size: 5000 },
      ...(index.length ? [{ path: listing, mode: '100644', sha: blobId(index), size: index.length }] : []),
      ...published.map(f => ({ ...f, sha: blobId(Buffer.from(f.content)), size: Buffer.byteLength(f.content) })),
    ] })
    if (path === repo + '/git/blobs/' + blobId(index)) assert.fail('Do not read generated listings')
    const original = published.find(f => path === repo + '/git/blobs/' + blobId(Buffer.from(f.content)))
    if (original) return ok({ content: Buffer.from(original.content).toString('base64') })
    if (path === repo + '/pulls' && method === 'GET') return ok(creates && branch ? [pull()] : [])
    if (path === repo + '/forks') { forked = true; return ok({ owner: { id: 123 }, name: 'flowx-marketplace' }) }
    const own = '/repos/author/flowx-marketplace'
    if (path === own) return forked ? ok({ owner: { id: 123 }, parent: { full_name: 'wwog/flowx-marketplace' } }) : missing()
    if (path === own + '/git/ref/heads/main') return ok({})
    if (path.startsWith(own + '/git/ref/heads/marketplace/')) return head ? ok({ object: { sha: head } }) : missing()
    if (path === own + '/git/trees') {
      assert.equal(body.base_tree, 'root')
      files = body.tree
      assert.ok(files.every(f => f.path.startsWith('demo/')))
      return ok({ sha: blobId(Buffer.from(JSON.stringify(files))) })
    }
    if (path === own + '/git/commits/' + head) return ok({ tree: { sha: tree } })
    if (path === own + '/git/commits') { tree = body.tree; return ok({ sha: 'commit' + ++count }) }
    if (path === own + '/git/refs') {
      head = body.sha
      branch = body.ref.slice('refs/heads/'.length)
      assert.match(branch, /^marketplace\/demo-/)
      return ok({})
    }
    if (path === own + '/git/refs/heads/' + branch) {
      assert.equal(method, 'PATCH')
      assert.equal(body.force, false)
      head = body.sha
      return ok({})
    }
    if (path === repo + '/pulls') {
      assert.equal(body.head, 'author:' + branch)
      expectFields(body, { base: 'main', maintainer_can_modify: false })
      creates++
      if (lost) { lost = false; throw new Error('Lost response') }
      return ok(pull())
    }
    if (path === repo + '/pulls/9') {
      if (method === 'PATCH' && onUpdate) return onUpdate().then(() => ok(pull()))
      return ok(pull())
    }
    if (path.endsWith('/reviews')) return ok(changes ? [{ state: 'CHANGES_REQUESTED', body: '调整说明', user: { id: 2, login: 'reviewer' } }] : [])
    if (path.endsWith('/check-runs')) return ok({ check_runs: [{ status: 'completed', conclusion: 'success' }] })
    throw new Error('Unexpected remote request ' + path)
  }, account)
  const request = async (path: string, body?: object, expected = 200) => {
    const res = await h.url(path, body ? { ...post, body } : {})
    const result = await res.json()
    assert.equal(res.status, expected, JSON.stringify(result))
    assert.ok(!JSON.stringify(result).includes('private-'))
    return result
  }
  const input = { ...fields, source: 'dev:demo', platforms: ['macos-arm64', 'linux-x64'] }
  const info = await request(base + '/inspect', { source: 'folder', files: [
    { path: 'plugin.json', contentBase64: Buffer.from(JSON.stringify({ ...manifest, description: '源码简介',
      marketplace: { title: '源码标题', types: ['源码分类'], image: 'media/logo.png', owner: 'ignored', maintainers: [777] },
    })).toString('base64') },
    { path: 'index.mjs', contentBase64: 'Cg==' }, { path: 'media/logo.png', contentBase64: 'eA==' },
  ] })
  expectFields(info, { title: '源码标题', description: '源码简介', image: 'media/logo.png' })
  assert.deepEqual(info.types, ['源码分类'])
  assert.equal(info.owner, undefined)
  await request(base + '/draft', { ...input, platforms: ['invalid'] }, 400)
  await expectStatus(h.url(base + '/draft', { method: 'POST', body: input }), 403)
  await request(base + '/draft', input)
  assert.deepEqual((await request(base)).drafts[0].fields.platforms, input.platforms)
  await request(base + '/preview', input, 401)
  const connected = async () => (await request('/api/marketplace/updates')).githubConnected
  assert.equal(await connected(), false)
  const first = await request(github + 'connect', { scope: 'repo' })
  const code = await request(github + 'connect', {})
  assert.equal(code.userCode, '1234-ABCD')
  assert.equal((await request(github + 'authorization', first)).status, 'invalid')
  await sleep(1150)
  assert.equal((await request(github + 'authorization', code)).status, 'connected')
  assert.equal(await connected(), true)
  assert.equal((await request(base)).account, 'author')
  const service = h.ctx.get<GitHub>('github')!
  assert.equal((await service.session(AbortSignal.timeout(1000))).id, 123)
  const preview = () => request(base + '/preview', input)
  const submit = async (status = 200) => request(base + '/submit', { ...input, confirm: true, ticket: (await preview()).ticket }, status)
  const draft = await preview()
  assert.deepEqual(draft.entry.platforms, input.platforms)
  const submitted = await request(base + '/file', { ...input, path: 'plugin.json', ticket: draft.ticket })
  assert.deepEqual(JSON.parse(submitted.current), { ...manifest, description: fields.description,
    platforms: input.platforms, marketplace: { title: fields.title, types: fields.types, maintainers: [123], owner: 'author' } })
  assert.equal(draft.size, Buffer.byteLength(submitted.current) + readFileSync(join(source, 'index.mjs')).length)
  await request(base + '/submit', { ...input, title: '改名', confirm: true, ticket: draft.ticket }, 409)
  assert.equal(readFileSync(join(source, 'plugin.json'), 'utf8'), JSON.stringify(manifest))
  await request(base + '/submit', { ...input, platforms: ['windows'], confirm: true, ticket: draft.ticket }, 409)
  assert.deepEqual(draft.entry.maintainers, [123])
  assert.equal(draft.entry.owner, 'author')
  assert.ok(draft.changes.every((f: any) => f.action === '新增'))
  const file = { ...input, ticket: draft.ticket, path: 'index.mjs' }
  assert.match((await request(base + '/file', file)).current, /must not execute/)
  await request(base + '/file', { ...file, path: '../index.mjs' }, 400)
  writeFileSync(join(source, 'index.mjs'), 'export function apply() {}')
  await request(base + '/submit', { ...input, confirm: true, ticket: draft.ticket }, 409)
  expectLength(writes, 0)
  await submit(502)
  assert.equal((await request(base)).drafts[0].fields.title, input.title)
  const row = async () => (await request(base)).records[0]
  assert.equal((await row()).status, 'failed')
  assert.equal((await submit()).number, 9)
  assert.deepEqual((await request(base)).drafts, [])
  assert.equal(files.find(f => f.path === 'demo/plugin.json').content, submitted.current)
  assert.equal(creates, 1)
  assert.equal(count, 1)
  const refresh = async () => { await request(base + '/refresh', {}); return row() }
  assert.equal((await refresh()).status, 'review')
  conflict = true
  assert.equal((await refresh()).status, 'conflict')
  conflict = false
  changes = true
  assert.match((await refresh()).detail, /调整说明/)
  writeFileSync(join(source, 'README.md'), 'demo')
  await request(base + '/draft', input)
  onUpdate = () => request(base + '/draft', { ...input, title: '另一窗口的新草稿' })
  assert.equal((await submit()).number, 9)
  assert.equal((await request(base)).drafts[0]?.fields.title, '另一窗口的新草稿')
  assert.equal(count, 2)
  assert.equal(creates, 1)
  merged = true
  published = files
  writeFileSync(join(repository.dir, indexPath), JSON.stringify(draft.entry) + '\n')
  repository.commit()
  assert.equal((await refresh()).status, 'merged')
  await waitFor(async () => !(await request('/api/marketplace/updates')).checking, 'market sync')
  assert.equal((await refresh()).status, 'published')
  await request(base + '/preview', input, 400)
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ ...manifest, version: '1.1.0', platforms: ['macos'] }))
  const portable = await request(base + '/preview', { ...input, platforms: [] })
  assert.equal(portable.entry.platforms, undefined)
  const portableFile = await request(base + '/file', { ...input, platforms: [], path: 'plugin.json', ticket: portable.ticket })
  assert.equal(JSON.parse(portableFile.current).platforms, undefined)
  const upgrade = await preview()
  assert.equal(upgrade.previous, '1.0.0')
  assert.equal(upgrade.changes.find((f: any) => f.path === 'plugin.json').action, '修改')
  const approved = { ...input, confirm: true, ticket: upgrade.ticket }
  const beforeUpgrade = writes.length
  account.id = 456
  await request(base + '/submit', approved, 409)
  account.id = 123
  const remoteManifest = published.find(f => f.path === 'demo/plugin.json')
  const forgedOwner = JSON.parse(remoteManifest.content)
  forgedOwner.marketplace.maintainers = [456]
  remoteManifest.content = JSON.stringify(forgedOwner)
  const forged = { ...approved, author: 456, maintainers: [123], previous: '' }
  assert.equal((await request(base + '/preview', forged, 403)).error.code, 'PLUGIN_AUTHOR_MISMATCH')
  await request(base + '/submit', forged, 403)
  remoteManifest.content = submitted.current
  published.push({ path: 'demo/extra', content: 'keep', mode: '100644' })
  await request(base + '/submit', approved, 400)
  published.pop()
  assert.equal(writes.length, beforeUpgrade)
  const firstBranch = branch
  branch = head = ''
  merged = false
  writeFileSync(join(source, 'more.mjs'), 'export const updated = true')
  assert.equal((await submit()).number, 10)
  assert.equal((await request(base)).drafts[0]?.fields.title, '另一窗口的新草稿')
  assert.notEqual(branch, firstBranch)
  assert.deepEqual(files.map(f => f.path), ['demo/more.mjs', 'demo/plugin.json'])
  assert.ok(files.every(f => f.sha !== null))
  const updated = JSON.parse(files[1].content)
  assert.deepEqual(updated.marketplace.maintainers, [123])
  assert.equal(updated.marketplace.owner, 'author')
  assert.equal(updated.version, '1.1.0')
  await request(github + 'disconnect', {})
  assert.equal(await connected(), false)
  expectLength((await request(base)).records, 0)
  await assert.rejects(service.session(AbortSignal.timeout(1000)), /连接 GitHub/)
})

test('the submitted manifest preserves the approved banner and cannot claim an identity from local source', () => {
  const local = { ...manifest, version: '2', marketplace: { owner: 'spoof', maintainers: [1234], banner: 'forged' } }
  const snapshot = inspectFiles([
    { path: 'plugin.json', data: Buffer.from(JSON.stringify(local)) },
    { path: 'index.mjs', data: Buffer.from('export function apply() {}') },
    { path: 'icon.png', data: Buffer.from('image') },
  ], [])
  const before = JSON.stringify({ name: 'demo', dir: 'demo', version: '1', banner: 'approved', maintainers: [123] })
  const { entry } = publication(before, 123, snapshot, { ...fields, image: 'icon.png' }, 'author')
  const copy = submissionCopy(snapshot, entry)
  const raw = JSON.parse(copy.files[0].data.toString())
  assert.deepEqual(raw.marketplace, { title: fields.title, types: fields.types, image: 'icon.png',
    owner: 'author', maintainers: [123], banner: 'approved' })
  expectFields(raw, { description: fields.description, notes: undefined })
  assert.equal(entry.image, 'demo/icon.png')
  assert.deepEqual(JSON.parse(snapshot.files[0].data.toString()), local)
  assert.throws(() => submissionCopy({ ...snapshot, size: 32 * 1024 * 1024 }, entry), /32 MiB/)
})

test('a lost PR response can be recovered after merge from the pull list', async () => {
  const row: Submission = {
    id: 'lost', author: 123, name: 'demo', version: '1.0.0', fields, source: 'dev:demo',
    branch: 'marketplace/demo-lost', head: 'commit', created: 1, updated: 1, status: 'failed', detail: '',
  }
  await review({ id: 123, login: 'author', async request(path) {
    assert.match(path, /pulls\?state=all&base=main&head=author%3Amarketplace%2Fdemo-lost$/)
    return [{
      number: 23, user: { id: 123 }, base: { ref: 'main', repo: { full_name: 'wwog/flowx-marketplace' } },
      head: { ref: row.branch, sha: row.head, repo: null }, state: 'closed', merged_at: '2026-12-26T12:00:00Z',
    }]
  } }, row)
  expectFields(row, { status: 'merged', number: 23 })
})

test('only the unique original submitter can upgrade, even if a PR rewrites ownership or a version alias', () => {
  const snapshot = inspectFiles([
    { path: 'plugin.json', data: Buffer.from(JSON.stringify(manifest)) },
    { path: 'index.mjs', data: Buffer.from('export function apply() {}') },
  ], [])
  const first = publication('', 123, snapshot, fields, 'author')
  const renamed = publication(first.index, 123, { ...snapshot, version: '2.0' }, fields, 'renamed')
  assert.equal(renamed.entry.owner, 'renamed')
  assert.deepEqual(renamed.entry.maintainers, [123])
  for (const maintainers of [undefined, [456], [123, 456], [456, 123]]) {
    const index = JSON.stringify({ ...first.entry, maintainers })
    assert.throws(() => publication(index, 123, { ...snapshot, version: '2.0' }, fields, 'author'), /原投稿人/)
  }
  for (const version of ['0.9', '1.0.0-beta.1', '1.0', 'v1.0.0+build']) {
    assert.throws(() => publication(first.index, 123, { ...snapshot, version }, fields, 'author'), /高于市场版本/)
  }
  const alias = JSON.stringify({ ...first.entry, name: 'neighbor', dir: 'demo/subdir' })
  assert.throws(() => publication(alias, 123, snapshot, fields, 'author'), /同名插件或目录/)
  assert.throws(() => publication(first.index, 123, { ...snapshot, name: 'Demo' }, fields, 'author'), /同名插件或目录/)
})

test('GitHub refresh rejects scope expansion and account swaps and never sends a client secret', async t => {
  let scope = 'repo', id = 123
  const current = {
    ...auth, method: 'oauth' as const, label: '@author', issuer: device.issuer, clientId: device.clientId, redirectUri: '',
    resourceIds: ['123'], expiresAt: 0, refreshToken: 'rotate', accessToken: 'old',
  }
  let profiles = 0
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      assert.deepEqual(Object.fromEntries(init.body as URLSearchParams), {
        client_id: device.clientId, refresh_token: 'rotate', grant_type: 'refresh_token',
      })
      return Response.json({ ...auth, scope })
    }
    assert.equal(url, 'https://api.github.com/user')
    profiles++
    return Response.json({ id, login: 'author' })
  })
  await assert.rejects(device.refresh(current), /public_repo/)
  assert.equal(profiles, 0)
  scope = 'public_repo'
  id = 124
  await assert.rejects(device.refresh(current), /重新连接/)
  id = 123
  const next = await device.refresh(current)
  expectFields(next, { accessToken: auth.access_token, refreshToken: auth.refresh_token })
  assert.deepEqual(next.resourceIds, ['123'])
})

test('public delisting reasons reject unquoted credentials before preparing the PR', async () => {
  const index = JSON.stringify({ ...manifest, dir: 'demo', maintainers: [123] })
  const input = { name: manifest.name, version: manifest.version, category: '停止维护' }
  for (const value of ['api_key=exampleTestingValue123', 'Authorization: Bearer exampleTestingValue123', 'refresh_token: exampleTestingValue123']) {
    const reason = '服务即将下线，请尽快迁移。' + value
    await assert.rejects(delisting(index, 123, { ...input, reason }, [], async () => Buffer.alloc(0)), /凭据/)
  }
})

test('delisting is a reviewed PR by the original author, independent of local history and installation', async t => {
  const repository = fixture()
  const reason = '依赖服务即将停止运营，现有用户可迁移到离线版。'
  const input = { name: 'demo', version: '1.0.0', category: '停止维护', reason }
  const entry = { ...manifest, title: '示例', dir: 'demo', maintainers: [123] }
  const other = JSON.stringify({ name: 'other', version: '1', dir: 'other', maintainers: [456] }) + '\n'
  const index = JSON.stringify(entry) + '\n' + other
  writeFileSync(join(repository.dir, indexPath), index)
  let revision = repository.commit()
  const original = defaultRepository.url
  defaultRepository.url = pathToFileURL(repository.dir).href
  t.after(() => { defaultRepository.url = original })
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-github', 'flowx-marketplace'] })
  const provider = h.ctx.get<GitHub>('github')!
  const slug = repo.slice(1)
  const fork = 'repos/author/flowx-marketplace'
  let id = 123, head = '', branch = '', merged = false, closed = false, count = 0
  let remotePull = false
  const writes: string[] = []
  let files: any[] = []
  const remote = (maintainers = [123]) => JSON.stringify({ ...manifest, marketplace: { title: '示例', owner: 'author', maintainers } })
  let text = remote()
  const blob = (path: string, content: string) => ({ path, sha: blobId(Buffer.from(content)), size: Buffer.byteLength(content), mode: '100644' })
  const pull = () => ({ number: 13, user: { id }, head: { ref: branch, sha: head, repo: { owner: { id } } },
    state: merged || closed ? 'closed' : 'open', merged, base: { ref: 'main', repo: { full_name: slug.slice(6) } } })
  t.mock.method(provider, 'session', async () => ({
    id, login: 'author', async request(path: string, body?: any) {
      if (body) writes.push(path)
      if (path === 'user') return { id, login: 'author' }
      if (path.startsWith(slug + '/commits/main')) return { sha: revision, commit: { tree: { sha: 'base' } } }
      if (path === slug + '/git/ref/heads/main') return { object: { sha: revision } }
      if (path.startsWith(slug + '/git/trees/base')) return { tree: [
        blob(listing, index.split('\n')[0] + '\n'), { path: 'demo', mode: '040000', sha: 'a'.repeat(40) },
        blob('demo/plugin.json', text), blob('demo/lib/file.js', 'x'), blob('other/lib.js', 'y'),
      ] }
      for (const source of [index.split('\n')[0] + '\n', text]) {
        if (path === slug + '/git/blobs/' + blobId(Buffer.from(source))) return { content: Buffer.from(source).toString('base64') }
      }
      if (path === fork) return { owner: { id }, parent: { full_name: slug.slice(6) } }
      if (path === fork + '/git/ref/heads/main') return {}
      if (path.startsWith(fork + '/git/ref/heads/marketplace/')) return head ? { object: { sha: head } } : undefined
      if (path === fork + '/git/trees') { files = body.tree; return { sha: 'proposed' } }
      if (path === fork + '/git/commits/' + head) return { tree: { sha: 'old' } }
      if (path === fork + '/git/commits') return { sha: 'commit' + ++count }
      if (path === fork + '/git/refs') {
        branch = body.ref.slice('refs/heads/'.length)
        assert.match(branch, /^marketplace\/demo-/)
        head = body.sha
        return {}
      }
      if (path === fork + '/git/refs/heads/' + branch) { head = body.sha; return {} }
      if (path.startsWith(slug + '/pulls?')) return remotePull ? [pull()] : []
      if (path === slug + '/pulls' || path === slug + '/pulls/13') {
        if (body?.title.startsWith('更新插件')) throw new HttpError(422, 'GITHUB_ERROR', '创建 PR 失败')
        if (body) { assert.match(body.title, /下架插件/); assert.match(body.body, /停止运营/) }
        return pull()
      }
      if (path.includes('/reviews?')) return []
      if (path.includes('/check-runs?')) return { check_runs: [] }
      throw new Error('unexpected GitHub call ' + path)
    },
  }))
  const api = async (action = '', data?: object, status = 200) => {
    const response = await h.url(base + action, data ? { ...post, body: data } : {})
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  await waitFor(async () => !(await h.json('/api/marketplace/updates')).checking, 'initial catalog')
  assert.deepEqual((await api()).owned, [{ name: 'demo', title: '示例', version: '1.0.0' }])
  const preview = () => api('/delist-preview', input)
  const submit = (ticket: string, expected = 200) => api('/delist-submit', { ...input, ticket, confirm: true }, expected)
  await expectStatus(h.url(base + '/delist-preview', { method: 'POST', body: input }), 403)
  id = 456
  assert.equal((await api()).owned[0].name, 'other')
  await api('/delist-preview', { ...input, author: 123, maintainers: [456] }, 403)
  id = 123
  for (const invalid of [{ reason: '不要了' }, { reason: '删'.repeat(20) }, { reason: '详细原因'.repeat(130) },
    { category: '无效' }, { version: '0.9' }, { name: '../other' }, { name: 'missing' }]) {
    await api('/delist-preview', { ...input, ...invalid }, 400)
  }
  const plan = await preview()
  expectLength(plan.changes, 2)
  assert.equal(plan.archive, '.delisted/demo.json')
  await api('/delist-submit', { ...input, ticket: plan.ticket, reason: reason + '变化', confirm: true }, 409)
  await api('/delist-submit', { ...input, ticket: plan.ticket }, 400)
  const stale = await preview()
  revision = 'new-base'
  await submit(stale.ticket, 409)
  text = remote([456])
  await submit(stale.ticket, 403)
  text = remote()
  expectLength(writes, 0)
  // A failed upgrade must not lock out an urgent delisting. A lost PR response still counts.
  const source = join(h.dataDir, 'plugin-dev/demo')
  mkdirSync(join(source, 'lib'), { recursive: true })
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ ...manifest, version: '1.1.0' }))
  writeFileSync(join(source, 'index.mjs'), 'export function apply() {}')
  writeFileSync(join(source, 'lib/file.js'), 'x')
  const upgrade = { ...fields, source: 'dev:demo' }
  const upgradePlan = await api('/preview', upgrade)
  await api('/submit', { ...upgrade, ticket: upgradePlan.ticket, confirm: true }, 422)
  const failedBranch = branch
  const retry = await preview()
  remotePull = true
  const beforeSwitch = writes.length
  await submit(retry.ticket, 409)
  assert.equal(writes.length, beforeSwitch)
  assert.equal((await api()).records[0].status, 'failed')
  remotePull = false
  head = ''
  writes.length = count = 0
  const ticket = (await preview()).ticket
  assert.equal((await submit(ticket)).number, 13)
  assert.notEqual(branch, failedBranch)
  assert.equal((await api()).records.find((r: Submission) => r.branch === failedBranch).status, 'closed')
  await submit(ticket, 409)
  assert.deepEqual(files.map(f => f.path), ['.delisted/demo.json', 'demo/plugin.json', 'demo/lib/file.js'])
  assert.equal(files[1].sha, null)
  assert.equal(files[2].sha, null)
  assert.deepEqual(JSON.parse(files[0].content), { ...input, author: 123, tree: 'a'.repeat(40) })
  expectLength((await api()).owned, 1)
  const refresh = async () => { await api('/refresh', {}); return (await api()).records[0] }
  assert.equal((await refresh()).status, 'review')
  input.reason += '请在月底前完成迁移。'
  assert.equal((await submit((await preview()).ticket)).number, 13)
  assert.equal(count, 2)
  assert.equal(writes.filter(p => p === slug + '/pulls').length, 1)
  assert.ok(writes.every(p => p.startsWith(fork + '/') || p.startsWith(slug + '/pulls')))
  closed = true
  assert.equal((await refresh()).status, 'closed')
  expectLength((await api()).owned, 1)
  closed = false
  head = ''
  await submit((await preview()).ticket)
  merged = true
  writeFileSync(join(repository.dir, indexPath), other)
  repository.commit()
  assert.equal((await refresh()).status, 'merged')
  await waitFor(async () => !(await h.json('/api/marketplace/updates')).checking, 'market sync')
  assert.equal((await refresh()).status, 'delisted')
  assert.deepEqual((await api()).owned, [])
})
