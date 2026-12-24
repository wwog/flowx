/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
// @ts-expect-error browser JS
import { boot } from '../packages/client-kernel/src/kernel.js'
import { BASE_ENABLED, startExampleHost, type TestHost } from './host-helpers.ts'
import { makeTempDir, writeSteps } from './helpers.ts'
import type { Message } from '../packages/app-tmm/src/index.ts'
// @ts-expect-error browser JS
import { fieldElement } from '../plugins/ui-workbench/client.modules/views/fields.js'

const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const enabledPlugins = [...BASE_ENABLED, 'flowx-apps', 'flowx-app-tmm', 'flowx-node-tmm']
const actions = [{ id: 'yes', label: '通过' }, { id: 'no', label: '拒绝' }]

async function fixture(t: TestContext) {
  const workflowDir = makeTempDir()
  const modulePath = join(workflowDir, 'sdk.cjs')
  writeFileSync(modulePath, `
    const sent = [], messages = [], quotedMessages = {}
    module.exports = { sent, messages, quotedMessages, JsImSdk: { create(account, config) {
      if (config.env !== 'Dev' || !config.cacheDir || account !== 'alice') throw Error()
      function send(id, chat, body, quote, callback, method) {
        sent.push({ id, chat, body, method })
        callback(null, { code: 1 })
        setImmediate(() => callback(null, { code: body === 'fail' ? 3 : 2 }))
        return Promise.resolve()
      }
      return {
        setEventBridge(name, callback) { module.exports[name] = callback },
        async getMessage(id) {
          const original = sent.find(s => s.id === id)
          return { message: { amid: id, content: original.body, msgType: 22, status: 9,
            sequence: 1, sender: 'alice', aChatId: original.chat } }
        },
        removeEventBridge(name) { delete module.exports[name] },
        setAuthCode(code) { if (code !== 'once') throw Error() },
        async initUser() {}, async tryInitUser() {}, async destroy() {},
        async getChat(aChatId) { return { aChatId } },
        async getAllChatList() { return [
          { aChatId: 'g_team', name: '', displayTime: Date.now() + 500 },
          { aChatId: 's_alice_bob', name: 's_alice_bob', displayTime: 1 },
        ] },
        sendCustomMsg: (...args) => send(...args, 'custom'),
        sendTextMsg: (...args) => send(...args, 'text'),
        sendAtMsg: (...args) => send(...args, 'at'),
        async getImageDimensions() { return { width: 10, height: 12 } },
        sendImageMsg(id, chat, path, w, h, rotate, thumb, original, cb) { return send(id, chat, path, null, cb, 'image') },
        async getOlderMessages() { return { messages: messages.slice().reverse(), quotedMessages } },
      }
    } } }
  `)
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith(`/flowx-app-tmm/native/im-ffi-node.${process.platform}-${process.arch}.node`)) {
        return { url: pathToFileURL(modulePath).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  const sdk = createRequire(import.meta.url)(modulePath) as {
    messagesUpsert(): void; sent: Array<{ id: string; chat: string; body: string; method: string }>; messages: Message[]; quotedMessages: Record<string, Message>
  }
  const original = globalThis.fetch
  const profile = { name: '小林', requests: 0 }
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return original(url, init)
    assert.ok(url.startsWith('https://dev-im-api.tmmgn.com/'))
    if (/\/(getGroups|getUserListInfo|getGroupMemberIds)$/.test(url)) {
      assert.equal(new Headers(init.headers).get('token'), 'secret-token')
      const { ids, id } = JSON.parse(String(init.body))
      if (url.endsWith('/getUserListInfo') && ids?.[0] === 'alice') {
        profile.requests++
        return Response.json({ code: 0, data: { items: [
          { id: 'someone', name: '其他用户' },
          { id: 'alice', name: profile.name, phone: 'private' },
        ] } })
      }
      if (id) assert.equal(id, 'g_team')
      else assert.deepEqual(ids, [url.endsWith('getGroups') ? 'g_team' : 'bob'])
      const items = id ? ['bob'] : [{ id: ids[0], name: ids[0] === 'bob' ? '小明' : '研发', phone: 'private' }]
      return Response.json({ code: 0, data: { items } })
    }
    const data = url.endsWith('/generateLoginQrCodeV2')
      ? { expire: Date.now() + 30000, value: [1, 2, 3], url_pre: 'tmm://login/' }
      : url.endsWith('/getScanQrCodeResV2') ? { status: 2, token: 'secret-token' }
      : { ak: 'TMMTMM', auid: 'alice', authcode: 'once' }
    return Response.json({ code: 200, data })
  })
  const dataDir = makeTempDir()
  const start = () => startExampleHost({ enabledPlugins, workflowDir, dataDir })
  writeSteps(workflowDir, 'card', ['tmm.card', { chatId: 'g_team', title: '评审', html: '<p>{{input.text}}</p>', actions }],
    ['tmm.receive', { replyTo: { message: '{{step1}}', action: 'yes' }, sender: 'bob' }])
  writeSteps(workflowDir, 'send', ['tmm.send', { chatId: 'g_team', text: '{{input.text}}' }])
  writeSteps(workflowDir, 'rich', ['tmm.card', { chatId: 'g_team', title: '{{input.title}}', html: '<p><b>{{input.text}}</b></p>' }])
  writeSteps(workflowDir, 'unsafe', ['tmm.card', { chatId: 'g_team', html: '<button>bad</button>' }])
  writeSteps(workflowDir, 'mention', ['tmm.send', { chatId: 'g_team', messageType: 'at', members: ['bob'], text: '注意' }])
  writeSteps(workflowDir, 'picture', ['tmm.send', { chatId: 'g_team', messageType: 'image', path: '/tmp/example.png' }])
  writeSteps(workflowDir, 'all', ['tmm.receive'])
  writeSteps(workflowDir, 'filter', ['tmm.receive', { chatId: 'g_team', filter: 'OK' }])
  writeSteps(workflowDir, 'early', ['tmm.card', { chatId: 'g_team', html: '<strong>开始</strong>', actions }],
    ['delay', { durationMs: 100 }], ['tmm.receive', { replyTo: { message: '{{step1}}' } }])
  writeSteps(workflowDir, 'quote', ['tmm.send', { chatId: 'g_team', text: '开始' }],
    ['tmm.receive', { replyTo: { message: '{{step1}}' } }])
  const h = await start()
  t.after(() => h.host.stop())
  const scan = (body: unknown) => h.url('/api/apps/tmm/scan', { ...post, body })
  assert.equal((await h.url('/api/apps/tmm/scan', { method: 'POST' })).status, 403)
  const first = await (await scan({ dev: true })).json()
  assert.match(first.image, /^data:image\/gif;base64,/)
  const next = await (await scan({ dev: true })).json()
  assert.equal((await scan({ ticket: first.ticket })).status, 409)
  assert.deepEqual(await (await scan({ ticket: next.ticket })).json(), { status: 2 })
  const preview = await (await h.url('/api/apps?local=1')).text()
  assert.equal(profile.requests, 0)
  assert.match(preview, /开发环境/)
  assert.doesNotMatch(preview, /secret-token|once|alice|private/)
  const apps = await (await h.url('/api/apps')).text()
  assert.match(apps, /"connected"/)
  assert.doesNotMatch(apps, /secret-token|once|alice|private/)
  return { ...sdk, profile, notify: () => sdk.messagesUpsert(), h, start, workflows: h.host.ctx.workflows }
}

