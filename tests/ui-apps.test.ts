/// <reference lib="dom" />
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { moduleUrl, setupClient, withoutMapGroupBy } from './dom.ts'

function appsClient(t: TestContext) {
  const start = setupClient(t)
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  return start
}

const flush = () => new Promise(resolve => setImmediate(resolve))
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!

test('GitHub uses the current official SVG in the Apps list and account sidebar', async t => {
  const start = appsClient(t)
  const icon = '/api/apps/github/icon'
  const svg = readFileSync(new URL('../packages/app-github/src/icon.svg', import.meta.url))
  const src = icon + '?v=' + hash('sha256', svg).slice(0, 8)
  t.mock.method(globalThis, 'fetch', async () => Response.json([{
    id: 'github', name: 'GitHub', category: '开发工具', icon, status: 'connected', view: 'github', label: '@demo',
  }]))
  await start(['flowx-app-github', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  assert.equal(find('.fx-apps-row img').getAttribute('src'), src)
  assert.equal(find('.fx-apps-account img').getAttribute('src'), src)
})

test('Apps keeps only the selected account detail even when the renderer leaves its node mounted', async t => {
  const start = appsClient(t)
  const github = { id: 'github', name: 'GitHub', category: '开发工具', icon: '/api/apps/github/icon',
    status: 'connected', view: 'github', label: '@demo' }
  const weixin = { id: 'weixin', name: '微信', category: '即时通讯', icon: '/api/apps/weixin/icon',
    status: 'connected', view: 'weixin', projects: [] }
  t.mock.method(globalThis, 'fetch', async () => Response.json([github, weixin]))
  await start(['flowx-app-github', 'flowx-app-weixin', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  const headings = () => [...document.querySelectorAll('.fx-apps h1:not([hidden])')].map(node => node.textContent)
  const selectGitHub = () => find('[data-filter="category:开发工具"] + .fx-apps-account').click()
  selectGitHub()
  const title = find('.fx-apps h1:not([hidden])')
  selectGitHub()
  assert.equal(find('.fx-apps h1:not([hidden])'), title)
  find('[data-filter="category:即时通讯"] + .fx-apps-account').click()
  assert.deepEqual(headings(), ['微信 · OpenClaw'])
  selectGitHub()
  assert.deepEqual(headings(), ['GitHub · @demo'])
  find('[data-filter="all"]').click()
  assert.deepEqual(headings(), ['全部应用'])
  assert.equal(title.isConnected, false)
})

test('Apps replaces GitHub details on refresh and removes them when loading fails', async t => {
  const start = appsClient(t)
  let label = '@old'
  t.mock.method(globalThis, 'fetch', async () => label ? Response.json([{
    id: 'github', name: 'GitHub', category: '开发工具', icon: '/api/apps/github/icon',
    status: 'connected', view: 'github', label,
  }]) : new Response(null, { status: 503 }))
  await start(['flowx-app-github', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  find('.fx-apps-account').click()
  label = '@new'
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }))
  await flush()
  const title = find('.fx-apps h1:not([hidden])')
  assert.equal(title.textContent, 'GitHub · @new')
  assert.equal(document.querySelectorAll('.fx-apps h1:not([hidden])').length, 1)
  label = ''
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }))
  await flush()
  assert.match(find('.fx-apps').textContent, /无法加载应用/)
  assert.equal(title.isConnected, false)
})

test('GitHub opens a tab on click and displays only the copyable device code and short hint', async t => {
  const start = appsClient(t)
  const url = 'https://github.com/login/device'
  const login = Promise.withResolvers<Response>()
  const tab = { opener: window as Window | null, location: { replace: t.mock.fn() }, close: t.mock.fn() }
  const open = t.mock.method(window, 'open', () => tab)
  const writeText = t.mock.fn(async (_text: string) => {})
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText } })
  let cancelled = false
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/apps/github/connect') return login.promise
    if (path === '/api/apps/github/authorization') {
      const body = JSON.parse(String(init.body))
      assert.equal(body.ticket, 'secret')
      cancelled = body.cancel
      return Response.json({ status: cancelled ? 'cancelled' : 'pending' })
    }
    return Response.json([{ id: 'github', name: 'GitHub', category: '开发工具', icon: '/api/apps/github/icon',
      description: 'public_repo 权限说明', status: 'disconnected', oauth: true, device: true, view: 'github' }])
  })
  await start(['flowx-app-github', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  const root = find('.fx-apps')
  const connect = find('.fx-apps-connect')
  root.scrollTop = 128
  connect.click()
  assert.equal(open.mock.callCount(), 1)
  assert.equal(tab.opener, null)
  const dialog = find('dialog[open]')
  const code = find('dialog[open] code')
  login.resolve(Response.json({ url, ticket: 'secret', userCode: 'ABCD-1234' }))
  await flush()
  assert.deepEqual(tab.location.replace.mock.calls[0].arguments, [url])
  assert.equal(dialog.querySelector('code'), code)
  assert.equal(code.textContent, 'ABCD-1234')
  assert.ok(dialog.querySelector('p')!.textContent!.length <= 20)
  assert.doesNotMatch(dialog.textContent, /前往授权|public_repo|secret/)
  assert.equal(dialog.querySelector('a'), null)
  const copy = find('dialog[open] button:last-child')
  copy.click()
  await flush()
  assert.equal(copy.textContent, '已复制')
  assert.deepEqual(writeText.mock.calls[0].arguments, ['ABCD-1234'])
  writeText.mock.mockImplementation(async () => { throw Error('denied') })
  code.click()
  await flush()
  assert.equal(window.getSelection()?.toString(), 'ABCD-1234')
  assert.equal(copy.textContent, '请手动复制')
  find('dialog[open] button').click()
  await flush()
  assert.ok(cancelled)
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.equal(tab.close.mock.callCount(), 0)
  assert.equal(find('.fx-apps-connect'), connect)
  assert.equal(root.scrollTop, 128)
})

