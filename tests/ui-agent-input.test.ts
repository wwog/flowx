/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('Agent questions keep edits across updates and accept panel or composer input without interrupting the turn', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const update = (fields: object, requests: unknown[]) => stream().emit('turn', { turn: { ...turn, ...fields }, requests })
  const project = { id: 'p', name: 'flowx', cwd: '/work/flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '天气', mode: 'ask', provider: 'fixture' }
  const questions = [{ id: 'city', text: '城市？' }, { id: 'where', text: '渠道？', options: ['微信', '邮件'] }]
  const request = { id: 'ask1', itemId: 'q', async: true, title: '需要你的回答', questions }
  const item = { id: 'q', type: 'message', phase: 'final_answer', text: '城市？\n渠道？', questions }
  const turn = { id: 'one', chat: chat.id, status: 'running', steerable: true, input: { text: '天气', images: [] }, items: [item] }
  const posts: { url: string; data: any }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: chat.provider, name: 'Fixture', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' },
        { id: 'assistant', name: '帮我批准', policy: 'auto' }] }] })
    if (url === '/api/agent/models/fixture') return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [request] })
    if (init.method === 'POST') {
      posts.push({ url, data: JSON.parse(String(init.body)) })
      if (posts.length === 1) return Response.json({ error: { message: '稍后重试' } }, { status: 409 })
      return Response.json({ chat: chat.id })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector))
  const click = async (selector: string) => (await wait(selector)).click()
  const fill = (input: HTMLElement, value: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const initial = await wait('.ag-questions textarea')
  const submit = '.ag-questions [type="submit"]'
  const thread = find('.ag-messages')
  const composer = find('.ag-box textarea') as HTMLTextAreaElement
  thread.scrollTop = 241
  assert.ok(find(submit + ':disabled'))
  assert.ok(initial.closest('footer'))
  assert.equal(initial.closest('.fx-scroll'), null)
  assert.equal(find('.ag-question-nav span').textContent, '第 1 题，共 2 题')
  assert.ok(find('.ag-box.ag-compact'))
  assert.ok(find('[aria-label="停止"]'))
  assert.equal(find('[aria-label="发送补充消息"]'), null)
  assert.equal(find('.ag-message'), null)
  fill(composer, '草稿')
  await wait('[aria-label="发送补充消息"]')
  assert.equal(find('[aria-label="停止"]'), null)
  fill(initial, '杭州')
  await wait(submit + ':enabled')
  initial.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  assert.equal(find('.ag-choice'), null)
  initial.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await click('.ag-choice')
  await wait('.ag-choice[aria-pressed=true]')
  await click('[aria-label="上一题"]')
  assert.equal((await wait('[aria-label="城市？"]') as HTMLTextAreaElement).value, '杭州')
  await click(submit)
  await wait('.ag-choice[aria-pressed=true]')
  await click('[aria-label="收起问题"]')
  await click('[aria-label="展开问题"]')
  const other = await wait('.ag-questions textarea')
  fill(other, '自定义渠道')
  await waitFor(() => !find('.ag-choice[aria-pressed=true]'))
  const previousStream = stream()
  const search = find('.ag-search') as HTMLInputElement
  fill(search, '天气')
  await click('[data-nav=main]')
  assert.equal(other.isConnected, false)
  await click('[data-nav=agent]')
  await waitFor(() => stream() !== previousStream)
  assert.equal(find('.ag-search'), search)
  assert.equal(search.value, '天气')
  assert.equal(find('.ag-questions textarea'), other)
  assert.equal((other as HTMLTextAreaElement).value, '自定义渠道')
  assert.equal(composer.value, '草稿')
  assert.equal(find('.ag-messages'), thread)
  update({ items: [item, { id: 'tool', type: 'activity', text: '查找' }] }, [request])
  await wait('.ag-group-toggle')
  update({}, [{ id: 'review', title: '请确认', detail: '读取文件' }, request])
  await wait('.ag-questions[hidden]')
  update({}, [request])
  await wait('.ag-questions:not([hidden])')
  assert.equal(find('.ag-questions textarea'), other)
  assert.equal(thread.scrollTop, 241)
  await click(submit)
  await wait('.ag-error')
  assert.equal((other as HTMLTextAreaElement).value, '自定义渠道')
  await click(submit + ':enabled')
  assert.deepEqual(posts[1], { url: '/api/agent/chats/c/steer',
    data: { request: 'ask1', turn: 'one', answers: { city: '杭州', where: '自定义渠道' } } })
  const user = { type: 'user', id: 'follow', text: '城市？ 杭州\n渠道？ 自定义渠道',
    responses: [{ question: '城市？', answer: '杭州' }, { question: '渠道？', answer: '自定义渠道' }] }
  update({ items: [item, user] }, [])
  await wait('.ag-followup .ag-responses')
  const pairs = Array.from(document.querySelectorAll('.ag-responses > div'), pair =>
    [pair.querySelector('dt')?.textContent, pair.querySelector('dd')?.textContent])
  assert.deepEqual(pairs, [['城市？', '杭州'], ['渠道？', '自定义渠道']])
  assert.ok(find('.ag-steer [aria-label="复制消息"]'))
  assert.equal(thread.scrollTop, 241)
  assert.equal(composer.value, '草稿')
  assert.equal(find('.ag-questions'), null)
  await click('[aria-label$="权限模式"]')
  assert.match((await wait('.ag-mode-info')).textContent!, /本轮保持「由我批准」.*下轮生效/)
  await click('[aria-label="帮我批准"]')
  await waitFor(() => find('[aria-label$="权限模式"]').textContent === '下轮 · 帮我批准')
  assert.equal(composer.value, '草稿')
  assert.equal(thread.scrollTop, 241)
  composer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
  assert.equal(posts.length, 2)
  composer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await waitFor(() => !composer.value)
  assert.ok(find('[aria-label="停止"]'))
  assert.equal(find('[aria-label="发送补充消息"]'), null)
  assert.deepEqual(posts[2], { url: '/api/agent/chats/c/steer', data: { turn: 'one', text: '草稿' } })
  update({ items: [item, user] }, [{ id: 'secret', title: '验证', questions: [{ id: 's', secret: true, text: '输入' }] }])
  fill(await wait('.ag-questions input[type=password]'), 'response')
  await click(submit + ':enabled')
  assert.deepEqual(posts[3], { url: '/api/agent/chats/c/reply', data: { request: 'secret', accept: true, answers: { s: 'response' } } })
  update({}, [request])
  fill(await wait('.ag-questions textarea'), '苏州')
  await click(submit + ':enabled')
  await click('.ag-choice')
  update({ status: 'completed', steerable: false }, [])
  await wait('[aria-label="发送"]')
  await waitFor(() => find('[aria-label$="权限模式"]').textContent === '帮我批准')
  await waitFor(() => posts.length === 5)
  assert.equal(posts[4].url, '/api/agent/turns')
  assert.equal(posts[4].data.after, 'one')
  assert.equal(posts[4].data.mode, 'assistant')
  assert.deepEqual(posts[4].data.answers, { city: '苏州', where: '微信' })
  update({ status: 'completed', input: { text: user.text, responses: user.responses, images: [] },
    items: [{ type: 'user', id: 'plain', text: user.text }] }, [])
  await wait('.ag-user:not(.ag-followup) .ag-responses')
  assert.equal(find('.ag-followup').textContent, user.text)
  assert.equal(find('.ag-followup dl'), null)
  assert.ok(!posts.some(p => p.url.endsWith('/interrupt')))
})

