import assert from 'node:assert/strict'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { agentStore } from '../packages/agent/src/store.ts'
import { projectWriters } from '../packages/agent-codex/src/writers.ts'
import type { Connection, Event } from '../packages/agent-codex/src/rpc.ts'
import { agentJson as json, agentRequest as api, codexOptions } from './agent-helpers.ts'
import { hostFor } from './host-helpers.ts'
import { waitFor } from './helpers.ts'

async function fixture(t: TestContext) {
  const options = codexOptions()
  const binary = options.plugins['flowx-agent-codex'].binary
  const host = await hostFor(t, options)
  const project = (await json(host)).projects[0].id
  const prompt = { project, provider: 'codex', model: 'test' }
  const { chat, turn } = await json(host, '/turns', { ...prompt, text: 'first' })
  const path = '/chats/' + chat
  const history = async () => (await json(host, path)).turns
  await waitFor(async () => (await history())[0]?.status === 'completed')
  const store = agentStore(host.dataDir, host.dir)
  const position = () => JSON.parse(store.chat(chat)!.session!)
  const file = binary + '.' + position().threadId
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  const save = () => writeFileSync(file, JSON.stringify(raw))
  const flag = (name: string, on = true) => on ? writeFileSync(binary + '.' + name, '') : unlinkSync(binary + '.' + name)
  const sync = () => json(host, path + '/sync', { threadId: 'foreign', session: 'foreign', view: 'test' })
  const release = () => json(host, path + '/release', { threadId: 'foreign' })
  const unread = async () => (await json(host)).chats.find((c: any) => c.id === chat).unreadTurn
  const read = (turn: string) => json(host, path + '/read', { turn })
  return { host, chat, path, prompt, history, position, raw, save, flag, sync, release, turn, store, unread, read }
}

test('a second Codex process reports an unfinished turn as interrupted until completion or an explicit stop', async t => {
  const f = await fixture(t)
  await f.read(f.turn)
  await f.release()
  f.flag('occupied')
  const initial = f.position()
  const user = { id: 'u', type: 'userMessage', content: [{ type: 'text', text: '啦啦啦' }] }
  const pending = { id: 'next', status: 'interrupted', startedAt: 100, completedAt: null, durationMs: null, items: [user] }
  f.raw.appended = [pending]
  f.save()
  assert.deepEqual(await f.sync(), { occupied: true, added: 0, inProgress: true })
  assert.deepEqual(f.position(), initial)
  assert.equal((await f.history()).length, 1)
  assert.equal(await f.unread(), null)
  const completed = { ...pending, status: 'completed', completedAt: 106, durationMs: 5765,
    items: [user, { id: 'a', type: 'agentMessage', phase: 'final_answer', text: '收到' }] }
  f.raw.appended = [completed, { ...pending, id: 'stopped', completedAt: 107, durationMs: 0 }]
  f.save()
  assert.deepEqual(await f.sync(), { occupied: true, added: 2 })
  const turns = await f.history()
  assert.equal(turns[1].items[0].text, '收到')
  assert.equal(turns[2].status, 'interrupted')
  assert.equal(await f.unread(), turns[1].id)
  await f.read(turns[1].id)
  assert.deepEqual(await f.sync(), { occupied: true, added: 0 })
  assert.equal(await f.unread(), null)
})

