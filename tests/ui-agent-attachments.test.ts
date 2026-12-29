/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { setupClient } from './dom.ts'
import { waitFor } from './helpers.ts'

test('Agent accepts file drops throughout the conversation, previews drafts and removes only the chosen image', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'demo', bindings: {} }
  const provider = { id: 'fixture', name: 'Test', modes: [{ id: 'ask', name: 'Ask' }] }
  const chat = { id: 'c', project: 'p', title: '对话', mode: 'ask', provider: provider.id }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [], providers: [provider] })
    if (url === '/api/agent/models/fixture') return Response.json([{ id: 'test', name: 'Test', efforts: [], images: true }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [], requests: [] })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'flowx-media-preview', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const thread = await wait('.ag-messages')
  const input = await wait('.ag-box textarea') as HTMLTextAreaElement
  await wait('.ag-model')
  thread.scrollTop = 143
  const drag = (type: string, files: File[] = [], types = ['Files'], target = thread) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer: { types, files }, clipboardData: { files } })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  assert.equal(drag('dragover', [], ['text/plain']), false)
  assert.equal(drag('dragenter'), true)
  await wait('.ag-drop')
  drag('dragenter', [], ['Files'], input)
  drag('dragleave')
  assert.ok(find('.ag-drop'))
  drag('dragleave', [], ['Files'], input)
  await waitFor(() => !find('.ag-drop'))
  const file = (text: string) => new window.File([text], text + '.webp', { type: 'image/webp' })
  drag('dragover')
  assert.ok(drag('drop', [file('one'), new window.File(['abc'], 'note.md', { type: 'text/plain' })]))
  await wait('.ag-attachment')
  assert.ok(!find('.ag-drop'))
  assert.equal(input.value, '')
  assert.equal(find('.ag-file-card bdi').textContent, 'note.md')
  assert.doesNotMatch(find('.ag-box').textContent!, /abc/)
  drag('paste', [file('two')], ['Files'], input)
  const second = await wait('[aria-label="放大查看附件 2"]')
  second.focus()
  second.click()
  const preview = await wait('.fx-media-stage img') as HTMLImageElement
  assert.equal(preview.src, 'data:image/webp;base64,dHdv')
  find('[aria-label="上一张"]').click()
  await waitFor(() => preview.src === 'data:image/webp;base64,b25l')
  find('[aria-label="关闭预览"]').click()
  await waitFor(() => document.activeElement === second)
  find('[aria-label="移除图片 1"]').click()
  await waitFor(() => !find('[aria-label="移除图片 2"]'))
  assert.equal((find('.ag-attachment img') as HTMLImageElement).src, 'data:image/webp;base64,dHdv')
  assert.ok(!find('dialog'))
  assert.equal(document.activeElement, input)
  assert.equal(find('.ag-messages'), thread)
  assert.equal(thread.scrollTop, 143)
  assert.ok(drag('drop', [new window.File(['video'], 'demo.mov', { type: 'video/quicktime' })]))
  await wait('[aria-label="预览视频 demo.mov"]')
  assert.ok(drag('drop', Array.from({ length: 15 }, () => new window.File(['123'], 'a.pdf'))))
  assert.match((await wait('.ag-error')).textContent!, /16 个文件/)
  assert.ok(find('.ag-attachment'))
  find('[aria-label="移除图片 1"]').click()
  await waitFor(() => !find('.ag-attachment img'))
  find('[aria-label="移除文件 note.md"]').click()
  await waitFor(() => !find('[aria-label="移除文件 note.md"]'))
  assert.ok(find('.ag-send:enabled'))
  find('[aria-label="移除文件 demo.mov"]').click()
  await waitFor(() => !find('.ag-images'))
  assert.equal(input.value, '')
  assert.equal(thread.scrollTop, 143)
  assert.ok(find('.ag-send:disabled'))

  // Model a narrow WebKit view where the second file adds a horizontal scrollbar.
  let top = 500
  Object.defineProperties(thread, {
    scrollHeight: { value: 1000 },
    clientHeight: { get: () => [500, 436, 430][document.querySelectorAll('.ag-box .ag-file-card').length] },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, 1000 - thread.clientHeight) } },
  })
  thread.dispatchEvent(new window.Event('scroll'))
  drag('drop', [new window.File(['video'], 'clip.mp4')])
  await wait('[aria-label="移除文件 clip.mp4"]')
  assert.equal(thread.scrollTop, 564)
  drag('drop', [new window.File(['code'], 'main.ts')])
  await wait('[aria-label="移除文件 main.ts"]')
  assert.equal(thread.scrollTop, 570)
  thread.scrollTop = 143
  thread.dispatchEvent(new window.Event('scroll'))
  await wait('.ag-latest:not([inert])')
  find('[aria-label="移除文件 clip.mp4"]').click()
  await waitFor(() => !find('[aria-label="移除文件 clip.mp4"]'))
  assert.equal(thread.scrollTop, 143)
})