test('Agent choices advance once, skip only the current question and cancel delayed sends when hidden', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const provider = { id: 'demo', name: 'Demo', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, title: '饮食', mode: 'ask', provider: provider.id }
  const questions = [
    { id: 'meal', text: '吃什么？', options: ['米饭', '面条', '饺子', '米粉', '包子'] },
    { id: 'time', text: '几点？' },
    { id: 'drink', text: '喝什么？', options: ['水', '茶'] },
  ]
  const request = { id: 'ask', itemId: 'q', async: true, title: '问题', questions }
  const turn = { id: 't', chat: chat.id, status: 'running', steerable: true, input: { text: '菜单', images: [] },
    items: [{ id: 'q', type: 'message', text: '选择', questions }] }
  const posts: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [], providers: [provider] })
    if (url === '/api/agent/models/demo') return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [request] })
    if (init.method === 'POST') {
      posts.push({ url, data: JSON.parse(String(init.body)) })
      return Response.json({ chat: chat.id })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const panel = await wait('.ag-questions')
  const press = (key: string, target = panel) => target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  const play = (...requests: unknown[]) => stream().emit('turn', { turn, requests })
  const skip = () => find('.ag-skip').click()
  const feed = find('.ag-messages')
  feed.scrollTop = 188
  assert.equal(panel.querySelectorAll('.ag-question-body .ag-choice').length, 5)
  assert.ok(panel.querySelector('footer textarea'))
  press('2')
  await wait('.ag-choice[aria-pressed=true]')
  find('.ag-choice').click()
  const time = await wait('[aria-label="几点？"]')
  assert.equal(document.activeElement, time)
  press('1', time)
  press('ArrowRight', time)
  assert.equal(posts.length, 0)
  skip()
  await wait('[aria-label="喝什么？"]')
  assert.equal(find('.ag-question-nav span').textContent, '第 2 题，共 2 题')
  press('ArrowLeft')
  assert.match((await wait('.ag-choice[aria-pressed=true]')).textContent!, /面条/)
  press('ArrowRight')
  await wait('[aria-label="喝什么？"]')
  find('.ag-choice').click()
  await wait('.ag-choice[aria-pressed=true]')
  play({ id: 'review', title: '请确认', detail: '测试' }, request)
  await wait('.ag-questions[hidden]')
  play(request)
  await wait('.ag-questions:not([hidden])')
  await new Promise(resolve => setTimeout(resolve, 220))
  assert.deepEqual(posts, [])
  assert.equal(feed.scrollTop, 188)
  press('2')
  await waitFor(() => posts.length)
  assert.deepEqual(posts, [{ url: '/api/agent/chats/c/steer', data: {
    request: 'ask', turn: 't', answers: { meal: '面条', time: null, drink: '茶' },
  } }])

  play({ ...request, id: 'next', itemId: 'other', questions: [questions[0]] })
  await wait('[aria-label="吃什么？"]')
  assert.equal(find('.ag-question-nav'), null)
  skip()
  await wait('[aria-label="展开问题"]')
  assert.equal(posts.length, 1)
  find('[aria-label="展开问题"]').click()
  ;(await wait('.ag-choice')).click()
  await wait('.ag-choice[aria-pressed=true]')
  find('[data-nav=main]').click()
  await new Promise(resolve => setTimeout(resolve, 220))
  assert.equal(posts.length, 1)
})