test('recheck an incomplete imported position even when the native turn id is unchanged', async t => {
  const f = await fixture(t)
  await f.release()
  f.flag('occupied')
  const session = JSON.stringify({ threadId: f.position().threadId, turnId: 'same' })
  const input = { text: '啦啦啦', images: [] }
  f.store.appendProjectTurns(f.chat, f.store.chat(f.chat)!.session!, [{ session, status: 'interrupted', input, items: [] }])
  const stale = (await f.history()).at(-1)
  const items = [{ id: 'user', type: 'userMessage', content: [{ type: 'text', text: input.text }] }]
  f.raw.appended = [{ id: 'same', status: 'interrupted', items }]
  f.save()
  assert.deepEqual(await f.sync(), { occupied: true, added: 0, inProgress: true })
  f.raw.appended[0] = { id: 'same', status: 'completed', durationMs: 5765,
    items: [...items, { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: '同步完成' }] }
  f.save()
  const results = await Promise.all([f.sync(), f.sync()])
  assert.deepEqual(results.map(r => r.added).sort(), [0, 1])
  const turns = await f.history()
  assert.equal(turns.length, 2)
  assert.equal(turns[1].status, 'completed')
  assert.equal(turns[1].input.text, input.text)
  assert.equal(turns[1].items[0].text, '同步完成')
  assert.equal(turns[1].durationMs, 5765)
  assert.notEqual(turns[1].id, stale.id)
  await f.read(stale.id)
  assert.equal(await f.unread(), turns[1].id)
  await f.read(turns[1].id)
  assert.equal(await f.unread(), null)
})

test('a retained writer still rechecks a provisional import when Codex finishes the same turn', async t => {
  const f = await fixture(t)
  await f.release()
  const pending = { id: 'late', status: 'interrupted', items: [] }
  f.raw.appended = [pending]
  f.raw.last = pending
  f.save()
  assert.deepEqual(await f.sync(), { occupied: false, added: 1 })
  assert.equal((await json(f.host)).chats[0].canRelease, true)
  f.raw.last = f.raw.appended[0] = { ...pending, status: 'completed', completedAt: 10,
    items: [{ id: 'answer', type: 'agentMessage', text: '最终回复', phase: 'final_answer' }] }
  f.save()
  assert.deepEqual(await f.sync(), { occupied: false, added: 1 })
  assert.deepEqual(await f.sync(), { occupied: false, added: 0 })
  const turns = await f.history()
  assert.equal(turns.length, 2)
  assert.equal(turns[1].items[0].text, '最终回复')
})

test('removing a project releases its Codex writer and keeps the position for reopening', async t => {
  const f = await fixture(t)
  const { host, prompt } = f
  const { cwd } = (await json(host)).projects[0]
  const previous = f.position()
  await json(host, '/projects/' + prompt.project + '/hide', {})
  assert.equal((await api(host, f.path + '/sync', {})).status, 404)
  await json(host, '/projects', { cwd })
  assert.equal((await json(host)).chats[0].canRelease, false)
  assert.deepEqual(f.position(), previous)
  f.flag('occupied')
  assert.deepEqual(await f.sync(), { occupied: true, added: 0 })
})

test('a failed worktree task cannot leave a chat offering sync against the original checkout', async t => {
  const f = await fixture(t)
  // The temporary project is not a Git repository. Worktree setup will fail.
  await assert.rejects(f.host.host.ctx.agents.call({ ...f.prompt, chat: f.chat, strategy: 'resume',
    text: 'isolated', schedule: { worktree: true, concurrency: 1, maxQueued: 32 } }, { runId: 'isolated', callIndex: 1 }, new AbortController().signal))
  const entry = f.store.chat(f.chat)!
  assert.ok(entry.worktreeTurn)
  assert.equal((await json(f.host)).chats[0].canSync, undefined)
  assert.equal((await api(f.host, f.path + '/sync', {})).status, 400)
  assert.equal((await f.history())[0].id, f.turn)
})

