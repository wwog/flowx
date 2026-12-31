/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('desktop reads replies locally without Web Speech and ignores late results from stopped replies', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  const project = { id: 'p', name: 'project', bindings: {} }
  const provider = { id: 'other', name: 'Other', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '朗读' }
  const turns = ['**你好**。', '第一段。' + '字'.repeat(4096)].map((text, i) => ({
    id: String(i), chat: chat.id, input: { text: '提问' }, status: 'completed',
    items: [{ id: 'answer', type: 'message', phase: 'final_answer', text }],
  }))
  const calls: { text: string; language: string; signal: AbortSignal; start(): void; finish(done: boolean): void }[] = []
  Object.assign(window, { __FLOWX_DESKTOP__: {
    speak(text: string, language: string, signal: AbortSignal, start: () => void) {
      return new Promise<boolean>(finish => calls.push({ text, language, signal, start, finish }))
    },
  } })
  windowStream(t)
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [], tasks: [] })
    if (url === '/api/agent/models/other') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [] })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const buttons = () => document.querySelectorAll<HTMLButtonElement>('.ag-reply-actions [aria-label="朗读"]')
  await waitFor(() => buttons().length === 2)
  const [first, second] = buttons()
  assert.equal(first.dataset.tooltip, '朗读（使用本地语音）')
  first.click()
  assert.equal(calls[0].text, '你好。')
  assert.equal(calls[0].language, 'zh-CN')
  await waitFor(() => first.getAttribute('aria-busy') === 'true')
  second.click()
  assert.ok(calls[0].signal.aborted)
  calls[0].start()
  calls[0].finish(false)
  assert.equal(calls[1].text, '第一段。')
  calls[1].start()
  await waitFor(() => second.getAttribute('aria-label') === '停止朗读')
  assert.equal(document.querySelector('.ag-error'), null)
  calls[1].finish(true)
  await waitFor(() => calls[2])
  assert.equal(calls[2].text, '字'.repeat(4096))
  second.click()
  assert.ok(calls[2].signal.aborted)
  calls[2].finish(true)
  await waitFor(() => buttons().length === 2)
  first.click()
  calls[3].finish(false)
  await waitFor(() => document.querySelector('.ag-error')?.textContent?.includes('未能朗读此回复'))
  first.click()
  calls[4].start()
  await waitFor(() => first.getAttribute('aria-label') === '停止朗读')
  kernel.get('shell').navigate('main')
  await waitFor(() => calls[4].signal.aborted)
  calls[4].finish(false)
})