test('native device authorization shows the local hint and cancel action without opening a tab or asking for a code', async t => {
  const start = appsClient(t)
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: { page: 'apps' } })
  const open = t.mock.method(window, 'open', () => null)
  const nativeHint = '请在本机应用中确认'
  let cancelled = false
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/apps/native/connect') {
      assert.deepEqual(JSON.parse(String(init.body)), {})
      return Response.json({ ticket: 'private-ticket' })
    }
    if (path === '/api/apps/native/authorization') {
      const body = JSON.parse(String(init.body))
      assert.equal(body.ticket, 'private-ticket')
      cancelled = body.cancel
      return Response.json({ status: cancelled ? 'cancelled' : 'pending' })
    }
    return Response.json([{ id: 'native', name: 'Native', category: 'Test', icon: '/api/apps/native/icon',
      status: 'disconnected', oauth: true, device: true, nativeHint, view: 'github' }])
  })
  await start(['flowx-app-github', 'flowx-apps', 'ui-shell'])
  await flush()
  const root = find('.fx-apps')
  root.scrollTop = 110
  find('.fx-apps-connect').click()
  await flush()
  const dialog = find('dialog[open]')
  assert.equal(dialog.querySelector('p')?.textContent, nativeHint)
  assert.equal(dialog.querySelector('a,code,input,img'), null)
  assert.doesNotMatch(dialog.textContent, /private-ticket|扫码|浏览器/)
  find('dialog[open] button').click()
  await flush()
  assert.equal(cancelled, true)
  assert.equal(open.mock.callCount(), 0)
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.equal(root.scrollTop, 110)
})

test('desktop GitHub cancels a pending device request and completes a fresh login without a popup', async t => {
  const start = appsClient(t)
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: { page: 'apps' } })
  const open = t.mock.method(window, 'open', () => null)
  let signal: AbortSignal | undefined, connected = false
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/apps/github/connect') {
      assert.deepEqual(JSON.parse(String(init.body)), { openBrowser: true })
      if (signal) return Response.json({ ticket: 'second', userCode: 'ABCD-1234' })
      signal = init.signal!
      return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))
    }
    if (path === '/api/apps/github/authorization') {
      assert.deepEqual(JSON.parse(String(init.body)), { ticket: 'second', cancel: false })
      connected = true
      return Response.json({ status: 'connected' })
    }
    return Response.json([{ id: 'github', name: 'GitHub', category: '开发工具', icon: '/api/apps/github/icon',
      status: connected ? 'connected' : 'disconnected', label: '@demo', oauth: true, device: true, view: 'github' }])
  })
  await start(['flowx-app-github', 'flowx-apps', 'ui-shell'])
  await flush()
  find('.fx-apps-connect').click()
  find('dialog[open]').dispatchEvent(new window.Event('cancel', { cancelable: true }))
  await flush()
  assert.ok(signal?.aborted)
  assert.equal(find('.fx-apps-message').textContent, '')
  find('.fx-apps-connect').click()
  await flush()
  assert.equal(open.mock.callCount(), 0)
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.match(find('.fx-apps-account').textContent, /@demo/)
})