test('TMM account view shows a nickname and local data root, refreshes and disappears after disconnect', async t => {
  const { h, profile } = await fixture(t)
  const path = join(h.dataDir, 'tmm')
  const url = '/api/apps/tmm/profile'
  assert.equal((await h.url(url, { method: 'POST' })).status, 403)
  assert.deepEqual(await (await h.url(url, post)).json(), {
    nickname: '小林', environment: '开发环境', dataDir: path, chats: { direct: 1, groups: 1 },
  })
  const { window } = new JSDOM('<div id="flowx-root"></div>', { url: 'http://localhost/' })
  const { document, Node } = window
  Object.assign(globalThis, { window, document, Node })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  let copied = ''
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText(text: string) { copied = text } } })
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => network(url.startsWith('/') ? h.base + url : url, init))
  const plugins = ['flowx-apps', 'flowx-app-tmm', 'ui-shell'].map(name => ({
    name, url: pathToFileURL('plugins/' + name + '/client.js').href,
  }))
  const kernel = await boot({ plugins, preferences: { startup: 'apps' } })
  t.after(() => {
    for (const { context } of [...kernel.plugins.values()].reverse()) context.dispose()
    window.close()
    for (const key of ['window', 'document', 'Node']) Reflect.deleteProperty(globalThis, key)
  })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  async function waitFor(ready: () => boolean) {
    for (let n = 0; !ready() && n < 100; n++) await delay(10)
    assert.ok(ready())
  }
  const entry = '.fx-apps-account'
  await waitFor(() => find(entry)?.textContent === 'TMM - 小林')
  assert.equal(find(entry).textContent, 'TMM - 小林')
  assert.equal(find('.fx-apps-state').textContent, '已连接 · 小林 · 开发环境')
  assert.equal(find('.fx-tmm'), null)
  find(entry).click()
  await waitFor(() => !!find('.fx-tmm-info'))
  assert.deepEqual([...document.querySelectorAll('.fx-tmm-info dd')].slice(0, 3).map(el => el.textContent),
    ['小林', '开发环境', '1 个群聊 · 1 个单聊'])
  assert.equal(find('.fx-tmm-info code').textContent, path)
  find('[aria-label="复制数据目录"]').click()
  assert.equal(copied, path)
  assert.equal(profile.requests, 1)
  profile.name = '小溪'
  find('.fx-tmm-head button').click()
  await waitFor(() => find('.fx-tmm-info dd')?.textContent === '小溪')
  assert.equal(find(entry).textContent, 'TMM - 小溪')
  find('.fx-tmm-head button:last-child').click()
  find('dialog .fx-btn-danger').click()
  await waitFor(() => !!find('dialog .fx-btn-danger:enabled'))
  assert.doesNotMatch(find('dialog').textContent, /工作流|手动开启/)
  find('dialog .fx-btn-danger').click()
  await waitFor(() => !find(entry))
  assert.equal(find('.fx-tmm'), null)
  assert.equal((await h.url(url, post)).status, 409)
})

