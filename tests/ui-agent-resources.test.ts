/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'
// @ts-expect-error The browser client is plain JS.
import { destination } from '../plugins/flowx-agent/client.modules/resources.js'

test('Markdown destinations distinguish file positions from URL fragments and escaped filename characters', () => {
  for (const ref of ['/tmp/a.ts:2:3-4:5', 'file:///tmp/a.ts#L2C3-L4C5', 'sandbox:/tmp/a.ts#L2C3-L4C5']) {
    assert.deepEqual(destination(ref), { path: '/tmp/a.ts', directory: false, line: 2, column: 2, endLine: 4, endColumn: 4 })
  }
  assert.deepEqual(destination('src/a%23b%20c.ts#L12'), { path: 'src/a#b c.ts', directory: false, line: 12 })
  assert.deepEqual(destination('file://localhost/tmp/a%3A1'), { path: '/tmp/a:1', directory: false })
  assert.deepEqual(destination('docs/'), { path: 'docs/', directory: true })
  const url = 'https://example.org/a.png?q=b#L21'
  assert.deepEqual(destination(url), { url })
  const src = 'data:image/png;base64,AA=='
  assert.deepEqual(destination(src, true), { src })
  assert.equal(destination(src), undefined)
  for (const href of ['javascript:alert(1)', 'javascript:42', 'javascript%3Aalert(1)', 'data:text/html,hi', 'data:image/svg+xml;base64,YQ==',
    'https://user:secret@example.org', 'file://server/share', '//host/file', 'a%00b.png', 'a%2fb.png', 'a%5Cb', '#id']) {
    assert.equal(destination(href, true), undefined, href)
  }
})

test('full view keeps the active chat, its draft, stream and resource tabs across sizes', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  const project = { id: 'p', name: 'project', cwd: '/tmp/project', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: 'p', provider: 'test', mode: 'ask', title: '读取文件' }
  const turns = [{ id: 'past', chat: 'c', status: 'completed', input: { text: '之前的文件' },
    items: [{ id: 'answer', type: 'message', text: '处理完成' }] }]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [] })
    if (url === '/api/agent/models/test') return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [] })
    if (url.startsWith('/flowx/storage/')) return Response.json({})
    throw Error(url)
  })
  const resize = (size: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: size })
    window.dispatchEvent(new window.Event('resize'))
  }
  resize(1280)
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-resource-browser'])
  kernel.get('shell').navigate('agent', { chat: 'c', project: 'p' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const click = (name: string) => find('button[aria-label="' + name + '"]').click()
  await waitFor(() => find('.ag-messages')?.textContent?.includes('处理完成'))
  const thread = find('.ag-messages')
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  thread.scrollTop = 55
  click('打开资源浏览器')
  const start = find('.rb-launch input')
  resize(900)
  await waitFor(() => find('.ag-floating .ag-compact'))
  assert.equal(find('.rb-chat-tab').hidden, false)
  assert.equal(find('.rb-chat-tab').textContent, chat.title)
  assert.equal(find('.ag-floating textarea'), input)
  assert.equal(document.activeElement, start)
  resize(1280)
  await waitFor(() => !find('.ag-floating'))
  assert.equal(find('.rb-chat-tab').hidden, true)
  assert.equal(find('.ag-messages'), thread)
  assert.equal(thread.scrollTop, 55)
  click('展开到完整视图')
  await waitFor(() => find('.ag-floating .ag-compact'))
  assert.equal(find('.rb-chat-tab').textContent, chat.title)
  assert.equal(find('.rb-chat-tab').querySelector('button'), null)
  assert.equal(find('main').inert, false)
  assert.equal(find('.rb-tabs').children.length, 1)
  assert.equal(document.activeElement, start)
  const tools = () => Array.from(document.querySelectorAll<HTMLElement>('.rb-tiles button'), b => b.dataset.tool)
  assert.deepEqual(tools(), ['page', 'folder', 'terminal'])
  click('更多工具和快捷入口选项')
  click('自定义快捷入口')
  assert.deepEqual(tools(), ['page', 'folder', 'terminal'])
  click('取消固定网页')
  find('[data-tool="folder"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  click('完成')
  assert.deepEqual(tools(), ['terminal', 'folder'])
  click('更多工具和快捷入口选项')
  click('恢复默认设置')
  assert.deepEqual(tools(), ['page', 'folder', 'terminal'])
  assert.equal(find('.ag-thread').hasAttribute('inert'), true)
  input.focus()
  const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
  set.call(input, '待发送的内容')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => find('.ag-show-history .ag-head button'))
  assert.ok(!find('.ag-thread').hasAttribute('inert'))
  for (const size of [910, 1320, 930, 1280]) {
    resize(size)
    assert.equal(find('.fx-shell-nav').inert, false)
    assert.equal(find('.rb-panel').dataset.panelCover, 'main')
    assert.equal(input, find('.ag-floating textarea'))
    assert.equal(document.activeElement, input)
    assert.equal(thread, find('.ag-messages'))
    assert.equal(thread.scrollTop, 55)
  }
  click('收起消息')
  await waitFor(() => !find('.ag-show-history'))
  click('退出完整视图')
  await waitFor(() => !find('.ag-floating'))
  assert.equal(input, find('.ag-box textarea'))
  assert.equal(input.value, '待发送的内容')
  assert.equal(thread.scrollTop, 55)
  click('展开到完整视图')
  click('返回聊天')
  await waitFor(() => find('.rb-panel').hidden)
  assert.equal(input.value, '待发送的内容')
  click('打开资源浏览器')
  assert.equal(find('.rb-launch input'), start)
  click('展开到完整视图')
  find('[data-tool="page"]').click()
  await waitFor(() => !find('.ag-floating'))
  assert.equal(document.activeElement, find('.rb-address input'))
  assert.equal(find('.rb-chat-tab').hidden, false)
  click('返回聊天')
  assert.equal(document.activeElement, input)
})