test('Agent references picked, pasted and dropped desktop files and uploads only files missing paths', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'demo', cwd: '/demo', bindings: {} }
  const provider = { id: 'fixture', name: 'Test', modes: [{ id: 'ask', name: 'Ask' }] }
  const video = new window.File([], '演示.mov', { type: 'video/quicktime' })
  Object.defineProperty(video, 'size', { value: 2 * 1024 ** 3 })
  const other = new window.File(['notes'], 'notes.txt')
  const path = '/Volumes/Media/演示.mov'
  const bindings = new WeakMap<Event, object[]>()
  Object.assign(window, { __FLOWX_DESKTOP__: { filesForEvent: (event: Event) => bindings.get(event) } })
  const original = { file: video, name: video.name, size: video.size, path }
  const uploads: unknown[] = [], turns: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [], channels: [], providers: [provider] })
    if (url === '/api/agent/models/fixture') return Response.json([{ id: 'test', name: 'Test', efforts: [], images: true }])
    if (url.startsWith('/api/agent/attachments?')) {
      uploads.push(init.body)
      return Response.json({ upload: 'notes-ref' })
    }
    if (url === '/api/agent/turns') {
      turns.push(JSON.parse(String(init.body)).files)
      return Response.json({ error: { message: '请重试' } }, { status: 409 })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const input = await waitFor(() => find('.ag-box textarea'))
  await waitFor(() => find('.ag-model'))
  const drop = Object.assign(new window.Event('drop', { bubbles: true, cancelable: true }),
    { dataTransfer: { files: [video], types: ['Files'] } })
  bindings.set(drop, [original])
  input.dispatchEvent(drop)
  const card = await waitFor(() => find('.ag-box .ag-file-card'))
  assert.equal(card.hasAttribute('title'), false)
  assert.equal(card.querySelector<HTMLElement>('.ag-play')!.dataset.tooltip, path)
  assert.match(card.textContent!, /2 GiB · 原文件/)
  assert.ok(find('[aria-label="预览视频 演示.mov"]'))
  find('.ag-send:enabled').click()
  await waitFor(() => find('.ag-error')?.textContent?.includes('请重试'))
  assert.deepEqual(turns, [[{ path }]])
  assert.deepEqual(uploads, [])
  find('[aria-label="移除文件 演示.mov"]').click()
  await waitFor(() => !find('.ag-box .ag-file-card'))
  const picker = find('.ag-box input[type=file]')
  Object.defineProperty(picker, 'files', { value: [video, other] })
  const selection = new window.Event('change', { bubbles: true })
  bindings.set(selection, [original, { file: other, name: other.name, size: other.size }])
  picker.dispatchEvent(selection)
  await waitFor(() => find('[aria-label="移除文件 notes.txt"]'))
  assert.equal(find('.ag-box .ag-file-card .ag-play').dataset.tooltip, path)
  assert.ok(find('[aria-label="预览视频 演示.mov"]'))

  const paste = (files: File[], refs?: object[]) => {
    const event = Object.assign(new window.Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files } })
    if (refs) bindings.set(event, refs)
    input.dispatchEvent(event)
    return event.defaultPrevented
  }
  assert.equal(paste([]), false)
  assert.equal(paste([video], [original]), true)
  const code = { name: 'a.ts', path: '/tmp/a.ts', size: 4 }
  assert.equal(paste([], [code]), true)
  await waitFor(() => find('[aria-label="移除文件 a.ts"]'))
  assert.equal(document.querySelectorAll('.ag-box .ag-file-card').length, 3)
  find('.ag-send:enabled').click()
  await waitFor(() => turns.length === 2)
  assert.equal(uploads.length, 1)
  assert.equal(uploads[0], other)
  assert.deepEqual(turns[1], [{ path }, { upload: 'notes-ref' }, { path: code.path }])
})