test('TMM never substitutes account identifiers for unavailable nicknames', async t => {
  const { h, profile } = await fixture(t)
  profile.name = 'alice'
  assert.ok((await h.url('/api/apps/tmm/probe', post)).ok)
  const apps = await (await h.url('/api/apps')).text()
  assert.doesNotMatch(apps, /alice|其他用户|private/)
  assert.match(apps, /昵称暂不可用/)
  profile.name = '新昵称'
  assert.match(await (await h.url('/api/apps')).text(), /新昵称/)
})

function message(amid: string, text: string, overrides: Partial<Message> = {}): Message {
  return { amid, content: JSON.stringify({ text }), msgType: 1, sender: 'bob', aChatId: 'g_team',
    status: 9, sequence: 3, id: 3, sendTime: Date.now() + 50, ...overrides }
}

async function completed(h: TestHost, runId: string) {
  const workflows = h.host.ctx.workflows
  for (let n = 0; n < 100; n++) {
    const run = await workflows.get(runId)
    if (run?.status === 'completed') return run.output as Record<string, unknown>
    if (run?.status === 'failed') assert.fail(JSON.stringify(run.error))
    await delay(40)
  }
  assert.fail('wait was not resolved')
}

test('TMM scan, session options, send receipt, failure, disconnect and UI fields', async t => {
  const { h, sent, workflows } = await fixture(t)
  assert.deepEqual(await (await h.url('/api/apps/tmm/options', post)).json(),
    { items: [{ value: 'g_team', label: '研发', group: '群聊' }, { value: 's_alice_bob', label: '小明', group: '单聊' }] })
  const members = await h.url('/api/apps/tmm/options', { ...post, body: { field: 'members', chatId: 'g_team' } })
  assert.deepEqual(await members.json(), { items: [{ value: 'bob', label: '小明' }] })
  const run = await workflows.start('send', { text: 'hello' })
  assert.equal((await completed(h, run.runId)).messageId, sent[0]!.id)
  assert.equal(sent[0]!.body, 'hello')
  const fail = await workflows.start('send', { text: 'fail' })
  await workflows.waitForIdle()
  assert.notEqual((await workflows.get(fail.runId))?.status, 'completed')
  const meta = await (await h.url('/api/nodes')).json()
  const props = (name: string) => meta.nodes.find((n: { name: string }) => n.name === name).inputSchema.properties
  const { window } = new JSDOM()
  const { document } = window
  Object.assign(globalThis, { window, document, Node: window.Node })
  t.after(() => {
    window.close()
    for (const key of ['window', 'document', 'Node']) Reflect.deleteProperty(globalThis, key)
  })
  const source = { id: 'notify', type: 'tmm.card', title: '评审', config: { actions } }
  const target = { id: 'wait', type: 'tmm.receive' }
  const state = { draft: { nodes: [source, target], edges: [{ from: 'notify', to: 'wait' }] } }
  assert.equal(props('tmm.send').actions, undefined)
  assert.equal(props('tmm.send').html, undefined)
  const chat = fieldElement(source, 'chatId', props('tmm.card').chatId, true, '', state)
  document.body.append(chat)
  assert.equal(chat.querySelector('[data-config-key]').type, 'hidden')
  assert.doesNotMatch(chat.textContent, /chatId|输入会话/)
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => network(url.startsWith('/') ? h.base + url : url, init))
  chat.querySelector('[aria-label="选择会话"]').click()
  for (let i = 0; !chat.querySelector('[data-option]') && i < 100; i++) await delay(5)
  assert.match(chat.textContent, /研发/)
  assert.match(chat.textContent, /小明/)
  assert.doesNotMatch(chat.textContent, /g_team|s_alice_bob/)
  const search = chat.querySelector('[type="search"]')
  search.value = 'g_team'
  search.dispatchEvent(new window.Event('input'))
  assert.equal(chat.querySelector('[data-option]'), null)
  search.value = '研发'
  search.dispatchEvent(new window.Event('input'))
  assert.equal(chat.querySelectorAll('[data-option]').length, 1)
  chat.querySelector('[data-option="g_team"]').click()
  assert.equal(chat.querySelector('.fx-choice').textContent, '研发')
  const field = fieldElement(source, 'actions', props('tmm.card').actions, false, [], state)
  document.body.append(field)
  field.querySelector('button').click()
  const input = field.querySelector('[aria-label="按钮文字"]')
  input.value = '发送'
  input.dispatchEvent(new window.Event('input'))
  assert.equal(field.querySelector('[aria-label="按钮 ID"]'), null)
  const buttons = () => JSON.parse(field.querySelector('[data-config-key]').value)
  const first = buttons()[0]
  assert.equal(first.label, '发送')
  assert.match(first.id, /^[a-z][a-z0-9_-]{0,23}$/)
  field.querySelector('.fx-mini').click()
  assert.equal(field.querySelector('[data-config-key]').value, '')
  field.querySelector('button').click()
  assert.notEqual(buttons()[0].id, first.id)
  const linked = fieldElement(target, 'replyTo', props('tmm.receive').replyTo, false, undefined, state)
  document.body.append(linked)
  const select = linked.querySelector('[role="combobox"]')
  select.click()
  Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent.includes('通过'))!.click()
  assert.deepEqual(JSON.parse(select.value), { message: '{{notify}}', action: 'yes' })
  await h.url('/api/apps/tmm/disconnect', post)
  assert.equal((await h.url('/api/apps/tmm/options', post)).status, 409)
})