test('Agent read activities link only the filename and resolve each live or recorded step in its working directory', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  const project = { id: 'p', name: 'project', cwd: '/tmp/project', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '读取文件' }
  const command = { id: 'cmd', type: 'activity', text: 'cat ui-agent.test.ts', status: 'completed',
    action: { type: 'command' }, detail: 'output' }
  const turns = [
    { id: 'past', chat: 'c', status: 'completed', input: { text: '之前的文件' },
      items: [command, { id: 'answer', type: 'message', text: '完成' }] },
    { id: 'live', chat: 'c', status: 'running', input: { text: '当前文件' }, items: [
      { ...command, id: 'multi', action: { type: 'command', cwd: '/tmp/project/tools/', steps: [
        { type: 'read', path: '../src/图 #1%20.ts' }, { type: 'read', path: '/tmp/other/ui-agent.test.ts' },
        { type: 'search', target: 'link' },
      ] } },
      { ...command, id: 'skill', action: { type: 'read', path: '/home/.codex/skills/example/SKILL.md' } },
      { ...command, id: 'now', status: 'inProgress', action: { type: 'read', path: 'tests/ui-agent.test.ts' } },
    ] },
  ]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [] })
    if (url === '/api/agent/models/test') return Response.json([])
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [] })
    if (url.endsWith('/activity-order')) return Response.json([{ id: 'cmd',
      action: { type: 'read', cwd: '/tmp/past', path: 'lib/ui-agent.test.ts', target: 'ui-agent.test.ts' } }])
    if (url.startsWith('/flowx/storage/')) return Response.json({})
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-resource-browser'])
  const opened: string[] = []
  t.mock.method(kernel.get('resourceBrowser'), 'open', ({ path }: { path: string }) => opened.push(path))
  kernel.get('shell').navigate('agent', { chat: 'c', project: 'p' })
  const get = (selector: string) => waitFor(() => document.querySelector<HTMLElement>(selector), selector)
  const group = await get('.ag-group-toggle')
  group.click()
  await get('.ag-activity-row.active [role=link]')
  const feed = await get('.ag-messages')
  feed.scrollTop = 56
  const links = [...feed.querySelectorAll<HTMLElement>('.ag-activity-row [role=link]')]
  const paths = ['/tmp/project/src/图 #1%20.ts', '/tmp/other/ui-agent.test.ts', '/tmp/project/tests/ui-agent.test.ts']
  assert.deepEqual(links.map(link => link.dataset.resourceHint), paths)
  for (const link of links) {
    const row = link.closest<HTMLElement>('.ag-activity-row')!
    assert.equal(row.querySelector('.ag-chevron, [aria-expanded]'), null)
    assert.ok(!row.matches('button, [aria-expanded]'))
    row.click()
  }
  assert.deepEqual(opened, [])
  links[0].dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
  assert.equal((await get('.ag-resource-tip')).textContent, paths[0])
  for (const link of links) link.click()
  assert.deepEqual(opened, paths)
  assert.equal(document.querySelector('.ag-resource-tip, .ag-panel'), null)
  assert.equal(group.getAttribute('aria-expanded'), 'true')
  assert.equal(feed.scrollTop, 56)
  assert.equal(feed.querySelectorAll('.ag-activity-row .ag-chevron').length, 2)
  ;(await get('.ag-steps')).click()
  const history = await get('.ag-process [role=link]')
  assert.equal(history.textContent, 'ui-agent.test.ts')
  history.click()
  assert.equal(opened.at(-1), '/tmp/past/lib/ui-agent.test.ts')
  assert.equal(feed.querySelector('.ag-process .ag-chevron, .ag-panel'), null)
})

