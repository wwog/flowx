import assert from 'node:assert/strict'
import { expectFields, expectLength } from './assertions.ts'
import { openChat } from './ui-agent-helpers.ts'
import {
  absent, all, click, clientTest, expectText, fill, find, fire, keyDown, mockApi, present, wait, windowStream,
} from './dom.ts'
import { waitFor } from './helpers.ts'
import { activity } from '../packages/agent-codex/src/events.ts'

clientTest('Agent questions keep edits across updates and accept panel or composer input without interrupting the turn', async (mount, t) => {
  const stream = windowStream(t)
  const update = (fields: object, requests: unknown[]) => stream().emit('turn', { turn: { ...turn, ...fields }, requests })
  const project = { id: 'p', name: 'flowx', cwd: '/work/flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '天气', mode: 'ask', provider: 'fixture' }
  const questions = [{ id: 'city', text: '城市？' }, { id: 'where', text: '渠道？', options: ['微信', '邮件'] }]
  const request = { id: 'ask1', itemId: 'q', async: true, title: '需要你的回答', questions }
  const item = { id: 'q', type: 'message', phase: 'final_answer', text: '城市？\n渠道？', questions }
  const pause = activity({ id: 'pause', type: 'sleep', durationMs: 60000, status: 'inProgress' })!
  const ended = { ...pause, status: 'completed' }
  const turn = { id: 'one', chat: chat.id, status: 'running', steerable: true, input: { text: '天气', images: [] }, items: [item, pause] }
  const posts: { url: string; data: any }[] = []
  mockApi(t, (url, init = {}) => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: chat.provider, name: 'Fixture', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' },
        { id: 'assistant', name: '帮我批准', policy: 'auto' }] }] }
    if (url === '/api/agent/models/fixture') return [{ id: 'test', name: 'Test', efforts: [] }]
    if (url === '/api/agent/chats/c') return { turns: [turn], requests: [request] }
    if (init.method === 'POST') {
      posts.push({ url, data: JSON.parse(String(init.body)) })
      if (posts.length === 1) return Response.json({ error: { message: '稍后重试' } }, { status: 409 })
      return { chat: chat.id }
    }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const initial = await wait('.ag-questions textarea')
  const submit = '.ag-questions [type="submit"]'
  const thread = find('.ag-messages')
  const composer = find<HTMLTextAreaElement>('.ag-box textarea')
  thread.scrollTop = 241
  assert.ok(find(submit + ':disabled'))
  assert.ok(initial.closest('footer'))
  assert.equal(initial.closest('.fx-scroll'), null)
  expectText('.ag-question-nav span', '第 1 题，共 2 题')
  present('.ag-box.ag-compact', '[aria-label="停止"]')
  absent('[aria-label="发送补充消息"]', '.ag-message', '.ag-activity-row')
  expectText('.ag-working .ag-shimmer', '正在思考')
  fill(composer, '草稿')
  await wait('[aria-label="发送补充消息"]')
  absent('[aria-label="停止"]')
  fill(initial, '杭州')
  await wait(submit + ':enabled')
  initial.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  absent('.ag-choice')
  keyDown(initial, 'Enter')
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
  const search = find<HTMLInputElement>('.ag-search')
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
  const tool = { id: 'tool', type: 'activity', text: '查找', status: 'inProgress', action: { type: 'search' } }
  update({ items: [item, ended, tool] }, [request])
  assert.equal((await wait('.ag-group-label.ag-shimmer')).textContent, '正在搜索文件')
  expectLength(thread.querySelectorAll('[role=status]'), 1)
  absent('.ag-activity-row')
  update({}, [{ id: 'review', title: '请确认', detail: '读取文件' }, request])
  await wait('.ag-questions[hidden]')
  expectText('.ag-working', '等待批准')
  absent('.ag-message')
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
  update({ items: [item, ended, user] }, [])
  await wait('.ag-followup .ag-responses')
  absent('.ag-message, .ag-activity-row')
  expectText('.ag-working .ag-shimmer', '正在思考')
  const pairs = Array.from(all('.ag-responses > div'), pair =>
    [pair.querySelector('dt')?.textContent, pair.querySelector('dd')?.textContent])
  assert.deepEqual(pairs, [['城市？', '杭州'], ['渠道？', '自定义渠道']])
  present('.ag-steer [aria-label="复制消息"]')
  assert.equal(thread.scrollTop, 241)
  assert.equal(composer.value, '草稿')
  absent('.ag-questions')
  await click('[aria-label$="权限模式"]')
  assert.match((await wait('.ag-mode-info')).textContent!, /本轮保持「由我批准」.*下轮生效/)
  await click('[aria-label="帮我批准"]')
  await waitFor(() => find('[aria-label$="权限模式"]').textContent === '下轮 · 帮我批准')
  assert.equal(composer.value, '草稿')
  assert.equal(thread.scrollTop, 241)
  composer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
  expectLength(posts, 2)
  keyDown(composer, 'Enter')
  await waitFor(() => !composer.value)
  present('[aria-label="停止"]')
  absent('[aria-label="发送补充消息"]')
  assert.deepEqual(posts[2], { url: '/api/agent/chats/c/steer', data: { turn: 'one', text: '草稿' } })
  update({ items: [item, user] }, [{ id: 'secret', title: '验证', questions: [{ id: 's', secret: true, text: '输入' }] }])
  fill(await wait('.ag-questions input[type=password]'), 'response')
  expectText('.ag-working', '等待你的回答')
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
  expectFields(posts[4].data, { after: 'one', mode: 'assistant' })
  assert.deepEqual(posts[4].data.answers, { city: '苏州', where: '微信' })
  update({ status: 'completed', input: { text: user.text, responses: user.responses, images: [] },
    items: [{ type: 'user', id: 'plain', text: user.text }] }, [])
  await wait('.ag-user:not(.ag-followup) .ag-responses')
  assert.equal(find('.ag-followup').textContent, user.text)
  absent('.ag-followup dl')
  assert.ok(!posts.some(p => p.url.endsWith('/interrupt')))

  // WebKit briefly grows the viewport when the composer shrinks, clamping
  // the old bottom before the new question panel takes up its space.
  let top = 500
  const compact = () => !!find('.ag-box.ag-compact')
  Object.defineProperties(thread, {
    scrollHeight: { value: 900 },
    clientHeight: { get: () => compact() ? 241 : 400 },
    scrollTop: {
      get: () => compact() && top === 500 ? 455 : top,
      set: (value: number) => { top = Math.min(900 - thread.clientHeight, value) },
    },
  })
  fire(thread, 'scroll')
  update({}, [request])
  await wait('.ag-questions')
  assert.equal(thread.scrollTop, 659)
  thread.scrollTop = 214
  fire(thread, 'scroll')
  update({ items: [item, ended, user] }, [])
  await waitFor(() => !find('.ag-questions'))
  assert.equal(thread.scrollTop, 214)
})

