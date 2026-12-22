/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { sleep } from './helpers.ts'
// @ts-expect-error client kernel is a JS module
import { boot } from '../packages/client-kernel/src/kernel.js'

test('Agent mounts its project tree, sends with the selected model, handles SSE, and releases its sidebar', async t => {
  const dom = new JSDOM('<div id="flowx-root"></div>', { url: 'http://localhost' })
  const { window } = dom
  const { document, Node } = window
  Object.assign(globalThis, { window, document, Node })
  class Stream extends window.EventTarget {
    closed = false
    constructor() {
      super()
      stream = this
    }
    close() { this.closed = true }
    send(name: string, data: unknown) {
      this.dispatchEvent(new window.MessageEvent(name, { data: JSON.stringify(data) }))
    }
  }
  let stream!: Stream
  Object.assign(window, { EventSource: Stream })
  const project = { name: 'flowx', cwd: '/tmp/flowx', id: 'p', bindings: {} }
  const provider = { name: 'Codex', id: 'codex', modes: [{ id: 'ask', name: '由我批准' }] }
  let sent: any
  const turn = { id: 'one', chat: 'c', status: 'running', input: { text: '测试', images: [] }, items: [] }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url === '/api/agent') return Response.json({ providers: [provider], sources: [], projects: [project],
      chats: sent ? [{ id: 'c', title: '测试', running: true, ...sent }] : [] })
    if (url === '/api/agent/models/codex') return Response.json([
      { id: 'm', name: 'M', default: true, efforts: ['low', 'xhigh'], defaultEffort: 'low' },
    ])
    if (url === '/api/agent/turns') {
      sent = JSON.parse(String(init.body))
      return Response.json({ chat: 'c', turn: turn.id })
    }
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/chats/c/interrupt') return Response.json({ ok: true })
    throw Error(url)
  })
  const plugins = ['flowx-agent', 'ui-shell'].map(name => ({ name, url: pathToFileURL('plugins/' + name + '/client.js').href }))
  const kernel = await boot({ plugins })
  t.after(async () => {
    for (const { context } of [...kernel.plugins.values()].reverse()) context.dispose()
    await sleep(20)
    window.close()
    for (const key of ['window', 'document', 'Node']) Reflect.deleteProperty(globalThis, key)
  })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  async function wait(selector: string) {
    for (let i = 0; i < 100; i++) {
      const node = find(selector)
      if (node) return node
      await sleep(15)
    }
    assert.fail(selector + ' not found: ' + document.body.textContent?.slice(-400))
  }
  assert.equal(calls.length, 0)
  find('[data-nav="agent"]')!.click()
  ;(await wait('[aria-label="模型与推理强度"]')).click()
  ;(await wait('[aria-label="极高"]')).click()
  assert.match(find('.fx-page-sidebar')!.textContent!, /flowx/)
  assert.match(find('.ag-empty')!.textContent!, /flowx/)
  const input = find('textarea')!
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '测试')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  ;(await wait('[aria-label="发送"]:enabled')).click()
  await wait('[aria-label="停止"]')
  assert.deepEqual(sent, { text: '测试', provider: 'codex', effort: 'xhigh', model: 'm', project: 'p', mode: 'ask', images: [] })
  stream.send('turn', { turn: { ...turn, items: [{ id: 'i', type: 'message', text: '**你好** <iframe>' }] }, requests: [] })
  assert.equal((await wait('.ag-message strong')).textContent, '你好')
  assert.equal(find('iframe'), null)
  find('[aria-label="停止"]')!.click()
  assert.ok(calls.includes('/api/agent/chats/c/interrupt'))
  find('[data-nav="plugins"]')!.click()
  assert.equal(find('.fx-page-sidebar'), null)
  assert.equal(stream.closed, true)
})