test('Edited file rows open the saved turn diff in a resource tab and offer the current file separately', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  const project = { id: 'p', name: 'project', cwd: '/tmp/project', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '文件改动' }
  const changes = ['src/图 #1%20.ts', 'two.js', 'three.md', '../four.ts', 'lib/five.ts']
    .map(path => ({ path, added: 2, removed: 1 }))
  const turns = [
    { id: 'stopped', chat: 'c', status: 'interrupted', input: { text: '停止' }, items: [], changes: changes.slice(1, 2) },
    { id: 'done', chat: 'c', status: 'completed', input: { text: '编辑' }, changes,
      items: [{ id: 'answer', type: 'message', text: '完成' }] },
  ]
  const previews: { turn: string; index: number }[] = []
  const files: string[] = []
  let pending: AbortSignal | undefined
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [] })
    if (url === '/api/agent/models/test') return Response.json([])
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [] })
    if (url.startsWith('/flowx/storage/')) return Response.json({})
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/file-preview')) {
      previews.push(body)
      if (body.index === 2) {
        pending = init.signal!
        return new Promise<Response>((_, reject) => pending!.addEventListener('abort', () => reject(Error('aborted'))))
      }
      return Response.json({ lines: [['+', 7, 'const saved = ' + body.index]] })
    }
    if (url === '/api/file-picker/list') return Response.json({ cwd: body.path, entries: [], total: 0 })
    if (url === '/api/resources/file') {
      files.push(body.path)
      if (body.path.endsWith('/two.js')) return Response.json({ error: { message: '文件不存在' } }, { status: 404 })
      return Response.json({ image: 'data:image/png;base64,AAAA' })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-resource-browser'])
  kernel.get('shell').navigate('agent', { chat: 'c', project: 'p' })
  const get = (selector: string) => waitFor(() => document.querySelector<HTMLElement>(selector), selector)
  const current = '.rb-content > .rb-pane:not([hidden]) '
  const more = await get('.ag-change-more')
  const feed = await get('.ag-messages')
  feed.scrollTop = 64
  const rows = () => [...feed.querySelectorAll<HTMLElement>('.ag-message .ag-change-row')]
  assert.equal(rows().length, 3)
  const [first, second] = rows()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  second.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  t.mock.timers.tick(800)
  second.dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
  first.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  t.mock.timers.tick(999)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(feed.querySelector('.ag-diff'), null)
  assert.deepEqual(previews, [])
  t.mock.timers.tick(1)
  t.mock.timers.reset()
  await get('.ag-diff-line')
  assert.ok(document.querySelector<HTMLElement>('.rb-panel')!.hidden)
  first.querySelector<HTMLElement>('.ag-change-stats span')!.click()
  assert.equal((await get(current + '.ag-review code')).textContent, 'const saved = 0')
  assert.equal(feed.querySelector('.ag-diff'), null)
  assert.deepEqual(previews, [{ turn: 'done', index: 0 }])
  assert.deepEqual(files, [])
  ;(await get('.ag-review button')).click()
  await get(current + '.rb-view img')
  assert.deepEqual(files, ['/tmp/project/src/图 #1%20.ts'])
  assert.equal(document.querySelector('.ag-review'), null)
  more.click()
  await get('.ag-change-more[aria-expanded=true]')
  assert.equal(rows().length, 5)
  rows()[4].click()
  assert.equal((await get(current + '.ag-review code')).textContent, 'const saved = 4')
  assert.equal((await get(current + '.rb-crumb')).textContent, '/lib/five.ts')
  rows()[3].dispatchEvent(new window.MouseEvent('click', { bubbles: true, metaKey: true }))
  await waitFor(() => files.at(-1) === '/tmp/four.ts')
  assert.equal(document.querySelectorAll('.rb-tab').length, 3)
  ;(await get('.ag-change-row')).click()
  const deleted = await get(current + '.ag-review[aria-label="two.js"] code')
  assert.deepEqual(previews.slice(1), [{ turn: 'done', index: 4 }, { turn: 'stopped', index: 0 }])
  ;(await get(current + '.ag-review button')).click()
  await waitFor(() => document.querySelector(current + '.rb-error')?.textContent === '文件不存在')
  assert.equal(await get(current + '.ag-review code'), deleted)
  rows()[2].click()
  await waitFor(() => pending)
  ;(await get('.rb-tab [aria-label="关闭 three.md"]')).click()
  await waitFor(() => pending?.aborted)
  assert.equal(more.getAttribute('aria-expanded'), 'true')
  assert.equal(rows()[0], first)
  assert.equal(feed.scrollTop, 64)
})

