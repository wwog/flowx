import assert from 'node:assert/strict'
import { expectLength } from './assertions.ts'
import { openChat } from './ui-agent-helpers.ts'
import { clientTest, fill, find, wait, windowStream } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

clientTest('Agent previews only the current suggestion and accepts it into an editable draft without sending', async (mount, t) => {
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
  await openChat(t, mount, {
    project, chat, provider, settings, models: [{ id: 'm', name: 'Model', efforts: [] }],
    history: () => ({ turns: [turn], requests: [] }),
  }, (url, init = {}) => {
    if (url === '/api/agent/chats/c/prompt-suggestion') {
      const { turn } = JSON.parse(String(init.body))
      assert.equal(new Headers(init.headers).get('x-flowx-agent'), '1')
      requests.push(turn)
      return turn === '1' ? delayed.promise : Response.json({ turn, suggestion: suggested })
    }
    if (url === '/api/agent/turns') {
      sent.push(JSON.parse(String(init.body)))
      return { chat: 'c' }
    }
  })
  const input = await wait<HTMLTextAreaElement>('.ag-box textarea')
  const history = await wait('.ag-messages')
  history.scrollTop = 175
  const update = (id: string, status = 'completed') => {
    Object.assign(turn, { id, status })
    stream().emit('refresh', { started: chat.id })
  }
  const key = (key: string, fields: KeyboardEventInit = {}) =>
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...fields }))
  const preview = () => input.placeholder === suggested
  const normal = () => input.placeholder === '向 Codex 提问'
  assert.deepEqual(requests, [])
  stream().emit('turn', { turn: { ...turn, status: 'completed' }, requests: [] })
  await waitFor(() => requests.length === 1)
  fill(input, '已有草稿')
  delayed.resolve(Response.json({ turn: '1', suggestion: '不应出现' }))
  await sleep(25)
  assert.equal(input.value, '已有草稿')
  assert.ok(normal())
  update('2')
  await sleep(25)
  fill(input, '')
  await waitFor(preview)
  assert.equal(input.value, '')
  assert.equal(find('.ag-send')?.hasAttribute('disabled'), true)
  assert.equal(history.scrollTop, 175)
  assert.equal(find('.ag-box textarea'), input)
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
    expectLength(sent, 0)
    fill(input, '')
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
  find('.ag-accept').click()
  await waitFor(() => input.value === suggested)
  assert.equal(document.activeElement, input)
  expectLength(sent, 0)
  fill(input, '只补齐最近一周的记录。')
  await sleep(15)
  key('Enter')
  await waitFor(() => sent.length === 1 && !input.value)
  assert.equal(sent[0].text, '只补齐最近一周的记录。')
})