clientTest('Agent replay keeps panel answers in place and excludes sleep from work groups, counts and final replies', async (mount, t) => {
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const provider = { id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, title: '午餐', mode: 'ask', provider: provider.id }
  const base = { chat: chat.id, status: 'completed', input: { text: '吃什么', images: [], sentAt: 1 } }
  const question = activity({ type: 'agentMessage', id: 'q', phase: 'final_answer', text: '选口味\n- 清淡\n- 香辣',
    questions: [{ title: '口味？', options: ['清淡', '香辣'] }] })
  const pause = activity({ type: 'sleep', id: 'sleep', durationMs: 60000, status: 'completed' })
  const reply = { text: '口味？ 清淡', responses: [{ question: '口味？', answer: '清淡' }] }
  const user = { id: 'u', type: 'user', ...reply }
  const answer = { id: 'a', type: 'message', phase: 'final_answer', text: '清汤面', sentAt: 2 }
  const search = { id: 'one', type: 'activity', action: { type: 'web' }, text: '面条', status: 'completed' }
  const turns = [
    { ...base, id: 'end', items: [question, pause] },
    { ...base, id: 'next', input: { ...base.input, ...reply }, items: [answer] },
    { ...base, id: 'live', items: [question, pause, user, answer] },
    { ...base, id: 'plain', items: [question, pause, { id: 'u', type: 'user', text: '都可以' }, answer] },
    { ...base, id: 'work', items: [question, user, search, pause, { ...search, id: 'two' }, answer,
      { ...pause, id: 'tail' }] },
  ]
  await openChat(t, mount, {
    project, chat, provider, history: () => ({ turns, requests: [] }),
  })
  const feed = await wait('.ag-messages:has(.ag-responses)')
  const [end, next, live, plain, work] = feed.querySelectorAll('article')
  assert.equal(end.querySelector('.ag-message, .ag-reply-actions, .ag-steps'), null)
  assert.equal(next.querySelector('.ag-user dd')?.textContent, '清淡')
  assert.equal(live.querySelector('.ag-followup dd')?.textContent, '清淡')
  assert.equal(live.querySelector('.ag-steps'), null)
  assert.equal(live.querySelector('.ag-live-work'), null)
  assert.equal(live.querySelector('.ag-message .ag-md')?.textContent, '清汤面')
  assert.match(plain.textContent!, /选口味.*清淡.*香辣.*都可以/s)
  assert.ok(work.querySelector('.ag-reply-actions'))
  const steps = work.querySelector<HTMLButtonElement>('.ag-steps')!
  assert.equal(steps.textContent, '已执行 2 项操作')
  steps.click()
  await waitFor(() => work.querySelector('.ag-process .ag-group-toggle'))
  expectLength(work.querySelectorAll('.ag-history-group'), 1)
  assert.doesNotMatch(work.textContent!, /选口味|等待/)
  assert.doesNotMatch(feed.textContent!, /等待/)
})