test('TMM disconnect turns off scheduled cards even without the scheduler plugin and a new scan leaves them off', async t => {
  const { h, sent } = await fixture(t)
  const { definitions } = h.host.ctx
  definitions.saveGraph({ id: 'daily', nodes: [
    { id: 'timer', type: 'trigger.schedule', config: { cron: '0 8 * * *' } },
    { id: 'card', type: 'tmm.card', config: { chatId: 'g_team', html: '<p>早安</p>' } },
  ], edges: [{ id: 'edge', from: 'timer', to: 'card' }] })
  const enable = () => h.url('/api/workflows/daily/triggers', { method: 'PUT', body: { enabled: true } })
  assert.ok((await enable()).ok)
  assert.ok((await h.url('/api/apps/tmm/disconnect', post)).ok)
  assert.equal(definitions.triggersEnabled('daily'), false)
  assert.equal(definitions.triggersEnabled('card'), true)
  assert.match((await (await enable()).json()).error.message, /TMM 未绑定/)
  const scan = (body: unknown) => h.url('/api/apps/tmm/scan', { ...post, body })
  const { ticket } = await (await scan({ dev: true })).json()
  assert.deepEqual(await (await scan({ ticket })).json(), {
    status: 2, workflowsToEnable: [{ id: 'daily', title: 'daily' }],
  })
  assert.equal(definitions.triggersEnabled('daily'), false)
  assert.ok((await enable()).ok)
  assert.equal(definitions.triggersEnabled('daily'), true)
  assert.deepEqual(sent, [])
})

