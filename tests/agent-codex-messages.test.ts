import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../packages/agent/src/provider.ts'
import { agentStore } from '../packages/agent/src/store.ts'
import { transcript } from '../packages/agent-codex/src/events.ts'
import { messageText } from '../packages/agent-codex/src/message-text.ts'
import { expectLength } from './assertions.ts'
import { hostFor } from './host-helpers.ts'

const marker = '::browser-complete{title="Checked Computer Use availability"}'

function stream() {
  const updates: Item[] = []
  const { record, items } = transcript({
    signal: new AbortController().signal, session() {}, item(item) { updates.push(item) }, async ask() { assert.fail() },
  })
  return {
    updates, items,
    start(id: string, phase?: string, text = '') {
      record({ method: 'item/started', params: { item: { type: 'agentMessage', id, phase, text } } })
    },
    append(itemId: string, text: string) {
      for (const delta of text) record({ method: 'item/agentMessage/delta', params: { itemId, delta } })
    },
    complete(id: string, fields: object = {}) {
      record({ method: 'item/completed', params: { item: { type: 'agentMessage', id, ...fields } } })
    },
  }
}

test('Codex browser completion never appears in streamed updates or splits the actual computer calls', () => {
  const { start, append, complete, items, updates } = stream()
  const tool = { type: 'mcpToolCall', server: 'cua_repl', tool: 'js', arguments: { title: '查看窗口' } }
  complete('computer', tool)
  start('mark', 'commentary', '::bro')
  append('mark', marker.slice(5))
  complete('mark')
  complete('mark', { text: marker })
  append('late-phase', marker + '\n')
  complete('late-phase', { phase: 'commentary', text: marker })
  append('no-phase', marker)
  complete('no-phase')
  complete('no-phase', { text: marker })
  start('escaped', 'commentary')
  append('escaped', '  ::browser-complete{title="Checked \\"} register\\""}\r\n')
  complete('escaped')
  complete('next', tool)
  complete('answer', { text: '检查结束', phase: 'final_answer' })
  assert.deepEqual(updates.map(i => i.text), ['查看窗口', '查看窗口', '检查结束'])
  assert.deepEqual([...items.keys()], ['computer', 'next', 'answer'])
})

test('Codex sleep records a requested duration without splitting the surrounding tool heading', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const headings: string[] = []
  const { record, items, labels } = transcript({
    signal: new AbortController().signal, session() {}, item() {}, async ask() { assert.fail() },
  }, undefined, async input => { headings.push(input) })
  const complete = (item: object) => record({ method: 'item/completed', params: { item } })
  complete({ type: 'agentMessage', id: 'm', phase: 'commentary', text: '核对菜单' })
  complete({ type: 'webSearch', id: 'web', query: '菜单' })
  const pause = { type: 'sleep', id: 'pause', durationMs: 60000 }
  record({ method: 'item/started', params: { item: pause } })
  complete(pause)
  complete({ type: 'commandExecution', id: 'cmd', command: 'pwd' })
  t.mock.timers.tick(250)
  assert.deepEqual(items.get('pause')?.action, { type: 'wait', durationMs: 60000 })
  assert.deepEqual(headings.map(text => JSON.parse(text).tools), [['web', 'command']])
  labels!.stop()
})

test('Codex keeps ordinary text, examples, unknown directives, questions and plans intact', () => {
  const { start, append, complete, items, updates } = stream()
  start('explain', 'commentary')
  append('explain', '::bro')
  expectLength(updates, 0)
  append('explain', 'wn{color="red"}')
  assert.equal(updates.at(-1)?.text, '::brown{color="red"}')
  complete('explain')
  for (const text of [
    '语法是 ' + marker, marker + ' 是标记', '`' + marker + '`', '> ' + marker, '    ' + marker,
    '::browser-complete{title=""}', '::browser-complete{}', '::browser-complete{title="unfinished"',
    '::other-tool{title="done"}', ':::writing{title="文档"}\n正文\n:::',
    '```text\n' + marker + '\n::git-push{cwd="/tmp"}\n```', '~~~~\n' + marker + '\n~~~\n' + marker + '\n~~~~',
    '例子 ``<oai-mem-citation>`` 保留', '说明 `<oai-mem-citation>` 保留',
    '解释 <oai-mem-citation> 的用法\n下一行',
  ]) assert.equal(messageText(text, 'commentary'), text)
  assert.equal(messageText(marker, 'final_answer'), marker)
  assert.equal(messageText('检查前\n' + marker + '\n检查后'), '检查前\n检查后')
  assert.equal(messageText('```text\n' + marker + '\n```'), '```text\n' + marker + '\n```')
  complete('question', { text: marker, phase: 'commentary', questions: [{ title: '批准吗？' }] })
  complete('plan', { type: 'plan', text: marker })
  assert.equal(items.get('question')?.questions?.[0].text, '批准吗？')
  assert.equal(items.get('plan')?.text, marker)
})