test('only a registered project chat imports the suffix, including structured replies, while another app owns it', async t => {
  const f = await fixture(t)
  const { host, prompt, chat, path, raw, flag } = f
  const original = f.position()
  assert.equal((await json(host)).chats[0].canSync, true)
  assert.equal((await json(host)).chats[0].canRelease, true)
  flag('occupied')
  // Already held by Flowx. Never try to resume on top of a loaded thread.
  assert.deepEqual(await f.sync(), { occupied: false, added: 0 })
  await f.release()
  await f.release()
  assert.equal((await json(host)).chats[0].canRelease, false)
  assert.deepEqual(f.position(), original)
  const text = '<send_user_message_question_reply>\n' + JSON.stringify([
    { questionItemId: 'x', question: '口味？', answer: '酱香' },
    { questionItemId: 'y', question: '主食？', answer: '面' },
  ]) + '\n</send_user_message_question_reply>'
  raw.appended = [{ id: 'next', status: 'completed', startedAt: 123, completedAt: 456, durationMs: 300, items: [
    { id: 'external-upload', type: 'userMessage', content: [{ type: 'text', text: '再问一次' },
      { type: 'image', imageRef: { turnId: 'next', itemId: 'external-upload', index: 1, sourceKey: 'expected' } }] },
    { id: 'q', type: 'agentMessage', text: '选口味', questions: [{ title: '口味？' }, { title: '主食？' }] },
    { id: 'hidden', type: 'reasoning', content: ['private'] },
    { id: 'image', type: 'imageView', path: '/private/anything' },
    { id: 'reply', type: 'userMessage', content: [{ type: 'text', text }] },
    { id: 'a', type: 'agentMessage', phase: 'final_answer', text: '红烧牛腩面', completedAtMs: 455123 },
  ] }, { id: 'working', status: 'inProgress', items: [] }]
  raw.history.push(['user', '再问一次'], ['assistant', '红烧牛腩面'])
  f.save()
  const concurrent = await Promise.all([f.sync(), f.sync()])
  assert.deepEqual(concurrent.map(r => r.added).sort(), [0, 1])
  assert.ok(concurrent.every(r => r.occupied && r.inProgress))
  const turns = await f.history()
  assert.equal(turns.length, 2)
  assert.equal(turns[0].id, f.turn)
  assert.equal(turns[1].input.text, '再问一次')
  assert.match(turns[1].input.images[0], /^data:image\/png;base64,/)
  assert.equal(turns[1].items[0].questions.length, 2)
  assert.deepEqual(turns[1].items[1].responses, [{ question: '口味？', answer: '酱香' }, { question: '主食？', answer: '面' }])
  assert.equal(turns[1].items.at(-1).sentAt, 455123)
  assert.doesNotMatch(JSON.stringify(turns), /private|questionItemId|remote-thread|send_user_message/)
  assert.deepEqual(f.position(), { threadId: original.threadId, turnId: 'next' })
  const stale = await api(host, '/turns', { ...prompt, chat, text: 'stale draft', after: f.turn })
  assert.equal(stale.status, 409)
  assert.equal((await f.history()).length, 2)
  assert.equal((await json(host, '/insights')).undated, 0)
  const branch = await json(host, path + '/branch', { turn: turns[1].id })
  assert.equal((await api(host, '/chats/' + branch.chat + '/sync', { session: original })).status, 400)
  assert.equal((await api(host, '/chats/' + branch.chat + '/release', {})).status, 400)
  assert.equal((await json(host, '/chats/' + branch.chat)).turns[1].items.at(-1).text, '红烧牛腩面')
  raw.appended.pop()
  raw.last = raw.appended[0]
  f.save()
  flag('occupied', false)
  flag('local-writer')
  assert.deepEqual(await f.sync(), { occupied: true, added: 0 })
  flag('local-writer', false)
  assert.deepEqual(await f.sync(), { occupied: false, added: 0 })
  await json(host, '/turns', { ...prompt, chat, text: 'show-history' })
  const continued = await waitFor(async () => {
    const latest = (await f.history()).at(-1)
    return latest.status === 'completed' && latest.id !== turns[1].id && latest
  })
  assert.deepEqual(JSON.parse(continued.items[0].text).slice(-2), raw.history.slice(-2))
  assert.equal(f.position().threadId, original.threadId)
})