test('only cards use custom HTML, even without buttons, and ordinary sends use native methods', async t => {
  const { h, sent, workflows } = await fixture(t)
  for (const name of ['send', 'rich', 'mention', 'picture']) {
    const { runId } = await workflows.start(name, { title: '<Title>', text: '<i>test</i>' })
    await completed(h, runId)
  }
  assert.deepEqual(sent.map(s => s.method), ['text', 'custom', 'at', 'image'])
  assert.equal(sent[0]!.body, '<i>test</i>')
  const { raw, kind } = JSON.parse(sent[1]!.body)
  assert.equal(kind, 'workflow-card')
  assert.ok(raw.includes('<p><b>&lt;i&gt;test&lt;/i&gt;</b></p>'))
  assert.match(raw, /&lt;Title&gt;/)
  assert.doesNotMatch(raw, /<button|data-sw-interactive/)
  assert.deepEqual(sent[2]!.body, [{ type: 'u', value: 'bob', value1: 'bob' }, { type: 't', value: ' 注意' }])
  const bad = await workflows.start('unsafe')
  await workflows.waitForIdle()
  assert.equal((await workflows.get(bad.runId))?.status, 'failed')
  assert.equal(sent.length, 4)
})

test('TMM card waits survive restart, reject manual resume and ignore other messages, actions and actors', async t => {
  const { h, workflows, sent, messages, start } = await fixture(t)
  const { runId } = await workflows.start('card', { text: '<hello> & hi' })
  await workflows.waitForIdle()
  const run = await workflows.get(runId)
  assert.equal(run?.status, 'waiting', JSON.stringify(run?.error))
  assert.ok(run.wait?.managed)
  await assert.rejects(workflows.resume(run.wait.waitId, {}), /节点插件/)
  const { id, body } = sent[0]!
  const { taskId, raw } = JSON.parse(body)
  assert.match(raw, /&lt;hello&gt; &amp; hi/)
  assert.match(raw, /data-sw-action="yes"/)
  await h.host.stop()
  function response(amid: string, changes = {}, extra = {}) {
    const json = { taskId, cardId: id, action: 'yes', label: '通过', ...changes }
    const raw = Buffer.from(JSON.stringify({ kind: 'workflow-response', json })).toString('base64')
    return message(amid, '', { msgType: 22, content: JSON.stringify({ raw }), ...extra })
  }
  messages.push(response('other', { cardId: 'other' }), response('task', { taskId: 'x' }),
    response('action', { action: 'no', label: '拒绝' }), response('actor', {}, { sender: 'other' }),
    response('chat', {}, { aChatId: 'other' }), response('bad-label', { label: '拒绝' }), response('deleted', {}, { status: -3 }), response('forwarded', {}, { extra: '{"act":1}' }), response('correct'))
  const second = await start()
  t.after(() => second.host.stop())
  assert.deepEqual(await completed(second, runId), { messageId: 'correct', sender: 'bob', chatId: 'g_team',
    action: 'yes', label: '通过', text: '通过', type: 22 })
  assert.equal(sent.length, 1)
  assert.doesNotMatch(JSON.stringify(await second.host.ctx.workflows.getEvents(runId)), /secret-token|once/)
})