test('Agent keeps sent images above the prompt, with a separate gallery per message and no empty bubble', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'demo', bindings: {} }
  const provider = { id: 'fixture', name: 'Test', modes: [{ id: 'ask', name: 'Ask' }] }
  const chat = { id: 'c', project: 'p', title: '对话', mode: 'ask', provider: provider.id }
  const images = ['b25l', 'dHdv'].map(data => 'data:image/webp;base64,' + data)
  const turn = { id: 'one', chat: 'c', status: 'completed',
    input: { text: '核对两张截图', images, followupImages: { u: [images[1]] } },
    items: [{ type: 'user', id: 'u', text: '' }] }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [], providers: [provider] })
    if (url === '/api/agent/models/fixture') return Response.json([])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'flowx-media-preview', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (s: string) => document.querySelector<HTMLElement>(s)
  const get = (s: string) => waitFor(() => find(s), s)
  const list = await get('.ag-messages')
  list.scrollTop = 121
  assert.equal((await get('.ag-sent-images + .ag-user')).textContent, turn.input.text)
  assert.equal(find('.ag-user img, .ag-steer .ag-user, .ag-messages .ag-remove'), null)
  assert.deepEqual([...list.querySelectorAll<HTMLImageElement>('.ag-sent-images img')].map(img => img.src),
    [...images, images[1]])
  const second = await get('.ag-sent-images [aria-label="放大查看附件 2"]')
  second.focus()
  second.click()
  const preview = await get('.fx-media-stage img')
  assert.equal(preview.getAttribute('src'), images[1])
  find('[aria-label="上一张"]')!.click()
  await waitFor(() => preview.getAttribute('src') === images[0])
  find('[aria-label="关闭预览"]')!.click()
  await waitFor(() => !find('.fx-media-viewer'))
  assert.equal(document.activeElement, second)
  find('.ag-steer .fx-media-thumb')!.click()
  assert.equal((await get('.fx-media-stage img')).getAttribute('src'), images[1])
  assert.equal(find('[aria-label="下一张"]'), null)
  find('[aria-label="关闭预览"]')!.click()
  await waitFor(() => !find('.fx-media-viewer'))
  assert.equal(list.scrollTop, 121)
})

