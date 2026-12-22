/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
// @ts-expect-error browser kernel has no type declarations
import { boot } from '../packages/client-kernel/src/kernel.js'

test('Apps filters, validates token forms, probes, disconnects and authorizes in a popup without asking for application credentials', async t => {
  const dom = new JSDOM('<div id="flowx-root"></div>', { url: 'http://localhost/#apps/connected' })
  const assigned: string[] = []
  let blocked = true
  let closed = false
  const opened: string[] = []
  const popup = {
    opener: {} as unknown, location: { replace(url: string) { opened.push(url) } },
    close() { closed = true },
  }
  const window = {
    open: () => blocked ? null : popup,
    location: { hash: dom.window.location.hash, pathname: '/', assign: (url: string) => assigned.push(url) },
    history: dom.window.history,
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
  }
  const { document, Node } = dom.window
  Object.assign(globalThis, { window, document, Node })
  Object.assign(dom.window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  let cleanup = () => {}
  t.after(() => {
    cleanup()
    dom.window.close()
    for (const name of ['window', 'document', 'Node']) Reflect.deleteProperty(globalThis, name)
  })
  let configured = true
  let expired = false
  let connected = true
  let bound = false
  let checked = false
  const icon = { path: 'M0 0h1v1Z', color: '#888' }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps') return Response.json([
      { id: 'one', name: 'Alpha', category: '项目管理', icon, status: expired ? 'expired' : connected ? 'connected' : 'disconnected', label: 'Team', oauth: configured,
        redirectUri: 'http://127.0.0.1:18781/api/apps/one/callback' },
      { id: 'two', name: 'Beta', category: '其他', icon, status: bound ? 'connected' : 'disconnected', token: {
        fields: [{ name: 'url', type: 'url', label: '服务地址', required: true }], hint: '验证账户',
      }, method: bound ? 'token' : undefined, label: 'Beta account' },
    ])
    assert.equal(init.method, 'POST')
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
    if (url === '/api/apps/one/disconnect') {
      connected = false
      return Response.json({ ok: true })
    }
    if (url === '/api/apps/one/authorization') {
      assert.deepEqual(JSON.parse(String(init.body)), { ticket: 'receipt', cancel: false })
      expired = false
      connected = true
      return Response.json({ status: 'connected' })
    }
    assert.equal(url, '/api/apps/one/connect')
    if (!blocked) {
      assert.equal(popup.opener, null)
      assert.deepEqual(JSON.parse(String(init.body)), { popup: true })
      return Response.json({ url: 'https://example.org/consent', ticket: 'receipt' })
    }
    return Response.json({ url: 'https://example.org/authorize' })
  })
  const plugins = ['flowx-apps', 'ui-shell'].map(name => ({
    name, url: pathToFileURL('plugins/' + name + '/client.js').href,
  }))
  const kernel = await boot({ plugins })
  cleanup = () => {
    for (const { context } of [...kernel.plugins.values()].reverse()) context.dispose()
  }
  const flush = () => new Promise(resolve => setImmediate(resolve))
  await flush()
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  assert.ok(find('[data-nav="apps"].active'))
  assert.equal(dom.window.location.hash, '')
  assert.match(find('.fx-apps-message').textContent, /已保存/)
  assert.match(find('.fx-apps-row').textContent, /Team/)
  assert.equal(document.querySelectorAll('.fx-apps-group').length, 2)
  assert.equal(find('.fx-page-sidebar [data-filter="connected"] .fx-side-count').textContent, '1')
  find('[data-filter="connected"]').click()
  assert.equal(document.querySelectorAll('.fx-apps-row').length, 1)
  assert.match(find('.fx-apps-row').textContent!, /Alpha/)
  find('[data-filter="disconnected"]').click()
  assert.match(find('.fx-apps-row').textContent!, /Beta/)
  find('[data-filter="category:其他"]').click()
  assert.equal(find('h1').textContent, '其他')
  assert.equal(document.querySelectorAll('.fx-apps-group').length, 1)
  find('[data-filter="all"]').click()
  const input = find('.fx-apps-search input') as HTMLInputElement
  input.value = 'BET'
  input.dispatchEvent(new dom.window.Event('input'))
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
  assert.equal(document.querySelector('dialog input'), null)
  find('.fx-apps-row button').click()
  find('dialog .fx-apps-wide').click()
  await flush()
  assert.equal(checked, true)
  assert.match(find('.fx-apps-message').textContent, /正常/)
  input.value = ''
  input.dispatchEvent(new dom.window.Event('input'))
  find('.fx-apps-row button').click()
  find('dialog .fx-btn-danger').click()
  assert.equal(connected, true)
  find('dialog .fx-btn-danger').click()
  await flush()
  assert.equal(connected, false)
  assert.equal(find('[data-filter="disconnected"] .fx-side-count').textContent, '1')
  find('.fx-apps-row button').click()
  await flush()
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.deepEqual(assigned, ['https://example.org/authorize'])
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
  blocked = false
  find('.fx-apps-row button').click()
  assert.equal(document.querySelector('dialog[open]'), null)
  await flush()
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.deepEqual(opened, ['https://example.org/consent'])
  assert.equal(closed, true)
  assert.equal(assigned.length, 1)
  assert.match(find('.fx-apps-message').textContent, /已保存/)
  assert.match(find('.fx-apps-row').textContent, /已连接 · Team/)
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
  assert.equal(opened.length, 2)
  assert.equal(document.querySelector('dialog[open]'), null)
})
