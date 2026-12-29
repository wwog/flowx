import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { agentStore, type Turn } from '../packages/agent/src/store.ts'
import { toolCounts } from '../packages/agent/src/insights.ts'
import type { TaskOrigin } from '../packages/agent/src/tasks.ts'
import type { Item } from '../packages/agent/src/provider.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir } from './helpers.ts'

const range = { days: 2, offset: 0, limit: 20, archived: false }
const secret = 'private-fixture-content'
const read: Item = { id: 'read', type: 'activity', text: secret, action: { type: 'read', target: secret } }

function setup(t: TestContext) {
  const dir = makeTempDir('agent-insights-')
  t.after(() => closeFlowxDatabase(dir))
  const store = agentStore(dir)
  const db = openFlowxDatabase(dir)
  const project = store.projects()[0].id
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  function add(id: string, chat: string, updated: number, options: {
    origin?: TaskOrigin; usage?: Turn['usage']; items?: Item[]; failed?: boolean; project?: string
  } = {}) {
    const entry = { id: chat, title: secret, project: options.project ?? project, provider: 'fixture', owner: 'fixture', mode: 'test', updated }
    store.start(entry, { id, chat, status: 'running', items: [] }, { text: secret, images: [] }, options.origin)
    store.save({ id, chat, status: options.failed ? 'failed' : 'completed', usage: options.usage, items: options.items ?? [] })
  }
  return { add, midnight, db, store, project }
}

test('insights count structured tools once per turn and exclude private content', t => {
  const { store, add, midnight } = setup(t)
  const items: Item[] = [read, read, { id: 'compact', type: 'activity', text: secret },
    { id: 'mcp', type: 'activity', text: secret, tool: { name: secret } }]
  assert.deepEqual(toolCounts(items), { read: 1, tool: 1 })
  add('yesterday', 'one', midnight - 1, { items, usage: { totalTokens: 15, inputTokens: 10, cachedInputTokens: 3, outputTokens: 5 } })
  add('today', 'one', midnight, { items: [read], usage: { totalTokens: 30, inputTokens: 20, outputTokens: 10, partial: true } })
  add('failed', 'two', midnight + 1, { failed: true })
  const result = store.insights({ ...range, limit: 1 })
  assert.equal(result.count, 2)
  assert.equal(result.chats.length, 1)
  assert.equal(result.chats[0].id, 'two')
  assert.equal(store.insights({ ...range, offset: 1 }).chats[0].id, 'one')
  assert.deepEqual(result.totals, { sessions: 2, turns: 3, failed: 1, tools: 3, measured: 2, partial: 1,
    totalTokens: 45, inputTokens: 30, outputTokens: 15, cachedInputTokens: 3, cacheInputTokens: 10 })
  assert.deepEqual(result.tools, [{ name: 'read', count: 2 }, { name: 'tool', count: 1 }])
  assert.deepEqual(result.days.map(d => d.sessions), [1, 2])
  assert.equal(JSON.stringify(result).includes(secret), false)
  const day = store.insights({ ...range, day: result.days[0].day })
  assert.deepEqual(day.days, result.days)
  assert.equal(day.totals.turns, 1)
  assert.equal(day.chats[0].turn, 'yesterday')
  assert.equal(day.totals.totalTokens, 15)
  assert.equal(store.insights({ ...range, days: 1 }).totals.turns, 2)
})

test('workflow attribution follows the originating node even without the run store', t => {
  const { store, add, midnight } = setup(t)
  const origin = { runId: 'run', definitionId: 'daily', callIndex: 0 }
  add('personal', 'one', midnight)
  add('first', 'one', midnight + 1, { origin, failed: true })
  add('retry', 'two', midnight + 2, { origin: { ...origin, attempt: 2 } })
  add('follow', 'one', midnight + 3, { origin: { ...origin, followup: true } })
  add('undo', 'two', midnight + 4, { origin: { ...origin, undoOf: 'retry' } })
  add('other', 'one', midnight + 5, { origin: { runId: 'other', callIndex: 0 } })
  const result = store.insights({ ...range, workflow: 'daily' })
  assert.equal(result.totals.turns, 2)
  assert.equal(result.totals.sessions, 2)
  assert.deepEqual(result.chats.map(row => row.turn), ['retry', 'first'])
  assert.equal(result.runs.length, 1)
  assert.deepEqual(result.runs[0], { ...result.totals, runId: 'run', workflow: 'daily', chat: 'two', turn: 'retry' })
  assert.deepEqual(result.workflows.map(w => [w.workflow, w.runs, w.turns]), [['daily', 1, 2], ['run:other', 1, 1]])
  assert.deepEqual(result.days.map(d => d.turns), [0, 2])
  assert.equal(store.insights(range).totals.turns, 6)
})

test('edits replace visible usage while copied branch history does not duplicate it', t => {
  const { store, add, midnight } = setup(t)
  const usage = { inputTokens: 4, outputTokens: 2, totalTokens: 6 }
  add('original', 'one', midnight, { usage, project: '' })
  const chat = store.chat('one')
  assert.ok(chat)
  const branch = store.branch(chat, 'original', chat.mode)
  assert.equal(store.preview(branch).retained, 1)
  assert.equal(store.history(branch)[0].usage, undefined)
  assert.equal(store.insights(range).undated, 0)
  assert.equal(store.insights(range).totals.totalTokens, 6)
  store.start({ ...chat, updated: midnight + 1 }, { id: 'edit', chat: 'one', status: 'running', items: [] },
    { text: 'replacement', images: [] }, undefined, undefined, 'original')
  store.save({ id: 'edit', chat: 'one', status: 'completed', items: [] })
  assert.deepEqual(store.preview('one').turns.map(row => row.id), ['edit'])
  const result = store.insights(range)
  assert.equal(result.totals.turns, 1)
  assert.equal(result.totals.measured, 0)
  assert.equal(result.chats[0].turn, 'edit')
})

test('exclude hidden projects, channels and undated turns; keep archived data separate', t => {
  const { db, store, add, midnight, project } = setup(t)
  const hidden = store.add(makeTempDir('hidden-project-'))
  add('unknown', 'old', midnight)
  add('private', 'channel', midnight)
  add('hidden', 'hidden', midnight, { project: hidden })
  add('archived', 'archive', midnight)
  db.prepare('DELETE FROM agent_turn_metrics WHERE turn=?').run('unknown')
  db.prepare('INSERT INTO agent_channels(chat,name) VALUES (?,?)').run('channel', 'test')
  db.prepare('UPDATE agent_projects SET hidden=1 WHERE id=?').run(hidden)
  store.edit('archive', 'archive', true)
  const result = store.insights(range)
  assert.equal(result.undated, 1)
  assert.equal(result.count, 0)
  assert.equal(store.insights({ ...range, project: hidden }).undated, 0)
  const archived = store.insights({ ...range, project, archived: true })
  assert.equal(archived.count, 1)
  assert.equal(archived.chats[0].id, 'archive')
  assert.equal(archived.undated, 0)
})
