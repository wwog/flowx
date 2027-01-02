import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { agentStore } from '../packages/agent/src/store.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { expectLength } from './assertions.ts'
import { makeTempDir } from './helpers.ts'

function fixture(t: TestContext) {
  const dir = makeTempDir()
  const store = agentStore(dir)
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  db.prepare(`INSERT INTO agent_chats(id,project,provider,owner,title,mode,updated)
    VALUES ('sample','','fixture','fixture','','test',0)`).run()
  const insert = db.prepare('INSERT INTO agent_turns(id,chat,input,status,items) VALUES (?,?,?,?,?)')
  function add(id: string, text: string, items: object[] = [], status = 'completed', to?: string) {
    insert.run(id, 'sample', JSON.stringify({ text, to, images: ['attachment'] }), status, JSON.stringify(items))
  }
  return { add, store, preview: () => store.preview('sample'), messages: () => store.messages('sample') }
}

test('preview uses provider replay rules and sending respects the edit boundary', t => {
  const { add, store } = fixture(t)
  const format = (text: string, phase?: string) => phase === 'commentary' ? '' : text.trim()
  add('first', '', [{ type: 'message', text: 'omit', phase: 'commentary' },
    { type: 'message', text: ' ok ' }, { type: 'message', text: ' q ', questions: [{}] }])
  add('second', 'b')
  assert.deepEqual(store.messages('sample', format, 'second'), [{ role: 'assistant', text: 'ok\n q ' }])
  assert.deepEqual(store.preview('sample', format).turns, [
    { id: 'first', units: 6, partial: false }, { id: 'second', units: 1, partial: false },
  ])
})

test('history preview excludes non-conversation turns and counts merged messages without exposing text', t => {
  const { add, preview, messages } = fixture(t)
  assert.deepEqual(preview(), { mode: 'messages', limit: 64000, maxTurns: 32, used: 0, retained: 0, total: 0, turns: [] })
  add('a', 'a', [
    { type: 'message', text: 'b' }, { type: 'activity', text: 'not included' },
    { type: 'message', text: 'c' }, { type: 'user', text: 'd' }, { type: 'message', text: '🌈' },
  ])
  add('b', 'ignored', [], 'failed')
  add('c', 'ignored', [], 'interrupted')
  add('d', 'ignored', [], 'completed', 'channel')
  assert.deepEqual(messages(), [
    { role: 'user', text: 'a' }, { role: 'assistant', text: 'b\nc' },
    { role: 'user', text: 'd' }, { role: 'assistant', text: '🌈' },
  ])
  assert.deepEqual(preview(), { mode: 'messages', limit: 64000, maxTurns: 32, used: 7, retained: 1, total: 1,
    turns: [{ id: 'a', units: 7, partial: false }] })
})

test('the latest 32 eligible turns stay in chronological order', t => {
  const { add, preview, messages } = fixture(t)
  for (let i = 1; i <= 32; i++) add(String(i), String(i))
  assert.equal(preview().retained, 32)
  add('33', '33')
  const p = preview()
  assert.equal(p.total, 33)
  assert.deepEqual(p.turns.map(turn => turn.id), Array.from({ length: 32 }, (_, i) => String(i + 2)))
  assert.deepEqual(messages().map(message => message.text), p.turns.map(turn => turn.id))
})

test('a previous oversized turn ends selection without skipping back to shorter turns', t => {
  const { add, preview, messages } = fixture(t)
  add('oldest', 'x')
  add('middle', 'abc')
  add('latest', 'y'.repeat(63998))
  assert.deepEqual(preview().turns, [{ id: 'latest', units: 63998, partial: false }])
  expectLength(messages(), 1)
  add('exact', 'zz')
  assert.equal(preview().used, 64000)
  assert.deepEqual(preview().turns.map(turn => turn.partial), [false, false])
})

test('the latest oversized turn splits the budget and repairs a truncated surrogate pair', t => {
  const { add, preview, messages } = fixture(t)
  add('long', 'p'.repeat(31999) + '🌈', [{ type: 'message', text: 'r'.repeat(50000) }])
  assert.deepEqual(messages(), [
    { role: 'user', text: 'p'.repeat(31999) + '\uFFFD' }, { role: 'assistant', text: 'r'.repeat(32000) },
  ])
  assert.deepEqual(preview().turns, [{ id: 'long', units: 64000, partial: true }])
  assert.equal(preview().used, 64000)
})