test('Apps filters, validates tokens, probes, disconnects and offers OAuth in a dialog without opening popups', async t => {
  withoutMapGroupBy(t)
  const start = appsClient(t)
  let granted = false
  let cancelled = 0
  let configured = true
  let expired = false
  let connected = true
  const modes: string[] = []
  let bound = false
  let checked = false
  const icon = '/api/apps/one/icon'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps' || url === '/api/apps?local=1') return Response.json([
      { id: 'one', name: 'Alpha', view: 'projects', category: '项目管理', icon, status: expired ? 'expired' : connected ? 'connected' : 'disconnected', label: 'Team', oauth: configured,
        workspaces: [{ name: 'Space', site: 'one', account: 'Alex' }, { name: 'Other', site: 'two', account: 'Alex' }],
        redirectUri: 'http://127.0.0.1:18781/api/apps/one/callback' },
      { id: 'two', name: 'Beta', view: 'projects', category: '其他', icon: '/api/apps/two/icon', status: bound ? 'connected' : 'disconnected', token: {
        fields: [{ name: 'url', type: 'url', label: '服务地址', required: true }], hint: '验证账户',
      }, method: bound ? 'token' : undefined, label: 'Beta account' },
    ])
    assert.equal(init.method, 'POST')
    if (url === '/api/apps/one/catalog') {
      const body = JSON.parse(String(init.body))
      modes.push(body.mode)
      assert.equal(body.site, 'one')
      const meta = { syncedAt: Date.now(), syncing: false, warnings: [] }
      if (!body.project) return Response.json({ ...meta, total: 1, items: [{ site: 'one', key: 'APP', name: 'Application' }] })
      assert.equal(body.project, 'APP')
      const items = body.offset === 30 ? [{ id: 'APP-31', title: 'Second', status: 'Done', assignee: 'Sam' }]
        : [{ id: 'APP-1', title: 'First', status: 'In progress', assignee: 'Alex' }]
      return Response.json({ ...meta, types: ['Bug'], items, total: 31, warnings: ['任务无读取权限'] })
    }
    if (url === '/api/apps/one/issue') {
      assert.deepEqual(JSON.parse(String(init.body)), { site: 'one', project: 'APP', id: 'APP-1' })
      return Response.json({ title: 'First', description: '<img src=x>' })
    }
    if (url === '/api/apps/two/bind') {
      const data = JSON.parse(String(init.body))
      assert.equal(data.url, 'https://site.example.com')
      if (data.token !== 'new-token') return Response.json({ error: { message: '验证失败' } }, { status: 400 })
      bound = true
      return Response.json({ ok: true })
    }
    if (url === '/api/apps/two/probe') {
      assert.equal(init.body, undefined)
      checked = true
      return Response.json({ ok: true })
    }
    if (url === '/api/apps/one/disconnect-preview') return Response.json({
      workflows: [{ id: 'daily', title: '成都天气早安报' }, { id: 'team', title: '项目日报' }], fingerprint: 'preview',
    })
    if (url === '/api/apps/one/disconnect') {
      assert.deepEqual(JSON.parse(String(init.body)), { confirmation: 'preview' })
      connected = false
      return Response.json({ ok: true })
    }
    if (url === '/api/apps/one/authorization') {
      const { ticket, cancel } = JSON.parse(String(init.body))
      assert.equal(ticket, 'receipt')
      if (cancel) {
        cancelled++
        return Response.json({ status: 'cancelled' })
      }
      if (!granted) return Response.json({ status: 'pending' })
      expired = false
      connected = true
      return Response.json({ status: 'connected' })
    }
    assert.equal(url, '/api/apps/one/connect')
    assert.equal(init.body, undefined)
    return Response.json({ url: 'https://example.org/consent', ticket: 'receipt' })
  })
  const kernel = await start(['ui-projects', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  assert.ok(find('[data-nav="apps"].active'))
  assert.equal(find('[data-nav=apps] .fx-nav-item-label').textContent, '应用')
  assert.match(find('.fx-apps-row').textContent, /Team/)
  assert.equal(document.querySelectorAll('.fx-apps-group').length, 2)
  assert.equal(find('.fx-page-sidebar [data-filter="connected"] .fx-side-count').textContent, '1')
  const workspace = find('.fx-apps-account')
  for (const parent of [workspace, find('.fx-apps-row')]) {
    const image = parent.querySelector('img.fx-apps-icon')!
    assert.equal(image.getAttribute('src'), icon)
    assert.equal(image.getAttribute('alt'), '')
  }
  assert.equal(workspace.textContent, 'Alpha - Space · Alex')
  assert.equal(document.querySelectorAll('.fx-apps-account').length, 2)
  workspace.click()
  await flush()
  assert.equal(find('.fx-explorer h1').textContent, 'Space')
  assert.equal(find('.fx-explorer-head img.fx-apps-icon').getAttribute('src'), icon)
  assert.match(find('.fx-explorer-row').textContent, /Application/)
  find('.fx-explorer-row').click()
  await flush()
  assert.match(find('.fx-explorer-row').textContent, /In progress/)
  assert.match(find('.fx-explorer-sync').textContent, /本地 31 条事项.*最近同步.*任务无读取权限/)
  const types = find('.fx-explorer-type')
  assert.equal(types.textContent, '全部类型')
  types.click()
  assert.equal(find('[role=option]:last-child').textContent, 'Bug')
  find('[role=option]:last-child').click()
  await flush()
  assert.equal(types.textContent, 'Bug')
  const pane = find('.fx-apps')
  pane.scrollTop = 143
  const query = find('.fx-explorer input') as HTMLInputElement
  query.value = 'APP'
  query.focus()
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  assert.equal(find('[data-nav=apps] .fx-nav-item-label').textContent, 'Apps')
  assert.equal(query.placeholder, 'Search issue ID, title, status or assignee')
  assert.equal(document.activeElement, query)
  assert.equal(query.value, 'APP')
  assert.equal(types.textContent, 'Bug')
  assert.equal(pane.scrollTop, 143)
  assert.match(find('.fx-explorer-sync').textContent, /Local: 31 issues.*Last sync/)
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  assert.equal(query.placeholder, '搜索事项编号、标题、状态或处理人')
  query.value = ''
  find('.fx-apps-account[aria-current]').click()
  find('[data-nav=plugins]').click()
  find('[data-nav=apps]').click()
  await flush()
  assert.equal(find('.fx-apps'), pane)
  assert.equal(pane.scrollTop, 143)
  assert.equal(types.textContent, 'Bug')
  assert.equal(find('.fx-explorer-type'), types)
  assert.deepEqual(modes, ['local', 'local', 'local'])
  const buttons = document.querySelectorAll<HTMLButtonElement>('.fx-explorer-head button')
  buttons[0].click()
  await flush()
  buttons[1].click()
  await flush()
  assert.deepEqual(modes, ['local', 'local', 'local', 'sync', 'full'])
  find('.fx-explorer-pages button').click()
  await flush()
  assert.match(find('.fx-explorer-row').textContent, /APP-31/)
  find('.fx-explorer-pages button').click()
  await flush()
  find('.fx-explorer-row').click()
  await flush()
  assert.equal(find('.fx-explorer-description').textContent, '<img src=x>')
  assert.equal(document.querySelector('.fx-explorer-detail img'), null)
  find('.fx-explorer-detail button').click()
  find('[data-filter="connected"]').click()
  assert.equal(pane.scrollTop, 0)
  assert.equal(document.querySelector('.fx-explorer'), null)
  assert.equal(document.querySelectorAll('.fx-apps-row').length, 1)
  assert.match(find('.fx-apps-row').textContent!, /Alpha/)
  assert.equal(document.querySelector('[data-filter="disconnected"]'), null)
  assert.equal(document.querySelector('[data-filter="attention"]'), null)
  find('[data-filter="category:其他"]').click()
  assert.match(find('.fx-apps-row').textContent!, /Beta/)
  assert.equal(find('h1').textContent, '其他')
  assert.equal(document.querySelectorAll('.fx-apps-group').length, 1)
  find('[data-filter="all"]').click()
  const input = find('.fx-apps-search input') as HTMLInputElement
  input.value = 'BET'
  input.dispatchEvent(new window.Event('input'))
  find('[data-filter="all"]').click()
  assert.equal(input.value, 'BET')
  assert.equal(document.querySelectorAll('.fx-apps-row').length, 1)
  find('.fx-apps-row button').click()
  assert.match(find('dialog[open]').textContent, /验证账户/)
  const field = find('dialog input[type=password]') as HTMLInputElement
  const site = find('dialog input[type=url]') as HTMLInputElement
  site.value = 'https://site.example.com'
  field.value = 'bad'
  find('dialog button[type=submit]').click()
  await flush()
  assert.match(find('dialog[open]').textContent, /验证失败/)
  assert.equal(bound, false)
  field.value = 'new-token'
  find('dialog button[type=submit]').click()
  await flush()
  assert.equal(bound, true)
  assert.equal(find('[data-filter="connected"] .fx-side-count').textContent, '2')
  assert.equal(find('[data-filter="category:其他"] + .fx-apps-account').textContent, 'Beta - Beta account')
  assert.equal(document.querySelector('dialog input'), null)
  assert.equal(find('.fx-apps-account[aria-current]').textContent, 'Beta - Beta account')
  assert.equal(input.value, '')
  find('[data-filter="all"]').click()
  find('[aria-label="管理 Beta"]').click()
  find('dialog .fx-apps-wide').click()
  await flush()
  assert.equal(checked, true)
  assert.match(find('.fx-apps-message').textContent, /正常/)
  input.value = ''
  input.dispatchEvent(new window.Event('input'))
  find('.fx-apps-row button').click()
  find('dialog .fx-btn-danger').click()
  assert.equal(connected, true)
  assert.ok(find('dialog .fx-btn-danger').hasAttribute('disabled'))
  await flush()
  assert.match(find('dialog[open]').textContent, /2 个自动触发工作流将自动停用.*重新连接后需手动开启/)
  assert.deepEqual([...document.querySelectorAll('dialog li')].map(item => item.textContent), ['成都天气早安报', '项目日报'])
  find('dialog .fx-btn-danger').click()
  await flush()
  assert.equal(connected, false)
  assert.deepEqual([...document.querySelectorAll('.fx-apps-account')].map(el => el.textContent), ['Beta - Beta account'])
  assert.equal(document.querySelector('[data-filter="disconnected"]'), null)
  assert.equal(find('[data-filter="connected"] .fx-side-count').textContent, '1')
  assert.equal(find('[data-filter="all"] .fx-side-count').textContent, '2')
  find('.fx-apps-row button').click()
  await flush()
  const link = find('dialog[open] a') as HTMLAnchorElement
  assert.equal(link.href, 'https://example.org/consent')
  assert.equal(link.target, '_blank')
  assert.ok(link.relList.contains('noopener'))
  assert.doesNotMatch(find('dialog[open]').textContent, /在当前页授权/)
  find('dialog[open]').dispatchEvent(new window.Event('cancel', { cancelable: true }))
  await flush()
  assert.equal(cancelled, 1)
  assert.equal(connected, false)
  assert.equal(document.querySelector('dialog[open]'), null)
  find('.fx-apps-row button').click()
  await flush()
  find('dialog[open] button').click()
  await flush()
  assert.equal(cancelled, 2)
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.equal(window.location.href, 'http://localhost/')
  find('[data-nav="plugins"]').click()
  assert.equal(document.querySelector('.fx-apps'), null)
  assert.equal(document.querySelector('.fx-apps-filter'), null)
  configured = false
  find('[data-nav="apps"]').click()
  await flush()
  assert.match(find('.fx-apps-row').textContent, /暂不可用/)
  assert.equal(document.querySelector('.fx-apps-row:first-child .fx-apps-connect'), null)
  assert.doesNotMatch(find('.fx-apps').textContent, /Client ID|Client Secret|连接设置|环境变量|callback/)
  find('[data-nav="plugins"]').click()
  configured = true
  find('[data-nav="apps"]').click()
  await flush()
  granted = true
  find('.fx-apps-row button').click()
  assert.equal(document.querySelector('dialog[open]'), null)
  await flush()
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.equal(window.location.href, 'http://localhost/')
  assert.match(find('.fx-apps-message').textContent, /已保存/)
  assert.equal(find('.fx-apps-account[aria-current]').textContent, 'Alpha - Space · Alex')
  assert.equal(find('.fx-explorer h1').textContent, 'Space')
  assert.equal(find('[data-filter="connected"] .fx-side-count').textContent, '2')
  find('[data-nav="plugins"]').click()
  expired = true
  find('[data-nav="apps"]').click()
  await flush()
  find('[data-filter="attention"]').click()
  assert.equal(document.querySelectorAll('.fx-apps-row').length, 1)
  assert.match(find('.fx-apps-row').textContent!, /授权已过期/)
  find('.fx-apps-row button').click()
  find('dialog .fx-btn-primary').click()
  await flush()
  assert.equal(expired, false)
  assert.equal(document.querySelector('dialog[open]'), null)
})

