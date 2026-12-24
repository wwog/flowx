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
  Object.assign(globalThis, { window, document, Node, Element: window.Element })
  let drags = 0
  Object.assign(window, { __FLOWX_DESKTOP__: { async startDragging() { drags++ } } })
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
  const project = { name: 'flowx', cwd: '/tmp/flowx', id: 'p', bindings: {}, self: true }
  const available = [project]
  const commands = [{ name: '/创建插件', hint: '创建插件' }]
  const provider = { name: 'Codex', id: 'codex', defaultChatMode: 'auto', modes: [
    { id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' },
    { id: 'full-access', name: '完全访问', confirmation: '确认访问' }] }
  let sent: any
  const replies: unknown[] = []
  const turn = { id: 'one', chat: 'c', status: 'running', input: { text: '测试', images: [] }, items: [] }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url === '/api/file-picker/list') {
      assert.equal(new Headers(init.headers).get('x-flowx-file-picker'), '1')
      const { mode, path = '/home' } = JSON.parse(String(init.body))
      const entries = path === '/home' ? [{ name: 'demo', path: '/home/demo', directory: true }]
        : mode === 'file' ? [{ name: 'a b.ts', path: '/home/demo/a b.ts', directory: false }] : []
      return Response.json({ cwd: path, parent: '/home', entries, total: entries.length })
    }
    if (url === '/api/agent/projects') {
      const { cwd } = JSON.parse(String(init.body))
      assert.equal(cwd, '/home/demo')
      available.push({ name: 'demo', cwd, id: 'demo', bindings: {}, self: false })
      return Response.json({ id: 'demo' })
    }
    if (url === '/api/agent') return Response.json({ commands, providers: [provider], sources: [{ id: 'jira', name: 'Jira' }], projects: available,
      channels: [], chats: sent ? [{ id: 'c', title: '测试', running: true, ...sent }] : [] })
    if (url === '/api/agent/sources/jira') return Response.json([{ name: 'Flow', key: 'FLOW', site: 'Team' }])
    if (url === '/api/agent/models/codex') return Response.json([
      { id: 'm', name: 'M', default: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'low' },
      { id: 'n', name: 'N', efforts: ['high'], defaultEffort: 'high' },
    ])
    if (url === '/api/agent/turns') {
      sent = JSON.parse(String(init.body))
      return Response.json({ chat: 'c', turn: turn.id })
    }
    if (url === '/api/agent/chats/c/summary') return Response.json({ startedAt: 100000, messageCount: 17, lastMessageAt: 200000 })
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/chats/c/reply') {
      replies.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true })
    }
    if (url === '/api/agent/chats/c/interrupt') return Response.json({ ok: true })
    throw Error(url)
  })
  const plugins = ['flowx-agent', 'ui-shell', 'flowx-file-picker'].map(name => ({ name, url: pathToFileURL('plugins/' + name + '/client.js').href }))
  const kernel = await boot({ plugins })
  t.after(async () => {
    for (const { context } of [...kernel.plugins.values()].reverse()) context.dispose()
    await sleep(20)
    window.close()
    for (const key of ['window', 'document', 'Node', 'Element']) Reflect.deleteProperty(globalThis, key)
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
  assert.equal(find('[data-nav]')?.dataset.nav, 'agent')
  find('[data-nav="agent"]')!.click()
  assert.match((await wait('.ag-empty p')).textContent!, /创建工作流.*创建插件.*flowx/)
  const initialStream = stream
  const click = async (selector: string) => (await wait(selector)).click()
  assert.equal(find('[aria-label="项目设置"]'), null)
  assert.equal(find('[aria-label="项目设置与绑定"]'), null)
  assert.ok(find('[aria-label="在 flowx 新建聊天"]'))
  const search = await wait('.ag-side > input[type="search"]:first-child') as HTMLInputElement
  assert.equal(search.nextElementSibling, find('.ag-side > [aria-label="新聊天"]'))
  assert.equal(find('button[aria-label="搜索对话"]'), null)
  assert.notEqual(document.activeElement, search)
  assert.equal(window.getComputedStyle(search).backgroundColor, 'rgba(0, 0, 0, 0)')
  search.focus()
  assert.equal(window.getComputedStyle(search).outlineStyle, 'none')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, '其他项目')
  search.dispatchEvent(new window.Event('input', { bubbles: true }))
  await wait('.ag-side input[value="其他项目"]')
  assert.equal(find('.ag-group'), null)
  assert.ok(find('[aria-label="已归档对话"]'))
  search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await wait('.ag-group')
  assert.equal(search.value, '')
  assert.equal(document.activeElement, search)
  search.blur()
  await click('[aria-label="添加内容"]')
  await wait('[aria-label="/创建插件"]')
  assert.equal(find('[aria-label="绑定项目"]'), null)
  await click('[aria-label="添加内容"]')
  await click('.ag-empty [aria-label="创建插件"]')
  await click('[aria-label="取消指令"]')
  assert.equal(sent, undefined)
  await click('.ag-side [aria-label="添加项目"]')
  await click('.ag-dialog [aria-label="选择文件夹"]')
  await click('.fx-file-picker [title="/home/demo"]')
  await wait('.fx-file-picker input[value="/home/demo"]')
  await click('.fx-file-picker .fx-picker-confirm:enabled')
  await wait('.ag-dialog input[value="/home/demo"]')
  assert.equal(available.length, 1)
  await click('.ag-dialog footer button:enabled')
  await wait('.ag-group .selected [aria-label="/home/demo"]')
  assert.match(find('.ag-empty p')!.textContent!, /实现新功能/)
  assert.doesNotMatch(find('textarea')!.getAttribute('placeholder')!, /指令/)
  assert.ok(find('[aria-label="项目设置与绑定"]'))
  await click('[aria-label="添加内容"]')
  await wait('[aria-label="绑定项目"]')
  await click('[aria-label="引用主机文件"]')
  assert.equal(find('[aria-label="/创建插件"]'), null)
  await click('.fx-file-picker [title="/home/demo/a b.ts"]')
  await click('.fx-file-picker .fx-picker-confirm:enabled')
  await sleep(15)
  assert.equal((find('textarea') as HTMLTextAreaElement).value, '文件路径 "/home/demo/a b.ts"\n')
  assert.equal(sent, undefined)
  await click('.ag-side [aria-label="/tmp/flowx"]')
  await wait('.ag-group .selected [aria-label="/tmp/flowx"]')
  assert.equal(find('[aria-label="项目设置与绑定"]'), null)
  assert.equal(find('.ag-group .selected [aria-label="项目设置"]'), null)
  await click('.ag-group [aria-label="/home/demo"] ~ [aria-label="项目设置"]')
  const projects = await wait('.ag-dialog [role=combobox][aria-label="Jira 项目"]')
  assert.equal(find('.ag-dialog p')!.textContent, '/home/demo')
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
  assert.equal(calls.includes('/api/agent/projects/demo/binding'), false)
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
  const rect = () => new window.DOMRect(10, 0, 328, 28)
  slider.getBoundingClientRect = rect
  const pointer = (type: string, clientX = 24, pointerId = 1) => slider.dispatchEvent(new window.PointerEvent(type,
    { bubbles: true, cancelable: true, button: 0, pointerId, clientX }))
  const key = (key: string) => slider.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  assert.equal(pointer('pointerdown', 29), false)
  const track = await wait('.ag-effort.dragging')
  pointer('pointermove', 360, 2)
  pointer('pointerup', 360, 2)
  await sleep(15)
  assert.equal(slider.valueAsNumber, 0)
  assert.ok(track.classList.contains('dragging'))
  for (const value of [0.8, 1.2, 1.65, 2.45]) {
    pointer('pointermove', 29 + Math.round(value * 100))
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
  extended.getBoundingClientRect = rect
  extended.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 324 }))
  await wait('.ag-effort.dragging')
  extended.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientX: 234 }))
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
  assert.equal(find('[aria-label="权限模式"]')!.textContent, '帮我批准')
  find('[aria-label="权限模式"]')!.click()
  ;(await wait('[aria-label="由我批准"]')).click()
  await wait('[aria-label="权限模式"][aria-expanded="false"]')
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
  assert.equal(find('.ag-chat .ag-workflow'), null)
  for (const selector of ['.ag-group > .ag-row', '.ag-nested .ag-chat', '.ag-tree > .ag-chat']) {
    assert.ok(find(selector + ' .ag-label [data-scroll-title] bdi'))
    assert.ok(!find(selector + ' .ag-label')!.hasAttribute('title'))
  }
  const chatLabel = find('.ag-nested .ag-chat .ag-label')!
  chatLabel.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 150 }))
  const pin = await wait('.ag-chat-menu [aria-label="置顶"]:enabled')
  assert.ok(find('.ag-chat-menu [aria-label="重命名"]:disabled'))
  assert.ok(find('.ag-chat-menu [aria-label="归档"]:disabled'))
  pin.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(15)
  const sidebar = find('.fx-page-sidebar')!
  sidebar.getBoundingClientRect = () => new window.DOMRect(0, 80, 300, 600)
  sidebar.closest('.fx-shell-nav')!.getBoundingClientRect = () => new window.DOMRect(0, 0, 310, 700)
  chatLabel.getBoundingClientRect = () => new window.DOMRect(20, 649, 200, 31)
  chatLabel.closest('.ag-row')!.getBoundingClientRect = () => new window.DOMRect(8, 649, 282, 31)
  const compose = find('.ag-compose')!
  compose.getBoundingClientRect = () => new window.DOMRect(350, 570, 450, 110)
  const height = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'offsetHeight')!
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() {
    return this.matches('[role=tooltip]') ? 90 : height.get!.call(this)
  } })
  chatLabel.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
  const tip = await wait('[role=tooltip]')
  assert.equal(parseFloat(tip.style.left), 290 + 8, 'anchor to the full row including its actions')
  assert.equal(parseFloat(tip.style.top), 680 - 90, 'keep the tooltip beside the last row')
  assert.equal(parseFloat(tip.style.top) + parseFloat(tip.style.getPropertyValue('--tip-anchor')), 649 + 31 / 2)
  assert.equal(chatLabel.getAttribute('aria-describedby'), tip.id)
  assert.match(tip.textContent!, /会话开始.*消息条数17.*最后消息/)
  assert.doesNotMatch(tip.textContent!, /测试/)
  compose.dispatchEvent(new window.Event('scroll'))
  assert.equal(find('[role=tooltip]'), tip)
  sidebar.dispatchEvent(new window.Event('scroll'))
  assert.equal(find('[role=tooltip]'), null)
  assert.ok(!chatLabel.hasAttribute('aria-describedby'))
  // A clipped row points to the visible portion, not the part above the scrollport.
  find('.ag-tree')!.getBoundingClientRect = () => new window.DOMRect(8, 250, 282, 430)
  chatLabel.closest('.ag-row')!.getBoundingClientRect = () => new window.DOMRect(8, 231, 282, 31)
  chatLabel.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
  const clipped = await wait('[role=tooltip]')
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', height)
  assert.equal(parseFloat(clipped.style.top), 256 - 90 / 2)
  assert.equal(clipped.style.getPropertyValue('--tip-anchor'), '45px')
  chatLabel.dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true }))
  assert.equal(find('[role=tooltip]'), null)
  assert.equal(find('.ag-head')!.textContent, '测试')
  assert.equal(find('.ag-head [data-scroll-title] bdi')!.textContent, '测试')
  assert.equal(find('.ag-head [title]'), null)
  assert.equal(find('.ag-head [aria-label="新建聊天"]'), null)
  const press = (selector: string) => find(selector)!.dispatchEvent(new window.MouseEvent('mousedown', {
    bubbles: true, cancelable: true, clientY: 20,
  }))
  assert.equal(press('.ag-head > span'), false)
  assert.equal(press('.ag-head .ag-spacer'), false)
  assert.equal(press('.ag-side [aria-label="新聊天"] svg'), true)
  assert.equal(drags, 2)
  assert.equal(window.getComputedStyle(find('.ag-head')!).userSelect, 'none')
  const selected = () => document.querySelectorAll('.ag-side .selected').length
  assert.equal(selected(), 1)
  find('.ag-tree > .ag-chat .ag-label')!.click()
  await wait('.ag-tree > .ag-chat.selected')
  assert.equal(selected(), 1)
  find('.ag-nested .ag-chat .ag-label')!.click()
  await wait('.ag-nested .ag-chat.selected')
  assert.equal(selected(), 1)
  assert.equal(window.getComputedStyle(find('.ag-nested .ag-chat .ag-label')!).paddingLeft, '24px')
  assert.equal((await wait('.ag-working .ag-shimmer')).textContent, '正在思考')
  assert.equal(stream, initialStream, 'moving from project selection into a chat keeps the page connection')
  assert.equal(stream.closed, false)
  stream.send('turn', { turn: { ...turn, items: [{ id: 'i', type: 'message', text: '**你好** <iframe>' }] }, requests: [] })
  assert.equal((await wait('.ag-message strong')).textContent, '你好')
  assert.equal(find('iframe'), null)
  assert.equal(find('.ag-working')!.textContent, '正在思考')
  const lookup = { id: 'lookup', type: 'activity', text: '管理工作流', status: 'failed', detail: '未找到节点' }
  stream.send('turn', { turn: { ...turn, items: [lookup] }, requests: [] })
  ;(await wait('[aria-label="已调用 1 次工具 · 1 项未成功"]')).click()
  ;(await wait('[aria-label="管理工作流 · 失败"]')).click()
  assert.equal((await wait('.ag-output pre')).textContent, '未找到节点')
  const activity = { id: 'command', type: 'activity', text: '/bin/zsh -lc "pnpm test"', action: { type: 'command' } }
  const items = [
    { id: 'msg', type: 'message', phase: 'commentary', text: '检查配置' },
    { id: 'read', type: 'activity', text: 'cat package.json', action: { type: 'read', target: 'package.json' } },
    { id: 'search', type: 'activity', text: 'rg dialog', action: { type: 'search', target: 'dialog' } },
    { ...activity, status: 'inProgress', detail: 'first' },
  ]
  const updates = [...items.slice(0, -1), { ...activity, detail: 'first\nsecond', status: 'completed', exitCode: 0 }]
  const split = [...updates, { id: 'msg2', type: 'message', text: '继续验证' }, { ...activity, id: 'second', status: 'completed' }]
  stream.send('turn', { turn: { ...turn, items: split }, requests: [] })
  await wait('[aria-label="已运行 1 条命令"]')
  assert.deepEqual(Array.from(document.querySelectorAll('.ag-group-label'), el => el.textContent),
    ['已读取 1 个文件、搜索 1 次、运行 1 条命令', '已运行 1 条命令'])
  assert.equal(find('.ag-activity'), null)
  assert.equal(document.querySelectorAll('.ag-message').length, 2)
  assert.equal(find('.ag-working')!.textContent, '正在思考')
  stream.send('turn', { turn: { ...turn, items }, requests: [] })
  const group = await wait('.ag-group-toggle[aria-expanded=false] .ag-shimmer')
  assert.equal(group.textContent, '正在运行命令')
  assert.equal(find('.ag-activity'), null)
  assert.equal(find('.ag-working'), null)
  group.click()
  await wait('.ag-activity-row.active')
  assert.equal(find('.ag-activity-row.active .ag-shimmer')!.textContent, '正在运行 pnpm test')
  assert.deepEqual(Array.from(document.querySelectorAll('.ag-summary'), el => el.textContent),
    ['已读取 package.json', '已对“dialog”进行搜索', '正在运行 pnpm test'])
  assert.equal(find('.ag-message > button'), null)
  assert.equal(find('.ag-messages summary'), null)
  find('.ag-activity-row.active')!.click()
  assert.equal((await wait('.ag-panel header')).textContent, 'Shell')
  assert.equal(find('.ag-command')!.textContent, '$ pnpm test')
  assert.equal(find('.ag-output pre')!.textContent, 'first')
  const request = { id: 'req', kind: 'command', title: '允许 Codex 运行此命令吗？', reason: '测试', detail: activity.text }
  stream.send('turn', { turn: { ...turn, items: updates }, requests: [{ ...request, sessionHint: '运行相同命令' }] })
  const options = await wait('[aria-label="审批选项"]')
  assert.equal(find('.ag-activity-row.active'), null)
  assert.equal(find('.ag-working')!.textContent, '等待批准')
  assert.equal(find('.ag-shimmer'), null)
  assert.equal(find('.ag-panel footer')!.textContent, '成功')
  assert.equal(find('.ag-output pre')!.textContent, 'first\nsecond')
  assert.ok(find('[aria-label="复制命令"]') && find('[aria-label="复制输出"]'))
  find('[aria-label="复制输出"]')!.click()
  const copy = await wait('dialog.fx-modal textarea[readonly]') as HTMLTextAreaElement
  assert.equal(copy.value, 'first\nsecond')
  assert.equal(copy.selectionEnd, copy.value.length)
  find('dialog.fx-modal button')!.click()
  assert.equal(find('.ag-request pre')!.textContent, activity.text)
  options.click()
  await wait('.ag-split .ag-popup')
  options.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await wait('.ag-split [aria-expanded=false]')
  assert.equal(replies.length, 0)
  options.click()
  ;(await wait('[aria-label="允许这次对话"]')).click()
  await wait('.ag-split button:disabled')
  assert.deepEqual(replies, [{ request: 'req', accept: true, scope: 'session', answers: {} }])
  stream.send('turn', { turn: { ...turn, items }, requests: [{ ...request, id: 'once', itemId: activity.id }] })
  const once = await wait('[aria-label="允许这次"]:enabled')
  assert.equal(find('.ag-result')!.textContent, '等待批准')
  assert.equal(find('.ag-group-label')!.textContent, '等待批准')
  assert.equal(find('.ag-panel footer')!.textContent, '等待批准')
  once.click()
  assert.equal(find('[aria-label="审批选项"]'), null)
  assert.deepEqual(replies.at(-1), { request: 'once', accept: true, scope: 'once', answers: {} })
  stream.send('turn', { turn: { ...turn, items: updates }, requests: [{
    id: 'net', kind: 'network', title: '允许 Codex 访问互联网吗？', summary: '访问互联网',
    detail: '{"network":{"enabled":true}}', sessionHint: '本对话后续可使用相同权限',
  }] })
  const more = await wait('[aria-label="查看详情"]')
  assert.equal(find('.ag-request pre'), null)
  more.click()
  assert.match((await wait('.ag-request pre')).textContent!, /network/)
  find('[aria-label="拒绝"]')!.click()
  await wait('.ag-deny:disabled')
  assert.deepEqual(replies.at(-1), { request: 'net', accept: false, answers: {} })
  stream.send('turn', { turn: { ...turn, items: updates }, requests: [{ id: 'question', questions: [], title: '选择城市' }] })
  await wait('[aria-label="选择城市"]')
  assert.equal(find('.ag-working')!.textContent, '等待你的回答')
  stream.send('turn', { turn: { ...turn, items: [...updates, { id: 'answer', type: 'message', text: '处理', phase: 'final_answer' }] }, requests: [] })
  assert.equal((await wait('.ag-working .ag-shimmer')).textContent, '正在回复')
  find('[aria-label="停止"]')!.click()
  assert.ok(calls.includes('/api/agent/chats/c/interrupt'))
  stream.send('turn', { turn: { ...turn, status: 'completed', items: [
    ...updates, { id: 'answer', type: 'message', text: '已完成', phase: 'final_answer' },
  ] }, requests: [] })
  const steps = await wait('[aria-label="查看工作过程"]')
  assert.equal(find('.ag-working'), null)
  assert.equal(find('.ag-shimmer'), null)
  assert.equal(find('.ag-activity'), null)
  assert.equal(find('.ag-message')!.textContent, '已完成')
  assert.equal(document.querySelectorAll('.ag-message > button').length, 1)
  steps.click()
  await wait('.ag-process .ag-activity')
  assert.equal(document.querySelectorAll('.ag-message > button').length, 1)
  find('[data-nav="plugins"]')!.click()
  assert.equal(find('.ag-side'), null)
  assert.equal(stream.closed, true)
  await click('[data-nav="settings"]')
  await click('[data-section="agent"]')
  await wait('.fx-settings section .fx-pref-row')
  const rows = document.querySelectorAll('.fx-settings section .fx-pref-row')
  assert.equal(rows[0]!.querySelector('p')!.textContent, '/tmp/flowx')
  assert.equal(rows[0]!.querySelector('button'), null)
  assert.equal(rows[1]!.querySelector('button')!.textContent, '项目设置')
})
