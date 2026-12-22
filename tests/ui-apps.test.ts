/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
// @ts-expect-error browser kernel has no type declarations
import { boot } from '../packages/client-kernel/src/kernel.js'

test('Apps filters, validates token forms, probes, disconnects and supports optional OAuth', async t => {
  const dom = new JSDOM('<div id="flowx-root"></div>', { url: 'http://localhost/#apps/connected' })
  const assigned: string[] = []
  const window = {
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
  let expired = false
  let connected = true
  let bound = false
  let checked = false
  const icon = { path: 'M0 0h1v1Z', color: '#888' }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps') return Response.json([
      { id: 'one', name: 'Alpha', category: '项目管理', icon, status: expired ? 'expired' : connected ? 'connected' : 'disconnected', label: 'Team', oauth: true },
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
    assert.equal(url, '/api/apps/one/connect')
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
  find('dialog .fx-apps-wide').click()
  await flush()
  assert.deepEqual(assigned, ['https://example.org/authorize'])
  find('[data-nav="plugins"]').click()
  assert.equal(document.querySelector('.fx-apps'), null)
  assert.equal(document.querySelector('.fx-apps-filter'), null)
  expired = true
  find('[data-nav="apps"]').click()
  await flush()
  find('[data-filter="attention"]').click()
  assert.equal(document.querySelectorAll('.fx-apps-row').length, 1)
  assert.match(find('.fx-apps-row').textContent!, /授权已过期/)
})