test('Turn review shortens checkout labels without changing file targets and syncs undo in place', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'demo', cwd: '/Users/me/projects/demo', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '文件改动' }
  const prefix = '../../../../private/tmp/flowx-review-fix.TzktOb/flowx-marketplace/'
  const paths = ['.github/check-marketplace.ts', '.github/workflows/marketplace.yml']
  const changes = paths.map((path, i) => ({ path: prefix + path, added: i ? 3 : 10, removed: i ? 7 : 3 }))
  const turn = { id: 'two', chat: 'c', status: 'completed', input: { text: '编辑' }, changes,
    items: [{ id: 'answer', type: 'message', text: '完成' }] }
  const single = { ...turn, id: 'one', patchAction: 'undo', changes: [{ path: 'src/name.ts', added: 1, removed: 0 }] }
  const opened: string[] = []
  const requests: object[] = []
  const undo = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [] })
    if (url === '/api/agent/models/test') return Response.json([])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [single, turn], requests: [] })
    if (url.startsWith('/flowx/storage/')) return Response.json({})
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/file-preview')) return Response.json({ lines: [['+', 1, body.turn + '-' + body.index]] })
    if (url.endsWith('/file-patch')) {
      requests.push(body)
      return body.action === 'undo' ? undo.promise : Response.json({ chat: 'c', turn: 'one', patchAction: 'undo' })
    }
    if (url === '/api/resources/file') {
      opened.push(body.path)
      return Response.json({ image: 'data:image/png;base64,AAAA' })
    }
    if (url === '/api/file-picker/list') return Response.json({ cwd: body.path, entries: [], total: 0 })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-resource-browser'])
  kernel.get('shell').navigate('agent', { chat: 'c', project: 'p' })
  const get = (selector: string) => waitFor(() => document.querySelector<HTMLElement>(selector), selector)
  const first = await get('.ag-single-change')
  const feed = await get('.ag-messages')
  feed.scrollTop = 66
  assert.equal(first.querySelector('.ag-change-label > span')!.textContent, '已编辑 name.ts')
  const [, card] = feed.querySelectorAll<HTMLElement>('.ag-changes')
  assert.deepEqual(Array.from(card.querySelectorAll('.ag-change-path'), el => el.textContent), paths)
  assert.equal(card.querySelector('.ag-change-stats')!.textContent, '+13-10')
  assert.ok(card.querySelector('.ag-change-undo:disabled'))
  card.querySelector<HTMLElement>('.ag-change-view')!.click()
  await get('.rb-content .ag-review-list code')
  await waitFor(() => document.querySelectorAll('.ag-review-list code').length === 2)
  assert.deepEqual(Array.from(document.querySelectorAll('.ag-review-list code'), el => el.textContent), ['two-0', 'two-1'])
  ;(await get('.ag-review-bar button:last-child')).click()
  await waitFor(() => opened.length === 1)
  card.querySelectorAll('button.ag-change-row')[1].dispatchEvent(new window.MouseEvent('click', { ctrlKey: true, bubbles: true }))
  await waitFor(() => opened.length === 2)
  assert.deepEqual(opened, paths.map(path => '/private/tmp/flowx-review-fix.TzktOb/flowx-marketplace/' + path))
  const action = await get('.ag-change-undo:enabled')
  action.click()
  action.click()
  await get('.ag-change-undo[aria-busy=true]')
  assert.deepEqual(requests, [{ turn: 'one', action: 'undo' }])
  const filePatch = { chat: 'c', turn: 'one', patchAction: 'reapply' }
  undo.resolve(Response.json(filePatch))
  await waitFor(() => action.textContent === '重新应用' && !action.matches(':disabled'))
  action.click()
  await waitFor(() => action.textContent === '撤销')
  assert.deepEqual(requests[1], { turn: 'one', action: 'reapply' })
  stream().emit('refresh', { filePatch })
  await waitFor(() => action.textContent === '重新应用')
  assert.equal(feed.scrollTop, 66)
  assert.equal(first, document.querySelector('.ag-single-change'))
})

