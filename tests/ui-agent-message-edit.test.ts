import assert from 'node:assert/strict'
import { expectLength } from './assertions.ts'
import { openChat } from './ui-agent-helpers.ts'
import { absent, all, clientTest, expectCount, expectText, fill, find, keyDown, wait, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

clientTest('Agent lets readers copy during a run and edit a turn inline without overwriting composer drafts', async (mount, t) => {
  const project = { id: 'p', name: 'project', bindings: {} }
  const chat = { id: 'c', project: project.id, provider: 'test', title: '消息', mode: 'ask' }
  const provider = { id: 'test', name: 'Test', canEditMessages: true, modes: [{ id: 'ask', name: '由我批准' }] }
  const sentAt = new Date().setHours(14, 4, 0, 0)
  const turn = (id: string, text: string, status = 'completed') => ({
    id, chat: chat.id, status, input: { text, images: [] as string[], sentAt }, items: [] as object[],
  })
  const first = turn('one', '代码 **原文**\n下一行')
  first.input.images.push('data:image/png;base64,YQ==')
  first.items.push({ type: 'user', id: 'follow', text: '补充', sentAt: sentAt + 60000 })
  let turns = [first, turn('two', '后一条', 'queued')]
  const stream = windowStream(t)
  let copied = ''
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (s: string) => { copied = s } }, configurable: true })
  const attempts: unknown[] = []
  await openChat(t, mount, {
    project, chat, provider, models: [{ id: 'model', name: 'Model', efforts: [] }],
    history: () => ({ turns, requests: [] }),
  }, (url, init = {}) => {
    if (url === '/api/agent/chats/c/edit-message') {
      const payload = JSON.parse(String(init.body))
      attempts.push(payload)
      if (attempts.length === 1) return Response.json({ error: { message: '请重试' } }, { status: 409 })
      turns = [turn('new', payload.text)]
      return { chat: 'c', turn: 'new' }
    }
  })
  const edit = '.ag-user-actions [aria-label="编辑消息"]'
  const input = '.ag-edit-message textarea'
  const main = await wait('.ag-compose textarea') as HTMLTextAreaElement
  const thread = await wait('.ag-messages')
  thread.scrollTop = 73
  assert.equal((await wait('.ag-user-actions time')).textContent, '14:04')
  expectText('.ag-steer time', '14:05')
  assert.equal(find(edit), null)
  find('[aria-label="复制消息"]').click()
  assert.equal(copied, first.input.text)
  turns[1].status = 'running'
  stream().emit('refresh', { started: chat.id })
  await wait('.ag-working')
  assert.equal(find(edit), null)
  find('.ag-steer [aria-label="复制消息"]').click()
  assert.equal(copied, '补充')
  turns[1].status = 'completed'
  stream().emit('refresh', { started: chat.id })
  await wait(edit)
  expectLength(all(edit), 2)
  const thumbnail = find('.ag-sent-images img')
  assert.ok(thumbnail)
  fill(main, '保留草稿')
  find(edit).click()
  const field = await wait(input) as HTMLTextAreaElement
  assert.equal(field.value, first.input.text)
  assert.equal(document.activeElement, field)
  assert.equal(find('.ag-sent-images img'), thumbnail)
  assert.equal(find('.ag-sent-images + .ag-user'), null, 'editing does not leave an empty bubble')
  fill(field, '取消改动')
  keyDown(field, 'Escape')
  await wait(edit)
  assert.equal(document.activeElement, find(edit))
  assert.equal(find('.ag-sent-images img'), thumbnail)
  assert.equal(find('.ag-user').textContent, first.input.text)
  assert.equal(thread.scrollTop, 73)
  find(edit).click()
  const next = await wait(input) as HTMLTextAreaElement
  fill(next, '新内容')
  next.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
  expectLength(attempts, 0)
  find('.ag-edit-message .ag-primary').click()
  await wait('.ag-edit-message [role="alert"]')
  assert.equal(next.value, '新内容')
  turns.push(turn('three', '其他窗口发来'))
  stream().emit('refresh', { started: chat.id })
  await wait('.ag-edit-message [role="status"]')
  keyDown(next, 'Enter')
  expectLength(attempts, 1)
  find('.ag-edit-message .ag-primary').click()
  await waitFor(() => find('.ag-user')?.textContent === '新内容')
  assert.deepEqual(attempts, [{ turn: 'one', after: 'two', text: '新内容' }, { turn: 'one', after: 'three', text: '新内容' }])
  assert.equal(main.value, '保留草稿')
  assert.equal(find('.ag-messages'), thread)
  assert.equal(find(input), null)
})

clientTest('Reply actions follow the latest turn and chat times apply only to the opening prompt and final reply', async (mount, t) => {
  const project = { id: 'p', name: 'project', bindings: {} }
  const chat = { id: 'c', project: project.id, provider: 'test', title: '消息', mode: 'ask' }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const startedAt = new Date().setHours(14, 14, 0, 0)
  const lastMessageAt = startedAt + 5 * 60000
  const turns = ['a', 'b', 'c'].map(id => ({
    id, chat: chat.id, status: 'completed', input: { text: '提问 ' + id, images: [] },
    items: [{ id, type: 'message', phase: 'final_answer', text: '答复 **' + id + '**',
      sentAt: id === 'a' ? startedAt + 60000 : undefined }],
  }))
  const stream = windowStream(t)
  let copied = ''
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (s: string) => { copied = s } }, configurable: true })
  await openChat(t, mount, {
    project, chat, provider, models: [{ id: 'model', name: 'Model', efforts: [] }],
    history: () => ({ turns, requests: [] }),
  }, url => {
    if (url === '/api/agent/chats/c/summary') return { startedAt, lastMessageAt }
  })
  await wait('.ag-reply-actions.latest time')
  const rows = [...document.querySelectorAll<HTMLElement>('.ag-reply-actions')]
  assert.deepEqual(rows.map(row => row.classList.contains('latest')), [false, false, true])
  assert.deepEqual(rows.map(row => row.querySelector('time')?.textContent), ['14:15', undefined, '14:19'])
  assert.equal(rows[2].querySelector('button')!.nextElementSibling?.tagName, 'TIME')
  assert.deepEqual([...document.querySelectorAll('.ag-user-actions time')].map(time => time.textContent), ['14:14'])
  rows[0].querySelector('button')!.click()
  assert.equal(copied, '答复 **a**')
  const feed = find('.ag-messages')
  feed.scrollTop = 92
  turns.push({ ...turns[2], id: 'd', status: 'running', items: [] })
  stream().emit('refresh', { started: chat.id })
  await wait('.ag-working')
  absent('.ag-reply-actions.latest')
  assert.equal(all('.ag-reply-actions')[2], rows[2])
  const reply = { id: 'last', type: 'message', text: '新回复', sentAt: lastMessageAt + 60000 }
  stream().emit('turn', { turn: { id: 'd', chat: 'c', status: 'completed', items: [reply] }, requests: [] })
  assert.equal((await wait('.ag-reply-actions.latest time')).textContent, '14:20')
  expectCount('.ag-reply-actions', 4)
  assert.equal(rows[2].querySelector('time')?.textContent, '14:19')
  assert.equal(feed.scrollTop, 92)
})
