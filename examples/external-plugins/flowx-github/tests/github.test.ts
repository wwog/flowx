import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { z } from '@flowx/sdk'
import { apply, repositoryName } from '../index.mjs'
import { apply as client } from '../client.js'

const repo = 'org/project'
const url = 'https://github.com/' + repo
const info = {
  full_name: repo, description: 'A project', language: 'TypeScript', default_branch: 'main', private: false,
  archived: false, stargazers_count: 3, forks_count: 2, open_issues_count: 5, pushed_at: '2026-01-10T00:00:00Z',
}
const issue = {
  html_url: url + '/issues/1', title: 'Example', body: 'a'.repeat(2000), number: 1, state: 'open',
  user: { login: 'dev' }, labels: [{ name: 'bug' }], created_at: info.pushed_at, updated_at: info.pushed_at,
}
const release = { html_url: url + '/releases/v1', tag_name: 'v1', prerelease: false, published_at: info.pushed_at }
const signal = new AbortController().signal

function setup(storage = new Map()) {
  const nodes = new Map(), routes = new Map()
  class HttpError extends Error {
    status: number
    constructor(status: number, _: string, message: string) { super(message); this.status = status }
  }
  apply({
    storage, nodes: { z, register(node: any) { nodes.set(node.name, node) } },
    server: { HttpError, route(method: string, path: string, handler: Function) { routes.set(method + path, handler) } },
  })
  return {
    async run(name: string, args: object = {}) {
      const node = nodes.get('github.' + name)
      assert.equal(node.effect, 'idempotent')
      return node.output.parse(await node.execute(node.input.parse({ repo, ...args }), { signal }))
    },
    call(method: string, path: string, body?: unknown) {
      const target = new URL(path, 'http://localhost/api/github/')
      return routes.get(method + target.pathname)({ query: target.searchParams, body, signal })
    },
  }
}

test('GitHub queries validate targets, filter PRs and drafts and preserve branch information', async t => {
  const { run } = setup()
  assert.equal(repositoryName(url + '.git/'), repo)
  for (const name of ['foo', 'a/..', 'https://other.test/a/b', 'a/b#p', 'a/b/issues', 'a%2Fb/c']) {
    assert.throws(() => repositoryName(name))
  }
  const requests: URL[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    const target = new URL(path)
    requests.push(target)
    if (target.pathname.endsWith('/issues')) return Response.json([{ ...issue, pull_request: {} }, issue])
    if (target.pathname.endsWith('/pulls')) return Response.json([
      { ...issue, head: { ref: 'topic' }, base: { ref: 'main' }, merged_at: issue.updated_at, state: 'closed' },
    ])
    if (target.pathname.endsWith('/releases')) return Response.json([
      { ...release, draft: true }, { ...release, tag_name: 'rc', prerelease: true }, release,
    ])
    return Response.json(info)
  })
  assert.equal((await run('repository', { repo: url })).stars, 3)
  const issues = await run('issues')
  assert.equal(issues.count, 1)
  assert.deepEqual(issues.items[0].labels, ['bug'])
  assert.equal(issues.items[0].body.length, 1500)
  const pulls = await run('pulls', { state: 'closed', limit: 2 })
  assert.equal(pulls.items[0].merged, true)
  assert.equal(pulls.items[0].head, 'topic')
  assert.equal(requests[2]!.searchParams.get('state'), 'closed')
  assert.equal(requests[2]!.searchParams.get('per_page'), '2')
  assert.equal((await run('releases')).count, 2)
  const stable = await run('releases', { stableOnly: true })
  assert.equal(stable.count, 1)
  assert.equal(stable.items[0].tag, 'v1')
  await assert.rejects(run('issues', { limit: 51 }))
  await assert.rejects(run('repository', { repo: 'org/project?foo' }))
  assert.equal(requests.length, 5)
  assert.ok(requests.every(req => req.origin === 'https://api.github.com'))
})

test('watch list persists locally, token stays on host and rate limits are retryable', async t => {
  const saved = process.env.FLOWX_GITHUB_TOKEN
  t.after(() => {
    if (saved === undefined) delete process.env.FLOWX_GITHUB_TOKEN
    else process.env.FLOWX_GITHUB_TOKEN = saved
  })
  process.env.FLOWX_GITHUB_TOKEN = 'fixture-token'
  let limited = false, auth = ''
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    auth = new Headers(init.headers).get('Authorization') || ''
    return limited ? new Response('', { status: 403, headers: { 'X-RateLimit-Remaining': '0' } }) : Response.json(info)
  })
  const store = new Map()
  const { call, run } = setup(store)
  const added = await call('POST', 'repositories', { repo })
  assert.equal(auth, 'Bearer fixture-token')
  assert.ok(!JSON.stringify(added).includes('fixture-token'))
  await call('POST', 'repositories', { repo: url })
  assert.deepEqual(await setup(store).call('GET', 'repositories'), { repos: [repo], authenticated: true })
  assert.deepEqual(await call('DELETE', 'repositories?repo=' + repo), { repos: [] })
  limited = true
  await assert.rejects(run('repository'), { kind: 'transient', status: 403 })
  await assert.rejects(call('POST', 'repositories', { repo }), /额度/)
  assert.deepEqual((await call('GET', 'repositories')).repos, [])
})

test('GitHub page follows a repository, searches issues, switches tabs and removes the local entry', async t => {
  const { window } = new JSDOM('<aside></aside>')
  const { document } = window
  Object.assign(globalThis, { document })
  const sidebar = document.querySelector('aside')!
  let mount: any
  client({ shell: { registerPage({ id }: any, view: any) { assert.equal(id, 'github'); mount = view } } })
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (init.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), { repo })
      return Response.json({ repos: [repo], data: { repo, url, stars: 3, forks: 2 } })
    }
    if (path.includes('/issues?')) return Response.json({ items: [{ ...issue, url: issue.html_url, labels: ['bug'] }] })
    if (path.includes('/releases?')) return Response.json({ items: [{ title: 'Release', tag: 'v1', url: release.html_url }] })
    return Response.json({ repos: [] })
  })
  const page = mount({ sidebar, closeSidebar() {} })
  t.after(() => { page.dispose(); window.close(); Reflect.deleteProperty(globalThis, 'document') })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const get = (selector: string) => page.node.querySelector(selector)
  await tick()
  sidebar.querySelector('input')!.value = repo
  sidebar.querySelector('form')!.requestSubmit()
  await tick()
  assert.equal(get('h1').textContent, repo)
  assert.equal(get('article a').textContent, 'Example')
  get('input').value = 'unrelated'
  get('input').dispatchEvent(new window.Event('input'))
  assert.equal(get('article'), null)
  get('[value=releases]').click()
  await tick()
  assert.equal(get('article a').textContent, 'Release')
  assert.equal(get('select').hidden, true)
  get('[data-remove]').click()
  await tick()
  assert.equal(get('article'), null)
  assert.equal(sidebar.querySelector('nav button'), null)
})