test('TMM matches an early button reply without a second notification', async t => {
  const { h, workflows, sent, messages } = await fixture(t)
  const { runId } = await workflows.start('early')
  for (let i = 0; !sent.length && i < 50; i++) await delay(1)
  const { id, body } = sent[0]!
  const json = { taskId: JSON.parse(body).taskId, cardId: id, action: 'no', label: '拒绝' }
  messages.push(message('early', '', { msgType: 22, content: JSON.stringify({ kind: 'workflow-response', json }) }))
  const output = await completed(h, runId)
  assert.equal(output.messageId, 'early')
  assert.equal(output.action, 'no')
  assert.equal(sent.length, 1)
})

test('TMM receives new messages with optional filters, quoted replies and cancellation', async t => {
  const { h, workflows, sent, messages, quotedMessages, notify } = await fixture(t)
  messages.push(message('old', 'OK', { sendTime: Date.now() - 1000 }))
  const runs = await Promise.all(['all', 'filter', 'quote', 'all'].map(name => workflows.start(name)))
  await workflows.waitForIdle()
  await workflows.cancel(runs[3]!.runId)
  await delay(30)
  assert.equal((await workflows.get(runs[1]!.runId))?.status, 'waiting')
  messages.push(message('first', 'hello'), message('filtered', 'OK'), message('quoted', 'reply'))
  quotedMessages.quoted = message(sent[0]!.id, '开始', { sequence: 1 })
  notify()
  for (const [i, expected] of ['first', 'filtered', 'quoted'].entries()) {
    assert.equal((await completed(h, runs[i]!.runId)).messageId, expected)
  }
  assert.equal((await workflows.get(runs[3]!.runId))?.status, 'cancelled')
})

test('Apps QR dialog refreshes on environment change and cancels its ticket on close', async t => {
  // @ts-expect-error browser JS
  const { apply } = await import('../plugins/flowx-apps/client.js')
  const { window } = new JSDOM('<body></body>', { url: 'http://localhost/' })
  const { document } = window
  Object.assign(globalThis, { window, document, Node: window.Node })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new window.Event('close')) },
  })
  const requests: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps' || url === '/api/apps?local=1') return Response.json([{ id: 'tmm', name: 'TMM', category: '即时通讯',
      status: 'disconnected', view: 'tmm', qr: true, scanEnvironment: true, icon: '/api/apps/tmm/icon' }])
    assert.equal(url, '/api/apps/tmm/scan')
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ ticket: String(requests.length), image: 'data:image/gif;base64,AA==', expires: Date.now() + 30000 })
  })
  type Page = { node: HTMLElement; dispose(): void }
  let page!: Page
  apply({ on() {}, effect: (setup: () => () => void) => t.after(setup()), get: (key: string) => key === 'apps.view.tmm' ? () => {} : undefined,
    shell: { registerPage(_: unknown, render: (props: { sidebar: HTMLElement }) => Page) {
    page = render({ sidebar: document.createElement('div') })
  } } })
  t.after(() => {
    page.dispose()
    window.close()
    for (const key of ['window', 'document', 'Node']) Reflect.deleteProperty(globalThis, key)
  })
  document.body.append(page.node)
  await delay(0)
  document.querySelector<HTMLButtonElement>('[aria-label="＋ 连接 TMM"]')!.click()
  await delay(0)
  assert.equal(document.querySelector<HTMLImageElement>('dialog img')!.hidden, false)
  const env = document.querySelector('select')!
  env.selectedIndex = 1
  env.dispatchEvent(new window.Event('change'))
  await delay(0)
  document.querySelector('dialog')!.close()
  assert.deepEqual(requests, [{ dev: false }, { ticket: '1', cancel: true }, { dev: true }, { ticket: '3', cancel: true }])
})