test('sync checks the owner, project and retained turn even across pages, and release refuses running jobs', async t => {
  const f = await fixture(t)
  const { host, path, raw, flag } = f
  const original = f.position()
  await f.release()
  raw.appended = Array.from({ length: 13 }, (_, i) => ({ status: 'completed', id: 'external-' + i,
    items: [{ id: 'q', type: 'userMessage', content: [{ type: 'text', text: String(i) }] }] }))
  raw.last = raw.appended.at(-1)
  f.save()
  for (const name of ['missing', 'moved', 'resume-failed']) {
    flag(name)
    const res = await api(host, path + '/sync', {})
    assert.equal(res.status, 409)
    assert.doesNotMatch(await res.text(), /remote-thread/)
    flag(name, false)
  }
  const anchor = raw.positions.shift()
  f.save()
  assert.equal((await api(host, path + '/sync', {})).status, 409)
  assert.equal((await f.history()).length, 1)
  assert.deepEqual(f.position(), original)
  raw.positions.push(anchor)
  f.save()
  assert.deepEqual(await f.sync(), { occupied: false, added: 13 })
  assert.deepEqual((await f.history()).slice(1).map((t: any) => t.input.text), Array.from({ length: 13 }, (_, i) => String(i)))
  const { turn } = await json(host, '/turns', { ...f.prompt, chat: f.chat, text: 'wait' })
  assert.equal((await api(host, path + '/release', {})).status, 409)
  assert.equal((await api(host, path + '/sync', {})).status, 409)
  await json(host, path + '/interrupt', { turn })
})

test('project writers protect open views, release the oldest beyond ten inactive, and expire after three hours', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const released: string[] = []
  const rpc = {
    reusable: true, ended: new Promise(() => {}), hold: () => () => {},
    listen(id: string, receive: (e: Event) => void) {
      receive({ method: 'thread/closed', params: { threadId: id } })
      return () => {}
    },
    async call(method: string, { threadId }: { threadId: string }) {
      assert.equal(method, 'thread/unsubscribe')
      released.push(threadId)
      return { status: 'unsubscribed' }
    },
  } as unknown as Connection
  const writers = projectWriters()
  const retain = (id: string) => writers.retain(rpc, { thread: { id } }, 'turn')
  retain('current')
  writers.view('current', 'a', true)
  writers.view('current', 'b', true)
  writers.view('current', 'a', false)
  for (let i = 0; i < 11; i++) retain(String(i))
  assert.deepEqual(released, ['0'])
  writers.view('current', 'b', false)
  assert.equal(released.length, 2)
  t.mock.timers.tick(3 * 3600_000 - 1)
  assert.equal(released.length, 2)
  t.mock.timers.tick(1)
  assert.equal(new Set(released).size, 12)
})

test('imported in-app browser calls retain the completion title without reviving a remote tab or tool output', async t => {
  const f = await fixture(t)
  await f.release()
  f.flag('occupied')
  const call = (id: string, backend: string) => ({
    id, type: 'mcpToolCall', server: 'cua_repl', tool: 'js', arguments: { title: '打开网页', code: 'private' },
    result: { _meta: { 'codex/toolSurface': { kind: 'browserUse', backend, tab: 'private' } }, content: [] },
  })
  f.raw.appended = [{ id: 'next', status: 'completed', durationMs: 1200, items: [
    { id: 'user', type: 'userMessage', content: [{ type: 'text', text: '查看页面' }] },
    call('one', 'iab'), call('two', 'iab'),
    { id: 'summary', type: 'agentMessage', phase: 'commentary', text: '::browser-complete{title="已检查页面"}' },
    call('other', 'chrome'),
    { id: 'next-browser', type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_browser',
      arguments: { action: 'fill', title: '填写内容', text: 'private' } },
    { id: 'end', type: 'agentMessage', phase: 'final_answer', text: '完成' },
  ] }]
  f.save()
  assert.equal((await f.sync()).added, 1)
  const { items } = (await f.history()).at(-1)
  assert.equal(items[0].tool.browser.session, items[2].tool.browser.session)
  assert.equal(items[2].tool.browser.action, 'finish')
  assert.equal(items[2].text, '已检查页面')
  assert.ok(!items[3].tool.browser)
  assert.notEqual(items[4].tool.browser.session, items[0].tool.browser.session)
  assert.equal(items[4].text, '填写内容')
  assert.doesNotMatch(JSON.stringify(items), /private|browser-complete/)
})