test('losing the OAuth poll releases the ticket and allows a clean retry', async t => {
  const start = appsClient(t)
  const polls: unknown[] = []
  let attempt = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/connect')) return Response.json({ ticket: ++attempt + '' })
    if (url.endsWith('/authorization')) {
      const request = JSON.parse(String(init.body))
      polls.push(request)
      if (!request.cancel && attempt === 1) throw Error('connection lost')
      return Response.json({ status: request.cancel ? 'cancelled' : 'connected' })
    }
    return Response.json([{ id: 'jira', name: 'Jira', category: '项目管理', view: 'projects', oauth: true,
      status: attempt === 2 ? 'connected' : 'disconnected' }])
  })
  await start(['ui-projects', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  find('.fx-apps-connect').click()
  await flush()
  assert.deepEqual(polls, [{ ticket: '1', cancel: false }, { ticket: '1', cancel: true }])
  assert.equal(document.querySelector('dialog[open]'), null)
  find('.fx-apps-connect').click()
  await flush()
  assert.deepEqual(polls.slice(2), [{ ticket: '2', cancel: false }])
  assert.equal(find('.fx-apps-account[aria-current]').textContent, 'Jira')
})

test('Desktop Apps opens OAuth in the default browser immediately and updates in place', async t => {
  const start = appsClient(t)
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: { page: 'apps' } })
  const open = t.mock.method(window, 'open', () => null)
  let attempts = 0
  let help = 0
  let connected = false
  const response = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps' || url === '/api/apps?local=1') return Response.json([{
      id: 'jira', name: 'Jira', category: '项目管理', view: 'projects', icon: '/api/apps/jira/icon',
      oauth: true, status: connected ? 'connected' : 'disconnected',
    }, {
      id: 'token', name: 'Token', category: '项目管理', view: 'projects', icon: '/api/apps/token/icon',
      token: { fields: [], help: { url: 'https://example.org/tokens', label: '获取令牌' } }, status: 'disconnected',
    }])
    if (url === '/api/apps/token/token-help') {
      assert.equal(init.body, undefined)
      help++
      return Response.json({ ok: true })
    }
    if (url === '/api/apps/jira/connect') {
      assert.deepEqual(JSON.parse(String(init.body)), { openBrowser: true })
      if (++attempts === 1) return Response.json({ error: { message: '无法打开系统默认浏览器' } }, { status: 503 })
      return Response.json({ ticket: 'desktop' })
    }
    assert.equal(url, '/api/apps/jira/authorization')
    assert.deepEqual(JSON.parse(String(init.body)), { ticket: 'desktop', cancel: false })
    return response.promise
  })
  await start(['ui-projects', 'flowx-apps', 'ui-shell'])
  await flush()
  const connect = document.querySelector<HTMLButtonElement>('[aria-label="＋ 连接 Jira"]')!
  connect.click()
  await flush()
  assert.match(document.querySelector('.fx-apps-message')!.textContent, /无法打开系统默认浏览器/)
  connect.click()
  await flush()
  const dialog = document.querySelector('dialog[open]')!
  assert.match(dialog.textContent, /系统默认浏览器/)
  assert.equal(dialog.querySelector('a'), null)
  assert.equal(dialog.querySelector('.fx-apps-actions')!.textContent, '取消授权')
  assert.equal(open.mock.callCount(), 0)
  connected = true
  response.resolve(Response.json({ status: 'connected', workflowsToEnable: [{ id: 'sync', title: '同步项目' }] }))
  await flush()
  assert.equal(find('dialog.fx-modal[open] [data-workflow-id=sync]').textContent, '同步项目')
  find('dialog.fx-modal footer button').click()
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.equal(find('.fx-apps-account[aria-current]').textContent, 'Jira')
  find('[data-filter="all"]').click()
  assert.match(document.querySelector('.fx-apps-row')!.textContent, /已连接/)
  assert.equal(window.location.href, 'http://localhost/')
  document.querySelector<HTMLButtonElement>('[aria-label="＋ 连接 Token"]')!.click()
  document.querySelector<HTMLAnchorElement>('dialog[open] a')!.click()
  await flush()
  assert.equal(help, 1)
  assert.equal(window.location.href, 'http://localhost/')
})

