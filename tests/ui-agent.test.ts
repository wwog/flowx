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
  // jsdom has the dialog element but lacks its top-layer methods.
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  // Synthetic pointer events have no active hardware pointer in jsdom.
  t.mock.method(window.HTMLInputElement.prototype, 'setPointerCapture', () => {})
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
  const commands = [{ name: '/创建插件', hint: '创建插件' }]
  const provider = { name: 'Codex', id: 'codex', modes: [{ id: 'ask', name: '由我批准' },
    { id: 'full-access', name: '完全访问', confirmation: '确认访问' }] }
  let sent: any
  const turn = { id: 'one', chat: 'c', status: 'running', input: { text: '测试', images: [] }, items: [] }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url === '/api/agent') return Response.json({ commands, providers: [provider], sources: [{ id: 'jira', name: 'Jira' }], projects: [project],
      chats: sent ? [{ id: 'c', title: '测试', running: true, ...sent }] : [] })
    if (url === '/api/agent/sources/jira') return Response.json([{ name: 'Flow', key: 'FLOW', site: 'Team' }])
    if (url === '/api/agent/models/codex') return Response.json([
      { id: 'm', name: 'M', default: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'low' },
      { id: 'n', name: 'N', efforts: ['high'], defaultEffort: 'high' },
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
  ;(await wait('[aria-label="项目设置"]')).click()
  const projects = await wait('.ag-dialog [role=combobox][aria-label="Jira 项目"]')
  assert.equal(projects.textContent, '选择项目或在下方填写')
  assert.equal(find('.ag-dialog select'), null)
  projects.click()
  assert.equal(document.activeElement, projects)
  assert.equal(find('.ag-dialog [role=option][aria-selected=true]')?.textContent, projects.textContent)
  find('.ag-dialog [role=option]:last-child')!.click()
  await wait('[aria-label="Jira 项目编号"][value="FLOW"]')
  assert.equal(projects.textContent, 'Flow · FLOW · Team')
  assert.equal(find('[role=listbox]'), null)
  projects.click()
  projects.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(projects.getAttribute('aria-expanded'), 'false')
  assert.ok(find('dialog[open]'))
  assert.equal(calls.includes('/api/agent/projects/p/binding'), false)
  find('.ag-dialog [aria-label="关闭"]')!.click()
  ;(await wait('[aria-label="模型与推理强度"]')).click()
  ;(await wait('[aria-label="选择模型"]')).click()
  ;(await wait('[aria-label="N"]')).click()
  await wait('.ag-model-name')
  assert.equal(find('[aria-label="快速模式"]'), null)
  assert.equal(find('.ag-effort'), null)
  ;(await wait('[aria-label="恢复默认设置"]')).click()
  const slider = await wait('input[aria-label="推理强度"]') as HTMLInputElement
  assert.equal(slider.max, '3')
  assert.equal(slider.step, 'any')
  assert.equal(find('[aria-label="快速模式"]'), null)
  const pointer = (type: string) => slider.dispatchEvent(new window.PointerEvent(type, { bubbles: true, button: 0 }))
  const key = (key: string) => slider.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  function drag(value: number) {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(slider, String(value))
    slider.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  pointer('pointerdown')
  const track = await wait('.ag-effort.dragging')
  for (const value of [0.8, 1.2, 1.65, 2.45]) {
    drag(value)
    await sleep(15)
    assert.equal(slider.valueAsNumber, value)
    assert.equal(Number(track.style.getPropertyValue('--level')), value / 3)
    assert.equal(slider.getAttribute('aria-valuetext'), value < 1.5 ? '中' : '高')
  }
  pointer('pointerup')
  await wait('.ag-effort:not(.dragging)')
  assert.equal(slider.valueAsNumber, 2)
  key('ArrowLeft')
  await wait('[aria-valuetext="中"]')
  key('End')
  await wait('[aria-valuetext="极高"]')
  ;(await wait('[aria-label="选择模型"]')).click()
  ;(await wait('[aria-label="最高"]')).click()
  const extended = await wait('input[aria-valuetext="最高"]') as HTMLInputElement
  extended.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await wait('.ag-effort.dragging')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(extended, '2.8')
  extended.dispatchEvent(new window.Event('input', { bubbles: true }))
  await wait('input[aria-valuetext="极高"]')
  assert.equal(extended.max, '4')
  assert.equal(extended.valueAsNumber, 2.8)
  extended.dispatchEvent(new window.PointerEvent('pointercancel', { bubbles: true }))
  await wait('.ag-effort:not(.dragging)')
  assert.equal(extended.valueAsNumber, 3)
  find('[aria-label="模型与推理强度"]')!.click()
  find('[aria-label="权限模式"]')!.click()
  ;(await wait('[aria-label="完全访问"]')).click()
  ;(await wait('[aria-label="取消"]')).click()
  assert.equal(find('[aria-label="权限模式"]')!.textContent, '由我批准')
  find('[aria-label="权限模式"]')!.click()
  ;(await wait('[aria-label="完全访问"]')).click()
  ;(await wait('[aria-label="允许完全访问"]')).click()
  await wait('.ag-unrestricted')
  assert.match(find('.fx-page-sidebar')!.textContent!, /flowx/)
  assert.match(find('.ag-empty')!.textContent!, /flowx/)
  const input = find('textarea') as HTMLTextAreaElement
  function type(text: string) {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  type('/')
  await wait('#ag-command-0')
  assert.equal(find('#ag-command-1'), null)
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await wait('#ag-command-0[aria-selected=true]')
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  const cancel = await wait('[aria-label="取消指令"]')
  assert.equal(input.value, '/创建插件 ')
  assert.equal(sent, undefined)
  cancel.click()
  await sleep(15)
  assert.equal(input.value, '')
  type('/创')
  ;(await wait('#ag-command-0')).click()
  await wait('.ag-hint')
  assert.equal(input.value, '/创建插件 ')
  type('测试')
  ;(await wait('[aria-label="发送"]:enabled')).click()
  await wait('[aria-label="停止"]')
  assert.deepEqual(sent, { text: '测试', provider: 'codex', effort: 'xhigh', model: 'm', project: 'p', mode: 'full-access', images: [] })
  await wait('.ag-nested .ag-chat.selected')
  const selected = () => document.querySelectorAll('.ag-side .selected').length
  assert.equal(selected(), 1)
  find('.ag-tree > .ag-chat .ag-label')!.click()
  await wait('.ag-tree > .ag-chat.selected')
  assert.equal(selected(), 1)
  find('.ag-nested .ag-chat .ag-label')!.click()
  await wait('.ag-nested .ag-chat.selected')
  assert.equal(selected(), 1)
  assert.equal(window.getComputedStyle(find('.ag-nested .ag-chat .ag-label')!).paddingLeft, '24px')
  stream.send('turn', { turn: { ...turn, items: [{ id: 'i', type: 'message', text: '**你好** <iframe>' }] }, requests: [] })
  assert.equal((await wait('.ag-message strong')).textContent, '你好')
  assert.equal(find('iframe'), null)
  find('[aria-label="停止"]')!.click()
  assert.ok(calls.includes('/api/agent/chats/c/interrupt'))
  find('[data-nav="plugins"]')!.click()
  assert.equal(find('.ag-side'), null)
  assert.equal(stream.closed, true)
})