test('reply actions read only the answer, stop across chats and branch from the selected image reply', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  const project = { id: 'p', name: 'project', bindings: {} }
  const provider = { id: 'other', name: 'Other', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '照片' }
  const chats = [chat]
  const sentAt = Date.now()
  const turn = (id: string, items: object[]) => ({
    id, chat: chat.id, input: { text: '提问 ' + id, sentAt }, status: 'completed', items,
  })
  const image = { id: 'g', type: 'activity', action: { type: 'generate' }, status: 'completed', text: '生成图像' }
  const answer = { id: 'a', type: 'message', phase: 'final_answer', text: '**夏天。**\n\n[院子](https://example.org)。', sentAt }
  const turns = [
    turn('photo', [{ ...answer, id: 'intro', phase: 'commentary', text: '准备生成' }, image, answer]),
    turn('only', [image]),
    turn('long', [{ ...answer, text: '第一段。' + '字'.repeat(4096) }]),
  ]
  type Audio = { text: string, lang: string, voice: unknown, onstart(): void, onend(): void, onerror(event?: { error: string }): void }
  const spoken: Audio[] = []
  let cancelled = 0
  const voice = { lang: 'zh_CN', localService: true }
  const online = { lang: 'zh-CN', localService: false }
  const regional = { lang: 'zh-TW', localService: true }
  const speech = {
    getVoices: () => [online, regional, voice],
    speak: (value: Audio) => spoken.push(value),
    cancel: () => { cancelled++ },
  }
  const stream = windowStream(t)
  Object.assign(window, {
    SpeechSynthesisUtterance: class {
      text: string
      lang = ''
      voice = null
      constructor(text: string) { this.text = text }
    },
    speechSynthesis: speech,
  })
  const requests: unknown[] = []
  const pending = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats, providers: [provider], channels: [], tasks: [] })
    if (url === '/api/agent/models/other') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url.endsWith('/tool-image')) return new Response('png', { headers: { 'content-type': 'image/png' } })
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [], canBranch: true })
    if (url === '/api/agent/chats/c/branch') {
      requests.push(JSON.parse(String(init.body)))
      await pending.promise
      chats.push({ ...chat, id: 'new', title: '分支 · 照片' })
      return Response.json({ chat: 'new', project: project.id, provider: provider.id })
    }
    if (url === '/api/agent/chats/new') return Response.json({
      turns: [{ ...turns[0], chat: 'new', id: 'forked' }], requests: [], canBranch: false,
    })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-media-preview'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const label = (title: string) => '[aria-label="' + title + '"]'
  await wait('.ag-reply-actions.latest')
  const [first, only, latest] = [...document.querySelectorAll<HTMLElement>('.ag-reply-actions')]
  const labels = (row: HTMLElement) => [...row.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))
  assert.deepEqual(labels(first), ['复制', '朗读', '更多操作'])
  assert.deepEqual(labels(only), ['更多操作'])
  assert.ok(first.previousElementSibling!.matches('.ag-generation'))
  const feed = find('.ag-messages')!
  feed.scrollTop = 96
  const play = first.querySelector<HTMLButtonElement>(label('朗读'))!
  const getAll = speech.getVoices
  for (const getVoices of [
    () => [],
    () => [online],
    () => [{ lang: 'en-US', localService: true }],
    () => { throw Error('voice list unavailable') },
  ]) {
    speech.getVoices = getVoices
    play.click()
    assert.equal(spoken.length, 1, 'the first click should speak without waiting for a matching local voice')
    const audio = spoken.shift()!
    assert.equal(audio.voice, null)
    assert.equal(audio.lang, 'zh-CN')
    audio.onstart()
    await wait(label('停止朗读'))
    assert.equal(find('.ag-error'), null)
    audio.onend()
    await waitFor(() => play.getAttribute('aria-label') === '朗读')
    assert.equal(feed.scrollTop, 96)
  }
  speech.getVoices = () => [online, regional]
  play.click()
  const preferred = spoken.shift()!
  assert.equal(preferred.voice, regional)
  preferred.onerror({ error: 'voice-unavailable' })
  const fallback = spoken.shift()!
  assert.equal(fallback.text, preferred.text)
  assert.equal(fallback.voice, null)
  assert.equal(fallback.lang, '')
  fallback.onerror({ error: 'language-unavailable' })
  assert.equal(spoken.length, 0, 'retry only once')
  assert.match((await wait('.ag-error')).textContent!, /未能朗读此回复/)

  speech.getVoices = getAll
  play.click()
  await wait(label('正在加载音频…'))
  assert.equal(find('.ag-error'), null)
  assert.equal(spoken[0].text, '夏天。 院子。')
  assert.equal(spoken[0].voice, voice)
  assert.equal(spoken[0].lang, 'zh-CN')
  spoken[0].onstart()
  await wait(label('停止朗读'))
  const other = latest.querySelector<HTMLButtonElement>(label('朗读'))!
  other.click()
  await wait(label('正在加载音频…'))
  assert.equal(cancelled, 1)
  spoken[0].onerror({ error: 'voice-unavailable' })
  assert.equal(spoken.length, 2, 'a canceled reply must not restart with another voice')
  const unavailable = spoken.pop()!
  unavailable.onerror({ error: 'language-unavailable' })
  unavailable.onend()
  assert.equal(spoken.length, 2, 'ignore late events from the failed attempt')
  assert.equal(spoken[1].text, '第一段。')
  assert.equal(spoken[1].voice, null)
  spoken[1].onstart()
  spoken[1].onend()
  assert.equal(spoken[2].text.length, 4096)
  assert.equal(spoken[2].voice, null, 'keep the working fallback for the next chunk')
  await wait(label('停止朗读'))
  assert.equal(find('.ag-error'), null)
  other.click()
  await waitFor(() => other.getAttribute('aria-label') === '朗读')
  assert.equal(cancelled, 2)
  play.click()
  spoken[3].onerror()
  assert.match((await wait('.ag-error')).textContent!, /未能朗读此回复/)
  play.click()
  spoken[4].onstart()
  await wait(label('停止朗读'))
  assert.equal(find('.ag-error'), null)

  const more = first.querySelector<HTMLButtonElement>(label('更多操作'))!
  const item = '.ag-reply-actions [role=menuitem]'
  more.click()
  const branch = await wait(item)
  assert.equal(branch.textContent, '在新聊天中创建分支')
  assert.equal(document.activeElement, branch)
  branch.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !find(item))
  assert.equal(document.activeElement, more)
  assert.equal(feed.scrollTop, 96)
  turns.push({ ...turn('busy', []), status: 'running' })
  stream().emit('refresh', { started: chat.id })
  await wait('.ag-working')
  assert.ok(only.isConnected)
  more.click()
  const busy = await wait(item)
  assert.ok(busy.matches(':disabled'))
  assert.equal(document.activeElement, busy.parentElement)
  busy.parentElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !find(item))
  turns.pop()
  stream().emit('refresh', { started: chat.id })
  await wait('.ag-reply-actions.latest')
  more.click()
  const submit = await wait(item)
  submit.click()
  await waitFor(() => more.getAttribute('aria-busy') === 'true')
  more.click()
  const disabled = await wait(item)
  assert.ok(disabled.matches(':disabled'))
  disabled.click()
  assert.equal(feed.scrollTop, 96)
  assert.deepEqual(requests, [{ turn: 'photo' }])
  pending.resolve()
  await waitFor(() => find('.ag-head')?.textContent === '分支 · 照片')
  await wait('.ag-reply-actions.latest')
  await waitFor(() => cancelled === 3)
  assert.deepEqual(labels(find('.ag-reply-actions')!), ['复制', '朗读'])
  assert.equal(document.querySelectorAll('.ag-reply-actions').length, 1)
})