clientTest('Agent choices advance once, skip only the current question and cancel delayed sends when hidden', async (mount, t) => {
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
  await openChat(t, mount, {
    project, chat, provider, models: [{ id: 'm', name: 'Test', efforts: [] }],
    history: () => ({ turns: [turn], requests: [request] }),
  }, (url, init = {}) => {
    if (init.method === 'POST') {
      posts.push({ url, data: JSON.parse(String(init.body)) })
      return { chat: chat.id }
    }
  })
  const panel = await wait('.ag-questions')
  const press = (key: string, target = panel) => keyDown(target, key)
  const play = (...requests: unknown[]) => stream().emit('turn', { turn, requests })
  const skip = () => find('.ag-skip').click()
  const feed = find('.ag-messages')
  feed.scrollTop = 188
  expectLength(panel.querySelectorAll('.ag-question-body .ag-choice'), 5)
  assert.ok(panel.querySelector('footer textarea'))
  press('2')
  await wait('.ag-choice[aria-pressed=true]')
  find('.ag-choice').click()
  const time = await wait('[aria-label="几点？"]')
  assert.equal(document.activeElement, time)
  press('1', time)
  press('ArrowRight', time)
  expectLength(posts, 0)
  skip()
  await wait('[aria-label="喝什么？"]')
  expectText('.ag-question-nav span', '第 2 题，共 2 题')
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
  absent('.ag-question-nav')
  skip()
  await wait('[aria-label="展开问题"]')
  expectLength(posts, 1)
  find('[aria-label="展开问题"]').click()
  ;(await wait('.ag-choice')).click()
  await wait('.ag-choice[aria-pressed=true]')
  find('[data-nav=main]').click()
  await new Promise(resolve => setTimeout(resolve, 220))
  expectLength(posts, 1)
})