test('Agent previews Markdown images and opens file and web links in resource tabs without remounting the chat', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'project', cwd: '/tmp/project', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '资源' }
  const text = [
    '![预览](./assets/图%201.png) [原图](./assets/图%201.png)',
    '[**导出**](sandbox:/tmp/file (1).pdf) [代码](file:///tmp/main.ts#L12C2)',
    '[![缩略图](/tmp/thumb.svg)](https://example.org/full.png) ![远程](https://example.org/untrusted.png)',
    '![文档](doc.pdf) [危险](javascript:alert(1)) [非法](//host/file)',
    '', '标题 | 路径', '--- | ---', '目录 | [源码](src/)',
    '', '- `![预览](图.png)` 直接显示图片，点击放大。', '- `[查看效果](图.png)` 显示蓝色图片图标和链接文字。',
  ].join('\n')
  const turn = { id: 'one', chat: 'c', status: 'running', input: { text: '展示结果', sentAt: 1 },
    items: [{ id: 'answer', type: 'message', text }] }
  const files: { path: string; imageOnly?: boolean }[] = []
  const urls: string[] = []
  const roots: string[] = []
  let pending: AbortSignal | undefined
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [] })
    if (url === '/api/agent/models/test') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url.startsWith('/flowx/storage/') || url === '/api/resources/favicon') return Response.json({})
    const body = JSON.parse(String(init.body))
    if (url === '/api/file-picker/list') {
      roots.push(body.path)
      return Response.json({ cwd: body.path, entries: [], total: 0 })
    }
    assert.equal(new Headers(init.headers).get('x-flowx-resource'), '1')
    if (url === '/api/resources/file') {
      files.push(body)
      if (body.path === '/tmp/project/pending.png') {
        pending = init.signal!
        return new Promise<Response>((_, reject) => pending!.addEventListener('abort', () => reject(Error('aborted'))))
      }
      return Response.json({ image: 'data:image/png;base64,AAAA' })
    }
    if (url === '/api/resources/page') {
      urls.push(body.url)
      return Response.json({ url: body.url, content: '网页' })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-media-preview', 'flowx-resource-browser'])
  kernel.get('shell').navigate('agent', { chat: 'c', project: 'p' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const image = await wait('.ag-md img[alt=预览]')
  const feed = find('.ag-messages')
  feed.scrollTop = 72
  const panel = find('.rb-panel')
  assert.ok(panel.hidden)
  assert.deepEqual(files, [{ path: '/tmp/project/assets/图 1.png', imageOnly: true }, { path: '/tmp/thumb.svg', imageOnly: true }])
  assert.equal(find('.ag-md img[alt=远程]'), null)
  assert.equal(find('.ag-md a button'), null)
  assert.equal(find('.ag-md a')!.getAttribute('target'), null)
  assert.equal(find('.ag-md button strong').textContent, '导出')
  assert.equal(find('.ag-md button strong').closest('button')!.dataset.resourceHint, '/tmp/file (1).pdf')
  assert.equal(find('.ag-md button[data-resource-hint="/tmp/main.ts:12:2"]').textContent, '代码:12:2')
  assert.equal(find('.ag-md button[data-resource-hint="/tmp/project/doc.pdf"]').textContent, '文档')
  assert.equal(document.querySelectorAll('.ag-md a, .ag-md [role=link]').length, 7)
  assert.equal(find('.ag-md li code').textContent, '![预览](图.png)')
  const example = find('.ag-md li [role=link]')
  assert.equal(example.textContent, '查看效果')
  assert.equal(example.dataset.resourceHint, '/tmp/project/图.png')
  assert.equal(example.querySelector('path')!.getAttribute('d'), find('.ag-md-file path').getAttribute('d'))
  const original = find('.ag-md-file')
  assert.equal(original.title, '')
  assert.notEqual(original.querySelector('path')!.getAttribute('d'), find('.ag-md button[data-resource-hint$=".pdf"] path').getAttribute('d'))
  original.getBoundingClientRect = () => new window.DOMRect(100, 200, 100, 22)
  original.querySelector('svg')!.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
  assert.equal(find('.ag-resource-tip'), null)
  const tip = await wait('.ag-resource-tip[role=tooltip]')
  assert.equal(original.getAttribute('aria-describedby'), tip.id)
  assert.equal(tip.textContent, '/tmp/project/assets/图 1.png')
  assert.ok(parseFloat(tip.style.top) < 200)
  assert.equal(feed.scrollTop, 72)
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(find('.ag-resource-tip'), null)
  assert.equal(original.getAttribute('aria-describedby'), null)
  document.documentElement.setAttribute('data-fx-keyboard', '')
  original.focus()
  await wait('.ag-resource-tip')
  feed.dispatchEvent(new window.Event('scroll'))
  assert.equal(find('.ag-resource-tip'), null)
  document.documentElement.removeAttribute('data-fx-keyboard')
  image.click()
  await wait('.fx-media-viewer')
  find('[aria-label="关闭预览"]').click()
  await waitFor(() => !find('.fx-media-viewer'))
  assert.ok(panel.hidden)
  find('.ag-md-file').click()
  await wait('.rb-view img')
  assert.equal(panel.hidden, false)
  assert.equal(document.querySelectorAll('.rb-tab').length, 1)
  assert.deepEqual(files.at(-1), { path: '/tmp/project/assets/图 1.png' })
  find('.ag-md a img').click()
  await wait('.rb-page iframe')
  assert.deepEqual(urls, ['https://example.org/full.png'])
  assert.equal(document.querySelectorAll('.rb-tab').length, 2)
  find('[aria-label="收起资源浏览器"]').click()
  find('.ag-md td button').click()
  await waitFor(() => roots.includes('/tmp/project/src'))
  assert.equal(document.querySelectorAll('.rb-tab').length, 3)
  assert.equal(find('.ag-messages'), feed)
  assert.equal(feed.scrollTop, 72)

  function update(body: string) {
    stream().emit('turn', { turn: { ...turn, items: [{ ...turn.items[0], text: body }] }, requests: [] })
  }
  update(text + '\n\n![新图](pending.png)')
  await waitFor(() => pending)
  assert.equal(find('.ag-md img[alt=预览]'), image)
  assert.equal(files.length, 4)
  update(text + '\n\n![新图](done.png)')
  await wait('.ag-md img[alt=新图]')
  assert.ok(pending!.aborted)
  assert.deepEqual(files.at(-1), { path: '/tmp/project/done.png', imageOnly: true })
  const broken = find('.ag-md img[alt=新图]')
  broken.dispatchEvent(new window.Event('error'))
  const retry = await wait('.ag-md-image[data-resource-hint$="done.png"] button:not(.fx-media-thumb)')
  assert.match(retry.textContent!, /点击重试/)
  retry.click()
  await wait('.ag-md img[alt=新图]')
  assert.equal(files.filter(file => file.path.endsWith('/done.png')).length, 2)
  example.click()
  await waitFor(() => files.at(-1)?.path === '/tmp/project/图.png')
  assert.deepEqual(files.at(-1), { path: '/tmp/project/图.png' })
  assert.equal(document.querySelectorAll('.rb-tab').length, 4)
  assert.equal(feed.scrollTop, 72)
})
