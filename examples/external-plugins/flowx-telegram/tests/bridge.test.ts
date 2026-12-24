import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { join } from 'node:path'
import { makeTempDir, sleep, writeGraph, writeSteps } from '../../../../tests/helpers.ts'
import { BASE_ENABLED, startExampleHost } from '../../../../tests/host-helpers.ts'

const token = '123456:secret-test-token'
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const root = '/api/apps/telegram/'
const png = Buffer.from('89504e470d0a1a0a01', 'hex')
async function until(check: () => unknown) {
  for (let tries = 0; tries < 300; ++tries) {
    if (await check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for Telegram')
}

function message(text: string, user = 91, chat = user, extra = {}) {
  return { message: { text, from: { id: user, first_name: '本人' },
    chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private', title: '测试群' },
    date: Math.floor(Date.now() / 1000), ...extra } }
}

async function fixture(t: TestContext) {
  const dir = makeTempDir()
  writeSteps(dir, 'wait', ['telegram.receive', { filter: 'ok' }])
  writeSteps(dir, 'ask', ['telegram.confirm', { question: '是否批准？' }])
  writeSteps(dir, 'send', ['telegram.send', { text: 'Hello', chatId: '{{input.chat}}' }])
  writeSteps(dir, 'manage', ['telegram.send', { text: 'First' }],
    ['telegram.edit', { messageId: '{{step1.messageId}}', text: 'Edited' }],
    ['telegram.delete', { messageId: '{{step2.messageId}}' }])
  writeSteps(dir, 'photo', ['telegram.send', { path: '{{input.path}}', messageType: 'image' }])
  writeSteps(dir, 'document', ['telegram.send', { path: '{{input.path}}', messageType: 'file', filename: 'test.txt' }])
  writeGraph(dir, { id: 'echo', graph: {
    nodes: [{ id: 'tg', type: 'trigger.telegram', config: { filter: '/echo' } },
      { id: 'send', type: 'telegram.send', config: { text: '{{input.text}}' } }],
    edges: [{ id: 'a', from: 'tg', to: 'send' }],
  } })
  const original = fetch
  const calls: any[] = []
  const polls: any[] = []
  const prompts: any[] = []
  let blocked = false, network = false, counter = 0, number = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return original(url, init)
    assert.equal(init.redirect, 'error')
    if (url === 'https://api.telegram.org/file/bot' + token + '/photos/1.png') return new Response(png)
    assert.ok(url.startsWith('https://api.telegram.org/bot' + token + '/'))
    const method = url.split('/').at(-1)
    const input = init.body instanceof FormData ? init.body : JSON.parse(String(init.body))
    if (method === 'getUpdates') return new Promise((resolve, reject) => {
      const signal = init.signal!
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      polls.push({ signal, offset: input.offset, answer: (result: object[]) => resolve(Response.json({ ok: true, result })) })
    })
    calls.push({ method, input })
    if (network) throw new Error(url)
    const result = method === 'getMe' ? { is_bot: true, id: 123456, username: 'flowx_bot' }
      : method === 'getWebhookInfo' ? { url: blocked ? 'https://example.test' : '' }
      : method === 'getFile' ? { file_path: 'photos/1.png' } : { message_id: ++number }
    return Response.json({ ok: true, result })
  })
  let provider: { dispose(): void }
  async function start(dataDir?: string) {
    const h = await startExampleHost({ dataDir, workflowDir: dir,
      externalPluginDirs: [join(import.meta.dirname, '..')],
      enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-agent', 'flowx-telegram'] })
    provider = h.host.ctx.plugin({ name: 'test-provider', inject: ['agents'], apply(ctx) {
      ctx.agents.register({ id: 'codex', name: 'test', modes: [{ id: 'read-only', name: '只读' }],
        models: async () => [{ id: 'model', name: 'Test', default: true, efforts: [], images: true }],
        async run(input, sink) {
          prompts.push(input)
          sink.item({ id: '1', type: 'activity', text: 'internal' })
          sink.item({ id: '2', type: 'message', phase: 'final_answer', text: 'reply ' + input.text })
        },
      })
    } })
    return h
  }
  let h = await start()
  t.after(() => h.host.stop())
  const request = async (action: string, body = {}) => (await h.url(root + action, { ...post, body })).json()
  const status = () => request('settings', { action: 'status' })
  const settings = async (action: string, args = {}) => request('settings', { action, binding: (await status()).binding, ...args })
  async function update(data: any, id = ++counter) {
    await until(() => polls.length && !polls.at(-1).signal.aborted)
    const poll = polls.at(-1)
    if (data.message) data.message.message_id = id
    poll.answer([{ update_id: id, ...data }])
    await until(() => polls.at(-1) !== poll)
  }
  async function bind() {
    assert.equal((await request('bind', { token })).ok, true)
    const { link } = await settings('setup')
    assert.equal((await settings('setup')).link, link)
    const text = '/start ' + new URL(link).searchParams.get('start')
    await update(message(text, 42, -9))
    assert.equal((await status()).owner, undefined)
    await update(message(text))
    assert.equal((await status()).owner, '91')
    await update(message(text, 42))
    assert.equal((await status()).owner, '91')
    const enabled = await h.url('/api/workflows/echo/triggers', { method: 'PUT', body: { enabled: true } })
    assert.equal(enabled.status, 200, await enabled.text())
  }
  async function run(name: string, input = {}, status = 'completed') {
    const workflows = h.host.ctx.workflows
    const { runId } = await workflows.start(name, input)
    await until(async () => (await workflows.get(runId))!.status !== 'running')
    const result = (await workflows.get(runId))!
    assert.equal(result.status, status, JSON.stringify(result.error))
    return result
  }
  return { get h() { return h }, calls, prompts, polls, bind, update, run, request, status, settings,
    disableProvider() { provider.dispose() },
    hook(value: boolean) { blocked = value }, network(value: boolean) { network = value },
    async restart() { await h.host.stop(); h = await start(h.dataDir) } }
}

test('Apps, private pairing, group authorization, redaction and lifecycle', async t => {
  const f = await fixture(t)
  f.hook(true)
  assert.match((await f.request('bind', { token })).error.message, /Webhook/)
  assert.equal(f.polls.length, 0)
  f.hook(false)
  await f.bind()
  const catalog = await (await f.h.url('/api/nodes')).json()
  assert.equal(catalog.nodes.filter((n: any) => n.plugin === 'flowx-telegram' && !n.builtin).length, 5)
  assert.equal(catalog.triggers.at(-1).type, 'trigger.telegram')
  assert.equal(f.h.host.ctx.triggers?.get('telegram')?.plugin, 'flowx-telegram')
  assert.equal((await f.h.url(root + 'settings', { method: 'POST', body: { action: 'status' } })).status, 403)
  assert.ok(!(await (await f.h.url('/api/apps')).text()).includes(token))
  assert.ok(!JSON.stringify(await f.status()).includes(token))
  await f.update(message('/flowx@flowx_bot', 42, -98))
  assert.ok(!(await f.status()).candidate)
  await f.update(message('/flowx@flowx_bot', 91, -98))
  assert.equal((await f.status()).candidate.id, '-98')
  await f.run('send', { chat: '-98' }, 'failed')
  await f.settings('allow', { group: '-98' })
  await f.run('send', { chat: '-98' })
  assert.equal(f.calls.at(-1).input.chat_id, '-98')
  await f.settings('remove', { group: '-98' })
  await f.run('send', { chat: '-98' }, 'failed')
  await f.run('manage')
  assert.deepEqual(f.calls.slice(-3).map(x => x.method), ['sendMessage', 'editMessageText', 'deleteMessage'])
  f.network(true)
  const failure = await f.run('send', { chat: '91' }, 'failed')
  assert.ok(!JSON.stringify(await f.h.host.ctx.workflows.getEvents(failure.runId)).includes(token))
  const poll = f.polls.at(-1)
  assert.ok((await f.request('probe')).error)
  assert.ok(poll.signal.aborted)
  f.network(false)
  assert.ok((await f.request('probe')).ok)
  assert.equal((await f.status()).owner, '91')
  await f.request('disconnect')
  assert.ok(f.polls.at(-1).signal.aborted)
  assert.equal(f.h.host.ctx.definitions.triggersEnabled('echo'), false)
  await f.request('bind', { token })
  assert.ok(!(await f.status()).owner)
})

test('regenerating private links invalidates the old one and auto-binds only the default project', async t => {
  const f = await fixture(t)
  assert.equal((await f.request('bind', { token })).ok, true)
  const first = await f.settings('setup')
  assert.equal('projects' in first, false)
  const next = await f.settings('pair', { project: 'forged' })
  assert.notEqual(next.link, first.link)
  const start = (link: string) => f.update(message('/start ' + new URL(link).searchParams.get('start')))
  await start(first.link)
  assert.ok(!(await f.status()).owner)
  await start(next.link)
  const data = await f.status()
  assert.equal(data.owner, '91')
  assert.equal(data.link, '')
  assert.ok(data.connected)
  const agent = await (await f.h.url('/api/agent')).json()
  assert.equal(agent.channels.length, 1)
  assert.equal(data.project, agent.projects.find((item: any) => item.self).id)
  assert.equal((await f.settings('setup')).chat, data.chat)
  assert.ok((await f.settings('agent', { project: '' })).error)
  const enabled = await f.status()
  await f.h.url('/api/agent/turns', { method: 'POST', headers: { 'x-flowx-agent': '1' },
    body: { chat: enabled.chat, project: enabled.project, provider: 'codex', text: 'direct', direct: true } })
  await until(() => f.calls.at(-1)?.input.text === 'direct')
  assert.equal(f.calls.at(-1)?.input.chat_id, '91')
  assert.equal(f.prompts.length, 0)
})

test('exclusive managed waits, attachments, persisted offset and message triggers', async t => {
  const f = await fixture(t)
  await f.bind()
  const first = await f.run('wait', {}, 'waiting')
  const second = await f.run('wait', {}, 'waiting')
  const before = f.polls.at(-1)
  await f.restart()
  assert.equal(before.signal.aborted, true)
  assert.equal(f.polls.at(-1).offset, before.offset)
  const { workflows } = f.h.host.ctx
  await f.update(message('ok', 42))
  await f.update(message('/echo ok', 91, 91, { photo: [{ file_id: 'photo' }] }))
  const data = (await workflows.get(first.runId))!.output as any
  assert.equal(data.messageType, 'image')
  assert.equal(data.size, png.length)
  await f.run('photo', { path: data.attachmentId })
  assert.ok(f.calls.at(-1).input.get('photo'))
  await f.update(message('ok', 91, 91, { document: { file_id: 'file', file_name: 'test.txt' } }))
  const file = (await workflows.get(second.runId))!.output as any
  assert.equal(file.filename, 'test.txt')
  await f.run('document', { path: file.attachmentId })
  assert.equal(f.calls.at(-1).input.get('document').name, 'test.txt')
  const runs = () => workflows.list({ definitionId: 'echo' })
  assert.equal((await runs()).length, 0)
  await f.update(message('/echo hello'), 99)
  await f.update(message('/echo hello'), 99)
  assert.equal((await runs()).length, 1)
  assert.equal(f.calls.at(-1).input.text, '/echo hello')
  f.h.host.ctx.definitions.setTriggersEnabled('echo', false)
  await f.update(message('/echo hello'), 100)
  assert.equal((await runs()).length, 1)
})

test('a failed journal write keeps the cursor and retries the original workflow, not a later wait', async t => {
  const f = await fixture(t)
  await f.bind()
  const { workflows } = f.h.host.ctx
  const before = f.polls.at(-1).offset
  t.mock.method(f.h.host.ctx.runStore, 'appendIfSeq', () => { throw new Error('temporary write failure') }, { times: 1 })
  await f.update(message('/echo ok'), 99)
  assert.equal(f.polls.at(-1).offset, before)
  const wait = await f.run('wait', {}, 'waiting')
  await f.update(message('/echo ok'), 99)
  assert.equal(f.polls.at(-1).offset, 100)
  assert.equal((await workflows.list({ definitionId: 'echo' })).length, 1)
  assert.equal((await workflows.get(wait.runId))?.status, 'waiting')
  await workflows.cancel(wait.runId)
})

test('confirmation is bound to the original sender, message, session and managed wait', async t => {
  const f = await fixture(t)
  await f.bind()
  const { runId } = await f.run('ask', {}, 'waiting')
  const { input } = f.calls.at(-1)
  const wait = (await f.h.host.ctx.workflows.listWaits({ onlyOpen: true }))[0]
  assert.ok(wait.managed)
  await assert.rejects(f.h.host.ctx.workflows.resume(wait.waitId, {}))
  await f.restart()
  const { workflows } = f.h.host.ctx
  function click(user: number, id: number, choice: number) {
    return f.update({ callback_query: { id: 'query', from: { id: user },
      message: { chat: { id: 91 }, message_id: id }, data: input.reply_markup.inline_keyboard[0][choice].callback_data } })
  }
  await click(42, 1, 0)
  await click(91, 2, 0)
  assert.equal((await workflows.get(runId))!.status, 'waiting')
  await click(91, 1, 1)
  await click(91, 1, 0)
  assert.equal(((await workflows.get(runId))!.output as any).approved, false)
})

test('Codex channel stays private and persists, waits and triggers take precedence', async t => {
  const f = await fixture(t)
  await f.bind()
  const project = (await (await f.h.url('/api/agent')).json()).projects[0].id
  const data = await f.status()
  assert.equal(data.project, project)
  assert.deepEqual((await (await f.h.url('/api/apps')).json())[0].agentChat, { project, chat: data.chat })
  assert.ok(data.connected, JSON.stringify(data))
  await f.update(message('private picture', 91, 91, { photo: [{ file_id: 'id' }] }))
  await until(() => f.calls.at(-1).input.text === 'reply private picture')
  assert.equal(f.prompts[0].channel.space, 'telegram')
  assert.equal(f.prompts[0].mode, 'read-only')
  assert.equal(f.prompts[0].images.length, 1)
  await f.restart()
  assert.equal((await f.status()).chat, data.chat)
  await f.update(message('/echo hello'))
  await f.run('wait', {}, 'waiting')
  await f.update(message('ok'))
  await f.update(message('private', 42))
  await f.update(message('group', 91, -10))
  assert.equal(f.prompts.length, 1)
  await f.update(message('new'))
  await until(() => f.prompts.length === 2)
  assert.equal(f.prompts[1].channel.chat, data.chat)
  await f.request('disconnect')
  assert.ok(f.polls.at(-1).signal.aborted)
  assert.equal(f.prompts.length, 2)
})

test('unaccepted private messages survive a provider outage and are delivered once in order after restart', async t => {
  const f = await fixture(t)
  await f.bind()
  f.disableProvider()
  await f.update(message('first'))
  await f.update(message('second'))
  assert.ok((await f.status()).warning)
  assert.equal(f.prompts.length, 0)
  await f.restart()
  await f.settings('setup')
  await until(() => f.calls.at(-1)?.input.text === 'reply second')
  assert.deepEqual(f.prompts.map(p => p.text), ['first', 'second'])
  await f.restart()
  await f.update(message('third'))
  await until(() => f.prompts.length === 3)
  assert.equal(f.prompts.at(-1).text, 'third')
})

test('a group accepts only its owner and an old wait cannot move to a replacement binding', async t => {
  const f = await fixture(t)
  await f.bind()
  await f.update(message('/flowx@flowx_bot', 91, -98))
  await f.settings('allow', { group: '-98' })
  const { definitions, workflows } = f.h.host.ctx
  definitions.saveGraph({ id: 'group', nodes: [
    { id: 'tg', type: 'trigger.telegram', config: { chatId: '-98', filter: '/news' } },
    { id: 'answer', type: 'telegram.send', config: { text: 'result', chatId: '{{input.chatId}}' } },
  ], edges: [{ id: 'a', from: 'tg', to: 'answer' }] })
  await f.update(message('/news', 42, -98))
  await f.update(message('/news@different_bot', 91, -98))
  await f.update(message('/news', 91))
  const runs = () => workflows.list({ definitionId: 'group' })
  assert.equal((await runs()).length, 0)
  await f.update(message('/news@flowx_bot', 91, -98))
  assert.equal((await runs()).length, 1)
  assert.equal(f.calls.at(-1).input.chat_id, '-98')
  const old = await f.run('wait', {}, 'waiting')
  const previous = (await f.status()).binding
  await f.bind()
  assert.notEqual((await f.status()).binding, previous)
  assert.deepEqual((await f.status()).groups, [])
  assert.ok((await f.request('settings', { action: 'pair', binding: previous })).error)
  const current = await f.run('wait', {}, 'waiting')
  await f.update(message('ok'))
  assert.equal((await workflows.get(old.runId))!.status, 'waiting')
  assert.equal((await workflows.get(current.runId))!.status, 'completed')
  await workflows.cancel(old.runId)
})