test('Apps renders on the first click and on return while live reads are pending', async t => {
  const start = appsClient(t)
  const app = { id: 'one', name: 'Tool', category: '项目管理', view: 'projects', icon: '/api/apps/one/icon' }
  const live = Promise.withResolvers<Response>()
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url)
    if (url === '/api/apps?local=1') return Response.json([{ ...app, status: 'disconnected', oauth: true }])
    if (requests.length === 2) return live.promise
    return new Response(null, { status: 503 })
  })
  await start(['ui-projects', 'flowx-apps', 'ui-shell'])
  await flush()
  assert.deepEqual(requests, ['/api/apps?local=1'])
  find('[data-nav="apps"]').click()
  assert.match(find('.fx-apps-row').textContent, /Tool.*＋ 连接/)
  const input = find('.fx-apps-search input') as HTMLInputElement
  assert.equal(input.disabled, false)
  input.value = 'tool'
  input.dispatchEvent(new window.Event('input'))
  live.resolve(Response.json([{ ...app, status: 'connected', label: 'Fresh' }]))
  await flush()
  assert.equal(input.value, 'tool')
  assert.equal(find('.fx-apps-account').textContent, 'Tool - Fresh')
  find('[data-nav="plugins"]').click()
  find('[data-nav="apps"]').click()
  assert.match(find('.fx-apps-row').textContent, /Fresh/)
  await flush()
  assert.match(find('.fx-apps-row').textContent, /Fresh/)
  assert.match(find('.fx-apps-message').textContent, /刷新失败.*重试/)
  assert.deepEqual(requests, ['/api/apps?local=1', '/api/apps', '/api/apps'])
})

test('a late Apps list cannot restore a stale account after the page refreshes', async t => {
  const start = appsClient(t)
  const stale = Promise.withResolvers<void>()
  let loads = 0
  const app = { id: 'one', name: 'Tool', category: '项目管理', view: 'projects', icon: '/api/apps/one/icon' }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/apps?local=1' || ++loads === 1) {
      await stale.promise
      return Response.json([{ ...app, status: 'connected', label: 'Old' }])
    }
    return Response.json([{ ...app, status: 'disconnected', oauth: true }])
  })
  await start(['ui-projects', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }))
  await flush()
  assert.match(find('.fx-apps-row').textContent, /＋ 连接/)
  stale.resolve()
  await flush()
  assert.equal(find('[data-filter="connected"] .fx-side-count').textContent, '0')
  assert.doesNotMatch(find('.fx-apps-row').textContent, /Old/)
  find('[data-nav="plugins"]').click()
  find('[data-nav="apps"]').click()
  assert.match(find('.fx-apps-row').textContent, /＋ 连接/)
})

