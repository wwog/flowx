/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('Agent previews only the current suggestion and accepts it into an editable draft without sending', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const provider = { id: 'demo', name: 'Codex', canSuggestPrompt: true, modes: [{ id: 'ask', name: '由我批准' }] }
  const project = { id: 'p', name: 'Project', bindings: {} }
  const chat = { id: 'c', project: project.id, title: '图标', provider: provider.id, mode: 'ask' }
  const settings = { promptSuggestions: true }
  const turn = { id: '1', chat: chat.id, status: 'running', input: { text: '添加图标', images: [] },
    items: [{ id: 'm', type: 'message', text: '已添加。' }] }
  const suggested = '历史记录里之前没有图标的也自动补齐，不要等重新访问才有。'
  const delayed = Promise.withResolvers<Response>()
  const requests: string[] = []
  const sent: any[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [], providers: [provider], settings })
    if (url === '/api/agent/models/demo') return Response.json([{ id: 'm', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/chats/c/prompt-suggestion') {
      const { turn } = JSON.parse(String(init.body))
      assert.equal(new Headers(init.headers).get('x-flowx-agent'), '1')
      requests.push(turn)
      return turn === '1' ? delayed.promise : Response.json({ turn, suggestion: suggested })
    }
    if (url === '/api/agent/turns') {
      sent.push(JSON.parse(String(init.body)))
      return Response.json({ chat: 'c' })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const input = await waitFor(() => document.querySelector<HTMLTextAreaElement>('.ag-box textarea'))
  const history = await waitFor(() => document.querySelector<HTMLElement>('.ag-messages'))
  history.scrollTop = 175
  const update = (id: string, status = 'completed') => {
    Object.assign(turn, { id, status })
    stream().emit('refresh', { started: chat.id })
  }
  const key = (key: string, fields: KeyboardEventInit = {}) =>
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...fields }))
  const fill = (value: string) => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const preview = () => input.placeholder === suggested
  const normal = () => input.placeholder === '向 Codex 提问'
  assert.deepEqual(requests, [])
  stream().emit('turn', { turn: { ...turn, status: 'completed' }, requests: [] })
  await waitFor(() => requests.length === 1)
  fill('已有草稿')
  delayed.resolve(Response.json({ turn: '1', suggestion: '不应出现' }))
  await sleep(25)
  assert.equal(input.value, '已有草稿')
  assert.ok(normal())
  update('2')
  await sleep(25)
  fill('')
  await waitFor(preview)
  assert.equal(input.value, '')
  assert.equal(document.querySelector('.ag-send')?.hasAttribute('disabled'), true)
  assert.equal(history.scrollTop, 175)
  assert.equal(document.querySelector('.ag-box textarea'), input)
  assert.ok(key('Tab', { shiftKey: true }))
  assert.ok(key('ArrowRight', { altKey: true }))
  assert.ok(key('Enter', { isComposing: true }))
  assert.ok(key('Tab', { keyCode: 229 }))
  assert.equal(input.value, '')
  assert.ok(!key('Escape'))
  await waitFor(normal)
  assert.ok(key('Tab'))
  for (const [index, shortcut] of ['Tab', 'ArrowRight', 'Enter'].entries()) {
    update(String(3 + index))
    await waitFor(preview)
    assert.ok(!key(shortcut))
    await waitFor(() => input.value === suggested)
    key('Enter', { repeat: true })
    assert.equal(sent.length, 0)
    fill('')
    await waitFor(normal)
  }
  update('6')
  await waitFor(preview)
  settings.promptSuggestions = false
  stream().emit('refresh', {})
  await waitFor(normal)
  assert.ok(key('Tab'))
  settings.promptSuggestions = true
  stream().emit('refresh', {})
  await waitFor(preview)
  document.querySelector<HTMLElement>('.ag-accept')!.click()
  await waitFor(() => input.value === suggested)
  assert.equal(document.activeElement, input)
  assert.equal(sent.length, 0)
  fill('只补齐最近一周的记录。')
  await sleep(15)
  key('Enter')
  await waitFor(() => sent.length === 1 && !input.value)
  assert.equal(sent[0].text, '只补齐最近一周的记录。')
})