test('Codex strips recognized metadata without losing prose or review feedback', () => {
  const { start, append, complete, items, updates } = stream()
  start('mixed', 'commentary')
  append('mixed', marker + '\n查看完毕。\n::git-stage{cwd="/tmp"}\n::git-commit{cwd="/tmp"}\n继续检查。')
  complete('mixed')
  assert.equal(items.get('mixed')?.text, '查看完毕。\n继续检查。')
  assert.ok(updates.every(item => !item.text.includes(':')))
  const text = '本次检查完成。\n\n::inbox-item{title="状态" summary="完成"}\n::archive-thread{}'
  assert.equal(messageText(text), '本次检查完成。')
  const review = '::code-comment{title="检查空值" body="这里可能为空" file="src/a.ts" start=4 end=6 priority=1}'
  const expected = '> **[P1] 检查空值** · src/a.ts:4–6\n>\n> 这里可能为空'
  assert.equal(messageText(review), expected)
  assert.equal(messageText(review.replace(' body', '\n  body').replace(' file', '\n  file')), expected)
  assert.equal(messageText('::code-comment{title="残缺"}'), '::code-comment{title="残缺"}')
  assert.equal(messageText('::codex-realtime-inline{}\n正文'), '正文')
  assert.equal(messageText('<proposed_plan>\n# 方案\n步骤\n</proposed_plan>'), '# 方案\n步骤')
})

test('Codex memory citation and skip markers do not leak in fragments', () => {
  const { start, append, complete, updates, items } = stream()
  start('skip', 'commentary')
  append('skip', ':: SKIP_COMPLETION ::')
  complete('skip')
  start('reply', 'final_answer')
  append('reply', '答复<oai-mem-citation>\nprivate\n</oai-mem-citation>。')
  complete('reply')
  assert.deepEqual([...items.values()].map(i => i.text), ['答复。'])
  assert.ok(updates.every(i => '答复。'.startsWith(i.text)))
  assert.equal(messageText('答复\n[oai-mem-citation]private</oai-mem-citation>'), '答复')
  assert.equal(messageText('~~~\n<oai-mem-citation>代码</oai-mem-citation>\n~~~'), '~~~\n<oai-mem-citation>代码</oai-mem-citation>\n~~~')
})

test('stored Codex turns omit control messages in history and counts, preserving user and tool text', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent', 'flowx-agent-codex'] })
  const store = agentStore(h.dataDir)
  const project = store.projects()[0].id
  for (const [id, owner] of [['chat', 'flowx-agent-codex'], ['unrelated', 'other']]) {
    const turn = { id, chat: id }
    store.start({ id, project, owner, provider: 'codex', title: 'test', mode: 'ask', updated: 1 },
      { ...turn, status: 'running', items: [] }, { text: marker, images: [] })
    store.save({ ...turn, status: 'completed', items: [
      { id: 'operation', type: 'activity', text: '查看窗口', detail: marker },
      { id: 'hidden', type: 'message', phase: 'commentary', text: marker },
      { id: 'unphased', type: 'message', text: marker },
      { id: 'follow-up', type: 'user', text: marker },
      { id: 'answer', type: 'message', phase: 'final_answer', text: '已完成\n::git-push{cwd="/tmp"}' },
    ] })
  }
  const read = async (path: string) => (await h.url('/api/agent/chats/' + path)).json()
  const { turns: [turn] } = await read('chat')
  assert.equal(turn.input.text, marker)
  assert.deepEqual(turn.items.map((i: Item) => i.text), ['查看窗口', marker, '已完成'])
  assert.equal(turn.items[0].detail, marker)
  assert.equal((await read('chat/summary')).messageCount, 3)
  assert.equal((await read('unrelated/summary')).messageCount, 5)
  assert.equal((await read('unrelated')).turns[0].items[1].text, marker)
  assert.deepEqual(store.messages('chat', messageText).map(m => m.text), [marker, marker, '已完成'])
  assert.equal(store.history('chat')[0].items[1].text, marker)
})