test('a background Apps refresh keeps an open account view when another app changes', async t => {
  const start = appsClient(t)
  const live = Promise.withResolvers<Response>()
  const codex = { id: 'codex', name: 'Codex', view: 'codex', method: 'local', category: 'AI',
    status: 'connected', icon: '/api/apps/codex/icon' }
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/apps/quotas') return Response.json([])
    if (url === '/api/apps?local=1') return Response.json([codex])
    if (url === '/api/apps') return live.promise
    assert.equal(url, '/api/apps/codex/details')
    reads++
    return Response.json({ login: 'ChatGPT', windows: [] })
  })
  await start(['flowx-apps', 'flowx-agent-codex', 'ui-shell'])
  await flush()
  find('[data-nav="apps"]').click()
  find('[data-filter="local:codex"]').click()
  const details = find('.fx-codex')
  assert.ok(details)
  live.resolve(Response.json([codex, { ...codex, id: 'other', name: 'Other', status: 'disconnected' }]))
  await flush()
  assert.equal(find('[data-filter="all"] .fx-side-count').textContent, '2')
  assert.equal(find('.fx-codex'), details)
  assert.equal(reads, 1)
})

test('Apps reports missing category renderers and keeps existing connections manageable', async t => {
  const start = appsClient(t)
  const meta = { view: 'missing', category: '其他', icon: '/api/apps/one/icon', qr: true }
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { ...meta, id: 'one', name: 'Alpha', status: 'disconnected' },
    { ...meta, id: 'two', name: 'Beta', status: 'connected', label: 'Team', workspaces: [] },
  ]))
  await start(['flowx-apps', 'ui-shell'])
  find('[data-nav="apps"]').click()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(find('.fx-apps-row').textContent, /apps.view.missing/)
  assert.equal(find('[aria-label="＋ 连接 Alpha"]'), null)
  const account = find('[data-filter="category:其他"] + .fx-apps-account')
  assert.equal(account.textContent, 'Beta - Team')
  account.click()
  assert.match(find('.fx-apps-state').textContent, /apps.view.missing/)
  find('.fx-apps-state + button').click()
  assert.match(find('dialog[open]').textContent, /断开连接/)
  assert.doesNotMatch(find('dialog[open]').textContent, /重新授权/)
})

test('disconnect can retry a failed preview, rechecks changed schedules and never disconnects on cancel', async t => {
  const start = appsClient(t)
  let previews = 0
  let confirmations = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps' || url === '/api/apps?local=1') return Response.json([{ id: 'test', name: 'App', view: 'projects', status: 'connected',
      category: '项目管理', icon: '/api/apps/test/icon' }])
    if (url === '/api/apps/test/disconnect-preview') {
      if (++previews === 1) throw new Error('offline')
      return Response.json({ fingerprint: 'plan-' + previews, workflows: previews === 2 ? [] : [
        { id: 'a', title: '同名' }, { id: 'b', title: '同名' }, { id: 'c', title: '<img src=x>' },
      ] })
    }
    assert.equal(url, '/api/apps/test/disconnect')
    assert.equal(JSON.parse(String(init.body)).confirmation, 'plan-2')
    confirmations++
    return Response.json({ error: { code: 'APP_WORKFLOWS_CHANGED' } }, { status: 409 })
  })
  await start(['ui-projects', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  find('.fx-apps-row button').click()
  find('dialog .fx-btn-danger').click()
  await flush()
  assert.match(find('dialog[open]').textContent, /无法检查/)
  assert.equal(find('dialog .fx-btn-danger'), null)
  find('dialog button:last-child').click()
  await flush()
  assert.doesNotMatch(find('dialog').textContent, /自动触发工作流|手动开启/)
  find('dialog .fx-btn-danger').click()
  await flush()
  assert.match(find('dialog[open]').textContent, /列表已更新/)
  assert.deepEqual([...document.querySelectorAll('dialog li')].map(item => item.textContent),
    ['同名 · a', '同名 · b', '<img src=x>'])
  assert.equal(find('dialog img'), null)
  find('dialog button:first-child').click()
  assert.equal(find('dialog[open]'), null)
  assert.equal(confirmations, 1)
})

test('a local detail can display its own connection status without a second success notice', async t => {
  const start = appsClient(t)
  const fixture = { name: 'local-view', url: moduleUrl(`
    export function apply(ctx) {
      ctx.provide('apps.view.fixture', ({el, button, probe}) => {
        const node = el('section', 'inline-status', '已连接')
        node.append(button('检测', '', probe))
        return { node, showsConnectionStatus: true, dispose() {} }
      })
    }
  `) }
  let connected = false, failed = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/connect')) { connected = true; return Response.json({ ok: true }) }
    if (url.endsWith('/probe')) return failed
      ? Response.json({ error: { message: '本机不可用' } }, { status: 503 })
      : Response.json({ ok: true })
    return Response.json([{ id: 'fixture', view: 'fixture', category: '办公', method: 'local',
      name: '本机工具', icon: '/example.svg', status: connected ? 'connected' : 'disconnected' }])
  })
  await start([fixture, 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  find('.fx-apps-connect').click()
  await flush()
  assert.match(find('.inline-status').textContent, /已连接/)
  assert.equal(find('.fx-apps-message').textContent, '')
  find('.inline-status button').click()
  await flush()
  assert.equal(find('.fx-apps-message').textContent, '')
  failed = true
  find('.inline-status button').click()
  await flush()
  assert.equal(find('.fx-apps-message').textContent, '本机不可用')
})