test('Agent switches a single action in place and retains image follow-ups until acknowledged', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'demo', bindings: {} }
  const provider = { id: 'fixture', name: 'Test', modes: [{ id: 'ask', name: 'Ask' }], projectSessions: true }
  const chat = { id: 'c', project: 'p', title: '对话', mode: 'ask', provider: provider.id, running: true }
  const turn = { id: 'one', chat: 'c', status: 'running', steerable: true, steerImages: true,
    input: { text: '任务', images: [], files: [{ name: 'code.ts', size: 5000, path: '/project/code.ts' }],
      followupImages: { u: ['data:image/webp;base64,b2xk'] } },
    items: [{ type: 'user', id: 'u', text: '上次补充', files: [{ name: 'clip.mov', size: 100, path: '/project/clip.mov' }] }] }
  const video = new window.File(['video'], '演示 2.mp4', { type: 'video/mp4' })
  let uploads = 0
  const posts: { url: string; data: any }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [], providers: [provider] })
    if (url === '/api/agent/models/fixture?project=p') return Response.json([
      { id: 'm', name: 'Test', default: true, efforts: ['high', 'xhigh'], defaultEffort: 'xhigh', images: true }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/attachments?name=' + encodeURIComponent(video.name)) {
      assert.equal(init.method, 'POST')
      assert.equal(init.body, video)
      assert.deepEqual(init.headers, { 'content-type': 'application/octet-stream', 'x-flowx-agent': '1' })
      if (++uploads === 1) return new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      })
      if (uploads === 2) return Response.json({ error: { message: '附件保存失败' } }, { status: 500 })
      return Response.json({ upload: 'video-ref' })
    }
    if (init.method === 'POST') {
      posts.push({ url, data: JSON.parse(String(init.body)) })
      if (posts.length === 1) return Response.json({ error: { message: '请重试' } }, { status: 409 })
      return Response.json({ ok: true })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const waitAction = async (name: string) => {
    const button = await waitFor(() => find('.ag-send[aria-label="' + name + '"]:enabled'))
    assert.equal(document.querySelectorAll('.ag-bottom [aria-label="停止"],.ag-bottom .ag-send').length, 1)
    return button
  }
  const action = await waitAction('停止')
  assert.equal(find('.ag-user .ag-file-card bdi').textContent, 'code.ts')
  assert.equal(find('.ag-user .ag-file-card[title], .ag-user .ag-file-card[data-tooltip]'), null)
  assert.equal(find('.ag-followup .ag-file-card bdi').textContent, 'clip.mov')
  assert.equal((find('.ag-steer .ag-sent-images img') as HTMLImageElement).src, 'data:image/webp;base64,b2xk')
  assert.equal(find('.ag-steer .ag-sent-images + .ag-followup').lastChild!.textContent, '上次补充')
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  const thread = find('.ag-messages')
  thread.scrollTop = 137
  const paste = () => input.dispatchEvent(Object.assign(new window.Event('paste', { bubbles: true, cancelable: true }),
    { clipboardData: { files: [new window.File(['one'], 'one.webp', { type: 'image/webp' })] } }))
  const fill = (value: string) => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  fill('  ')
  await waitAction('停止')
  paste()
  assert.equal(await waitAction('发送补充消息'), action)
  action.click()
  await waitFor(() => find('.ag-error'))
  assert.ok(find('.ag-attachment'))
  assert.deepEqual(posts[0], { url: '/api/agent/chats/c/steer',
    data: { turn: 'one', text: '', images: ['data:image/webp;base64,b25l'] } })
  fill('请看图')
  await waitFor(() => input.value === '请看图' && !action.hasAttribute('disabled'))
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  assert.equal(await waitAction('停止'), action)
  assert.deepEqual(posts[1].data, { ...posts[0].data, text: '请看图' })
  assert.equal(input.value, '')
  assert.equal(find('.ag-attachment'), null)
  assert.equal(thread.scrollTop, 137)
  paste()
  await waitAction('发送补充消息')
  find('[aria-label="移除图片 1"]').click()
  assert.equal(await waitAction('停止'), action)
  input.dispatchEvent(Object.assign(new window.Event('paste', { bubbles: true, cancelable: true }),
    { clipboardData: { files: [video] } }))
  assert.equal(await waitAction('发送补充消息'), action)
  assert.equal(uploads, 0)
  action.click()
  assert.equal(await waitAction('取消上传'), action)
  action.click()
  assert.equal(await waitAction('发送补充消息'), action)
  assert.ok(!find('.ag-error'))
  assert.equal(posts.length, 2)
  action.click()
  await waitFor(() => find('.ag-error')?.textContent?.includes('附件保存失败'))
  assert.equal(posts.length, 2)
  assert.equal(find('.ag-box .ag-file-card bdi').textContent, video.name)
  assert.equal(await waitAction('发送补充消息'), action)
  action.click()
  assert.equal(await waitAction('停止'), action)
  assert.equal(thread.scrollTop, 137)
  assert.equal(find('.ag-box .ag-file-card'), null)
  assert.deepEqual(posts[2], { url: '/api/agent/chats/c/steer',
    data: { turn: 'one', text: '', files: [{ upload: 'video-ref' }] } })
  action.click()
  await waitFor(() => posts.length === 4)
  assert.deepEqual(posts[3], { url: '/api/agent/chats/c/interrupt', data: { turn: 'one' } })
})