test('local ChatGPT-Codex connects directly, shows failures and rechecks without credential forms or popups', async t => {
  const start = appsClient(t)
  const open = t.mock.method(window, 'open', () => null)
  let status = 'disconnected'
  let reads = 0
  const actions: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps/quotas') return Response.json([])
    if (url === '/api/apps' || url === '/api/apps?local=1') return Response.json([{
      id: 'codex', method: 'local', name: 'ChatGPT-Codex', category: 'AI 助手', description: '本机 Codex',
      status, view: 'codex', icon: '/api/apps/codex/icon', agentMemory: { personal: true, ordinary: null },
    }])
    assert.equal(init.method, 'POST')
    assert.equal(new Headers(init.headers).get('x-flowx-apps'), '1')
    if (url === '/api/apps/codex/agent-memory') {
      assert.deepEqual(JSON.parse(String(init.body)), { scope: 'personal', enabled: false })
      return Response.json({ personal: false, ordinary: null })
    }
    if (url.endsWith('/disconnect')) assert.deepEqual(JSON.parse(String(init.body)), { confirmation: 'empty' })
    else assert.equal(init.body, undefined)
    if (url === '/api/apps/codex/disconnect-preview') return Response.json({ workflows: [], fingerprint: 'empty' })
    if (url === '/api/apps/codex/details') {
      reads++
      const windows = [{ minutes: 300, used: 12, resetAt: 1800000000000 }, { minutes: 10080, used: 0 }]
      return Response.json({
        login: 'ChatGPT', email: 'dev@example.org', plan: 'prolite', resets: 0, balance: '0',
        windows: reads === 1 ? windows : reads === 2 ? windows.slice(1) : [],
        version: '0.179.0', location: '/local/bin/codex', daily: { date: '2026-12-22', tokens: 12345 },
      })
    }
    actions.push(url)
    if (actions.length === 1) {
      status = 'unverified'
      return Response.json({ error: { message: '本机 Codex 尚未登录' } }, { status: 503 })
    }
    status = url.endsWith('/disconnect') ? 'disconnected' : 'connected'
    return Response.json({ ok: true, workflowsToEnable: actions.length === 4 ? [{ id: 'agent', title: '分析日报' }] : undefined })
  })
  await start(['flowx-apps', 'flowx-agent-codex', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  find('[aria-label="＋ 连接 ChatGPT-Codex"]').click()
  await flush()
  assert.match(find('.fx-apps-message').textContent, /尚未登录/)
  assert.equal(document.querySelector('[data-filter="local:codex"]'), null)
  find('.fx-apps-row button').click()
  assert.equal(document.querySelector('dialog input'), null)
  find('dialog .fx-apps-wide').click()
  await flush()
  assert.match(find('.fx-apps-state').textContent, /已连接/)
  assert.equal(reads, 0)
  const side = '[data-filter="local:codex"]'
  assert.equal(find(side).textContent, 'ChatGPT-Codex')
  find(side).click()
  await flush()
  assert.equal(find(side).getAttribute('aria-current'), 'page')
  const [personal, ordinary] = document.querySelectorAll<HTMLSelectElement>('.fx-codex-memory select')
  assert.equal(personal.value, 'true')
  assert.equal(ordinary.value, 'null')
  personal.value = 'false'
  personal.dispatchEvent(new window.Event('change', { bubbles: true }))
  await flush()
  assert.equal(personal.value, 'false')
  assert.equal(ordinary.value, 'null')
  assert.match(find('.fx-codex-memory').textContent, /Wiki 始终启用/)
  assert.equal(find('.fx-codex-plan').textContent, 'prolite')
  assert.match(find('.fx-codex').textContent, /dev@example.org/)
  assert.equal(find('[aria-label="5 小时额度剩余"]').getAttribute('aria-valuenow'), '88')
  assert.equal(find('[aria-label="每周额度剩余"]').getAttribute('aria-valuenow'), '100')
  assert.equal(find('.fx-codex time').getAttribute('datetime'), new Date(1800000000000).toISOString())
  assert.deepEqual([...document.querySelectorAll('.fx-codex-stats dd')].map(el => el.textContent), ['0', '0', '12,345'])
  assert.match(find('.fx-codex-info').textContent, /0\.179\.0/)
  assert.equal(find('.fx-codex-location').textContent, '/local/bin/codex')
  find('.fx-codex-head button').click()
  await flush()
  assert.equal(document.querySelectorAll('.fx-codex-meter').length, 1)
  assert.doesNotMatch(find('.fx-codex').textContent, /5 小时/)
  find('[data-filter="all"]').click()
  assert.equal(document.querySelector('.fx-codex'), null)
  find('[aria-label="查看 ChatGPT-Codex 详情"]').click()
  await flush()
  assert.match(find('.fx-codex').textContent, /暂时无法获取额度/)
  assert.equal(find('.fx-codex-location').textContent, '/local/bin/codex')
  find('.fx-codex-head button:last-child').click()
  find('dialog .fx-btn-danger').click()
  await flush()
  assert.doesNotMatch(find('dialog[open]').textContent, /工作流|手动开启/)
  assert.equal(find('dialog .fx-workflow-impact'), null)
  find('dialog .fx-btn-danger').click()
  await flush()
  assert.equal(document.querySelector(side), null)
  assert.equal(document.querySelector('.fx-codex'), null)
  find('.fx-apps-row button').click()
  await flush()
  assert.match(find('.fx-apps-message').textContent, /ChatGPT-Codex 已连接/)
  assert.equal(find(side).getAttribute('aria-current'), 'page')
  assert.ok(find('.fx-codex'))
  assert.equal(find('dialog.fx-modal [data-workflow-id=agent]').textContent, '分析日报')
  find('dialog.fx-modal footer button').click()
  assert.equal(open.mock.callCount(), 0)
  assert.deepEqual(actions, ['connect', 'probe', 'disconnect', 'connect'].map(a => '/api/apps/codex/' + a))
})

test('TAPD cancels on method switches and closes the dialog after a confirmed WeCom scan', async t => {
  const start = appsClient(t)
  const scans: unknown[] = []
  let scanStatus = 0
  let binding: unknown
  let aborted = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps' || url === '/api/apps?local=1') return Response.json([{
      id: 'tapd', name: 'TAPD', view: 'projects', category: '项目管理', icon: '/api/apps/tapd/icon',
      qr: true, scanner: '企业微信', token: { fields: [] }, status: binding ? 'connected' : 'disconnected',
      method: scanStatus === 2 ? 'qr' : binding ? 'token' : undefined,
    }])
    const data = JSON.parse(String(init.body))
    if (url === '/api/apps/tapd/scan') {
      scans.push(data)
      if (data.ticket && !data.cancel) return Response.json({ status: ++scanStatus,
        workflowsToEnable: scanStatus === 2 ? [{ id: 'tapd', title: '项目日报' }] : undefined })
      if (scans.length === 3) return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => { aborted = true; reject(new Error()) })
      })
      return Response.json({ image: 'data:image/png;base64,one', ticket: 'first', expires: Date.now() + 30000 })
    }
    assert.equal(url, '/api/apps/tapd/bind')
    binding = data
    return Response.json({ ok: true })
  })
  await start(['ui-projects', 'flowx-apps', 'ui-shell'], { lastPage: 'apps' })
  const click = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.fx-apps button')]
    .find(b => b.textContent === label)!.click()
  await flush()
  click('＋ 连接')
  await flush()
  assert.equal(document.querySelector('dialog select, dialog input[name=token], dialog iframe'), null)
  assert.match(document.querySelector('dialog')!.textContent, /企业微信扫码/)
  assert.equal(document.querySelector<HTMLImageElement>('dialog img')!.hidden, false)
  click('改用个人令牌')
  assert.deepEqual(scans, [{}, { ticket: 'first', cancel: true }])
  assert.equal(document.querySelector('dialog img'), null)
  click('返回扫码绑定')
  click('改用个人令牌')
  assert.ok(aborted)
  document.querySelector<HTMLInputElement>('dialog input[name=token]')!.value = 'my-token'
  click('验证并绑定')
  await flush()
  assert.deepEqual(binding, { token: 'my-token' })
  assert.equal(find('.fx-apps-account[aria-current]').textContent, 'TAPD')
  find('[data-filter="all"]').click()
  click('管理')
  assert.match(document.querySelector('dialog')!.textContent, /访问令牌/)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  click('重新绑定')
  await flush()
  t.mock.timers.tick(2000)
  await flush()
  assert.match(document.querySelector('dialog')!.textContent, /已扫码，请在手机上确认/)
  t.mock.timers.tick(2000)
  await flush()
  assert.equal(document.querySelector('dialog')!.open, false)
  assert.match(document.querySelector('.fx-apps-message')!.textContent, /TAPD 已连接/)
  assert.equal(find('dialog.fx-modal [data-workflow-id=tapd]').textContent, '项目日报')
  find('dialog.fx-modal footer button').click()
  assert.deepEqual(scans.slice(3), [{}, { ticket: 'first' }, { ticket: 'first' }])
  assert.equal(find('.fx-apps-account[aria-current]').textContent, 'TAPD')
  find('[data-filter="all"]').click()
  click('管理')
  assert.match(document.querySelector('dialog')!.textContent, /连接方式 · 扫码/)
})

test('Codex details reopen instantly and refresh silently at shared deadlines only while visible', async t => {
  const start = appsClient(t)
  const app = { id: 'codex', name: 'Codex', method: 'local', category: 'AI', status: 'connected',
    view: 'codex', icon: '/api/apps/codex/icon' }
  let reads = 0
  const refreshed = Promise.withResolvers<Response>()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const visibility = (visibilityState: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibilityState })
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  visibility('visible')
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/apps/quotas') return Response.json([])
    if (url.startsWith('/api/apps/codex/details')) {
      if (++reads === 2) return Response.json({ login: 'ChatGPT', windows: [{ minutes: 300, used: 20 }] },
        { headers: { 'x-flowx-refreshing': '1' } })
      if (reads === 3) return refreshed.promise
      return Response.json({ login: 'ChatGPT', windows: [{ minutes: 300, used: 20 }] },
        { headers: { 'x-flowx-updated-at': String(Date.now()), 'x-flowx-next-read': String(Date.now() + 30000) } })
    }
    return Response.json([app])
  })
  const kernel = await start(['flowx-apps', 'flowx-agent-codex', 'ui-shell'], { lastPage: 'apps' })
  await flush()
  const side = '[data-filter="local:codex"]'
  find(side).click()
  await flush()
  find('[data-filter="all"]').click()
  find(side).click()
  assert.match(find('.fx-codex').textContent, /剩余 80%/)
  find('.fx-codex-head button').click()
  assert.equal(reads, 1)
  const previous = find('.fx-codex-meter')
  t.mock.timers.tick(29_999)
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  await flush()
  t.mock.timers.tick(180)
  assert.equal(reads, 3)
  assert.equal(find('.fx-codex-meter'), previous)
  assert.ok(find('.fx-codex [aria-busy=true]'))
  assert.doesNotMatch(find('.fx-codex').textContent, /正在读取|刷新中/)
  assert.match(find('.fx-codex').textContent, /剩余 80%/)
  refreshed.resolve(Response.json({ login: 'ChatGPT', windows: [{ minutes: 300, used: 32 }] },
    { headers: { 'x-flowx-next-read': String(Date.now() + 30_000 - 180) } }))
  await flush()
  assert.match(find('.fx-codex').textContent, /剩余 68%/)
  assert.equal(find('.fx-codex [aria-busy=true]'), null)
  t.mock.timers.tick(30_000 - 180)
  await flush()
  assert.equal(reads, 4)
  visibility('hidden')
  t.mock.timers.tick(90_000)
  assert.equal(reads, 4)
  visibility('visible')
  await flush()
  assert.equal(reads, 5)
  kernel.emit('invalidate', 'app-quota:codex')
  await flush()
  assert.equal(reads, 6)
  find('[data-filter="all"]').click()
  kernel.emit('invalidate', 'app-quota:codex')
  visibility('hidden')
  t.mock.timers.tick(60_000)
  visibility('visible')
  assert.equal(reads, 6)
})
