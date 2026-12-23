/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
// @ts-expect-error browser JS
import { boot } from '../packages/client-kernel/src/kernel.js'
import type { Prompt } from '../packages/agent/src/provider.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir, sleep } from './helpers.ts'
import { startExampleHost, type TestHost } from './host-helpers.ts'

const enabledPlugins = ['flowx-server', 'flowx-agent', 'flowx-apps', 'flowx-app-weixin']
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const agent = { method: 'POST', headers: { 'x-flowx-agent': '1' } }

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for the Weixin bridge')
}

function message(id: string, text: string) {
  return { message_id: id, message_type: 1, message_state: 2, from_user_id: 'private-user',
    to_user_id: 'private-bot', context_token: 'private-context-' + id, item_list: [{ type: 1, text_item: { text } }] }
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const imageUrl = 'data:image/png;base64,' + png.toString('base64')
function photo(id: string, items: object[], caption = '') {
  const msg = message(id, caption)
  return { ...msg, item_list: [
    ...items.map(image_item => ({ type: 2, image_item })), ...(caption ? msg.item_list : []),
  ] }
}

async function fixture(t: TestContext) {
  const original = globalThis.fetch
  const statuses: object[] = []
  const polls: { cursor: string; signal: AbortSignal; answer(data: object): void }[] = []
  const sent: any[] = []
  const prompts: Prompt[] = []
  const requests: { url: URL; headers: Headers; body: any }[] = []
  const downloads: ((signal: AbortSignal) => Response | Promise<Response>)[] = []
  let sendFailure: number | 'network' | undefined
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    if (input.startsWith('http://127.0.0.1:')) return original(input, init)
    const url = new URL(input)
    const headers = new Headers(init.headers)
    const body = init.body && JSON.parse(String(init.body))
    requests.push({ url, headers, body })
    assert.ok(url.hostname.endsWith('.weixin.qq.com'))
    assert.equal(init.redirect, 'error')
    if (url.hostname.endsWith('.cdn.weixin.qq.com')) {
      assert.equal(headers.get('authorization'), null)
      assert.equal(init.credentials, 'omit')
      return downloads.shift()!(init.signal!)
    }
    if (url.pathname.endsWith('/get_bot_qrcode')) return Response.json({ qrcode: 'hidden-qr', qrcode_img_content: 'weixin://scan' })
    if (url.pathname.endsWith('/get_qrcode_status')) return Response.json(statuses.shift())
    if (url.pathname.endsWith('/getupdates')) {
      const signal = init.signal!
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        polls.push({ cursor: body.get_updates_buf, signal, answer: data => {
          // The two adjacent uint64 message IDs cannot be distinguished as JS numbers.
          resolve(new Response(JSON.stringify(data).replace(/"message_id":"(\d+)"/g, '"message_id":$1')))
        } })
      })
    }
    if (url.pathname.endsWith('/sendmessage')) {
      sent.push(body.msg)
      if (sendFailure === 'network') throw new Error('private-network-error')
      if (sendFailure) return Response.json({ errcode: sendFailure, errmsg: 'private-error' })
    }
    return Response.json({ ret: 0 })
  })
  async function start(dataDir?: string) {
    const h = await startExampleHost({ enabledPlugins, dataDir })
    h.host.ctx.plugin({ name: 'test-channel-agent', inject: ['agents'], apply(ctx) {
      ctx.agents.register({ id: 'codex', name: 'Test', history: 'messages',
        modes: [{ id: 'ask', name: 'Ask' }, { id: 'read-only', name: '只读' }],
        models: async () => [{ id: 'test', name: 'Test', default: true, efforts: [], images: true }],
        async run(input, sink) {
          prompts.push(input)
          if (input.text === 'approve') await sink.ask({ title: 'approve?', detail: 'private-tool',
            session: { key: 'command', hint: 'all' } }, sink.signal)
          sink.item({ id: '1', type: 'activity', text: 'private-tool' })
          sink.item({ id: '2', type: 'message', phase: 'commentary', text: 'private-progress' })
          sink.item({ id: '3', type: 'message', phase: 'final_answer', text: '答复 ' + input.text })
        },
      })
    } })
    return h
  }
  let host = await start()
  t.after(() => host.host.stop())
  const scan = (body: unknown) => host.url('/api/apps/weixin/scan', { ...post, body })
  const meta = async () => (await (await host.url('/api/apps')).json())[0]
  const chats = async () => (await (await host.url('/api/agent')).json()).chats
  const confirmed = { status: 'confirmed', bot_token: 'private-token', ilink_user_id: 'private-user',
    ilink_bot_id: 'private-bot', baseurl: 'https://regional.weixin.qq.com' }
  async function bind() {
    const { ticket } = await (await scan({})).json()
    statuses.push(confirmed)
    assert.deepEqual(await (await scan({ ticket })).json(), { status: 2 })
    return (await meta()).agentChat
  }
  return { get host() { return host }, scan, meta, chats, statuses, confirmed, bind, polls, prompts, sent, requests, downloads,
    failSend(error: number | 'network') { sendFailure = error },
    async restart() {
      await host.host.stop()
      host = await start(host.dataDir)
    },
  }
}

async function history(h: TestHost, id: string) {
  return (await h.url('/api/agent/chats/' + id)).json()
}

test('Weixin accepts photo-only messages and captions, attaches decrypted images once and keeps CDN details private', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  const key = randomBytes(16)
  const cipher = createCipheriv('aes-128-ecb', key, null)
  const encrypted = Buffer.concat([cipher.update(png), cipher.final()])
  const media = { encrypt_query_param: 'private-query+/=', aes_key: key.toString('base64') }
  const first = photo('20', [{ media }])
  const full_url = 'https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=private-full'
  const next = photo('21', [
    { media: { ...media, full_url, aes_key: 'unused' }, aeskey: key.toString('hex') },
    { media: { ...media, aes_key: Buffer.from(key.toString('hex')).toString('base64') } },
    { media: { full_url } },
  ], '这几张图有什么不同？')
  f.downloads.push(...[encrypted, encrypted, encrypted, png].map(bytes => () => new Response(bytes)))
  f.polls[0].answer({ msgs: [
    { ...first, from_user_id: 'other' }, { ...first, group_id: 'other' }, first, first, next,
  ], get_updates_buf: 'after-images' })
  await until(() => f.polls.length === 2)
  const downloads = f.requests.filter(r => r.url.hostname.endsWith('.cdn.weixin.qq.com'))
  assert.equal(downloads.length, 4)
  assert.equal(downloads[0].url.searchParams.get('encrypted_query_param'), media.encrypt_query_param)
  assert.equal(downloads[1].url.href, full_url)
  assert.equal(f.prompts.length, 2)
  assert.match(f.prompts[0].text, /图片内容/)
  assert.deepEqual(f.prompts[0].images, [imageUrl])
  assert.equal(f.prompts[1].text, '这几张图有什么不同？')
  assert.deepEqual(f.prompts[1].images, [imageUrl, imageUrl, imageUrl])
  assert.doesNotMatch(JSON.stringify(f.prompts[1].history), /data:image/)
  assert.equal(f.sent[0].context_token, first.context_token)
  assert.equal(f.sent[1].context_token, next.context_token)
  assert.equal((await f.chats())[0].sendBlocked, undefined)
  assert.equal(f.polls[1].cursor, 'after-images')
  await f.restart()
  const { turns } = await history(f.host, chat)
  assert.equal(turns.length, 2)
  assert.equal(turns[0].input.source, '微信')
  assert.deepEqual(turns[0].input.images, [imageUrl])
  assert.deepEqual(turns[1].input.images, [imageUrl, imageUrl, imageUrl])
  for (const secret of ['private-query', 'private-full', key.toString('hex'), media.aes_key]) {
    assert.ok(!JSON.stringify([turns, f.prompts]).includes(secret))
  }
})

test('Weixin records invalid or excessive photos as failed, notifies the sender and continues the batch', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  const item = { media: { encrypt_query_param: 'private' } }
  f.downloads.push(() => new Response('invalid'), () => new Response('error', { status: 403 }),
    () => new Response(png, { headers: { 'content-length': String(9 * 1024 * 1024) } }),
    () => new Response(new Uint8Array(8 * 1024 * 1024 + 1)))
  const bad = photo('1', [{ media: { full_url: 'https://127.0.0.1/image?private' } }])
  f.polls[0].answer({ msgs: [
    bad, bad, photo('2', [item]), photo('3', [item], '有字也不能忽略图片'),
    photo('4', Array(7).fill(item)), photo('5', [item]), photo('6', [item]), message('7', '继续'),
  ], get_updates_buf: 'after-failure' })
  await until(() => f.polls.length === 2)
  assert.equal(f.downloads.length, 0)
  assert.equal(f.requests.some(r => r.url.hostname === '127.0.0.1'), false)
  const { turns } = await history(f.host, chat)
  assert.deepEqual(turns.map((t: any) => t.status), [...Array(6).fill('failed'), 'completed'])
  assert.deepEqual(f.prompts.map(p => p.text), ['继续'])
  assert.equal(f.sent.length, 7)
  for (let i = 0; i < 6; i++) {
    const hint = f.sent[i].item_list[0].text_item.text
    assert.equal(turns[i].error, hint)
    assert.match(hint, i < 3 ? /图片/ : /8 MB/)
    assert.doesNotMatch(hint, /private|127\.0\.0\.1/)
  }
})

test('Disconnect cancels in-flight Weixin image downloads without calling the model or replying', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  let pending: AbortSignal | undefined
  f.downloads.push(signal => new Promise((_resolve, reject) => {
    pending = signal
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  f.polls[0].answer({ msgs: [photo('1', [{ media: { encrypt_query_param: 'download' } }])] })
  await until(() => !!pending)
  assert.ok((await f.host.url('/api/apps/weixin/disconnect', post)).ok)
  assert.equal(pending?.aborted, true)
  await until(async () => (await history(f.host, chat)).turns[0].status === 'interrupted')
  assert.equal(f.prompts.length, 0)
  assert.equal(f.sent.length, 0)
})

test('Weixin QR binds a selected project, checks PIN and origins, and isolates a persistent two-way Agent chat', async t => {
  const f = await fixture(t)
  const h = f.host
  assert.equal((await h.url('/api/apps/weixin/scan', { method: 'POST', body: {} })).status, 403)
  assert.equal((await f.scan({ project: 'missing' })).status, 400)
  const cwd = makeTempDir()
  const { id: project } = await (await h.url('/api/agent/projects', { ...agent, body: { cwd } })).json()
  const response = await f.scan({ project })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const { ticket, image } = await response.json()
  assert.match(image, /^data:image\/gif;base64,/)
  assert.equal(f.requests[0].url.search, '?bot_type=3')
  assert.deepEqual(f.requests[0].body, { local_token_list: [] })
  assert.equal(f.requests[0].headers.get('authorization'), null)
  f.statuses.push({ status: 'scaned_but_redirect', redirect_host: 'regional.weixin.qq.com' },
    { status: 'confirmed_but_need_verifycode' }, f.confirmed)
  assert.deepEqual(await (await f.scan({ ticket })).json(), { status: 1 })
  assert.deepEqual(await (await f.scan({ ticket })).json(), { status: 3 })
  assert.equal((await f.scan({ ticket, pin: 'bad' })).status, 400)
  assert.deepEqual(await (await f.scan({ ticket, pin: '0123' })).json(), { status: 2 })
  assert.equal(f.requests[3].url.hostname, 'regional.weixin.qq.com')
  assert.equal(f.requests[3].url.searchParams.get('verify_code'), '0123')
  assert.equal((await f.scan({ ticket })).status, 409)
  await until(() => f.polls.length === 1)
  const updates = f.requests.find(r => r.url.pathname.endsWith('/getupdates'))!
  assert.equal(updates.headers.get('authorization'), 'Bearer private-token')
  assert.equal(updates.body.base_info.bot_agent, 'Flowx/0.1.0')
  const app = await f.meta()
  assert.equal(app.status, 'connected')
  assert.equal(app.view, 'weixin')
  const { chat } = app.agentChat
  assert.equal(app.agentChat.project, project)
  const [entry] = await f.chats()
  assert.equal(entry.id, chat)
  assert.equal(entry.connected, true)
  assert.equal(entry.title, '微信 · OpenClaw')
  assert.equal(entry.mode, 'read-only')
  assert.match(entry.sendBlocked, /先在微信里给 ClawBot/)
  const input = { chat, project, provider: 'codex', text: 'local' }
  const turn = (body: object) => h.url('/api/agent/turns', { ...agent, body })
  const firstSend = await turn({ ...input, direct: true })
  assert.equal(firstSend.status, 409)
  assert.equal((await firstSend.json()).error.code, 'CHANNEL_NOT_READY')
  assert.equal(f.sent.length, 0)
  assert.equal(f.prompts.length, 0)
  assert.deepEqual((await history(h, chat)).turns, [])
  const first = message('9007199254740992', '你好')
  const next = message('9007199254740993', '继续')
  f.polls[0].answer({ ret: 0, get_updates_buf: 'private-cursor', msgs: [
    { ...first, from_user_id: 'mallory' }, { ...first, group_id: 'group' }, { ...first, to_user_id: 'other-bot' },
    { ...first, message_type: 2 }, first, first, next,
  ] })
  await until(() => f.polls.length === 2)
  assert.deepEqual(f.prompts.map(p => [p.cwd, p.mode, p.text]), [[cwd, 'read-only', '你好'], [cwd, 'read-only', '继续']])
  assert.equal(f.prompts[1].history?.[0].text, '你好')
  assert.deepEqual(f.sent.map(m => [m.to_user_id, m.context_token, m.item_list[0].text_item.text]), [
    ['private-user', first.context_token, '答复 你好'], ['private-user', next.context_token, '答复 继续'],
  ])
  assert.equal(f.polls[1].cursor, 'private-cursor')
  const turns = (await history(h, chat)).turns
  assert.equal(turns[0].input.source, '微信')
  assert.doesNotMatch(JSON.stringify([app, turns.map((v: any) => v.input), entry]), /private-|hidden-qr/)
  const db = openFlowxDatabase(h.dataDir)
  const payload = db.prepare('SELECT payload FROM app_connections').get()!.payload as Uint8Array
  assert.equal(Buffer.from(payload).includes('private-'), false)
  assert.equal((await f.chats())[0].resumable, false)
  assert.equal((await f.chats())[0].sendBlocked, undefined)
  await assert.rejects(h.host.ctx.agents.call({ ...input, strategy: 'resume' }, { runId: 'r', callIndex: 0 },
    new AbortController().signal), /不可|没有可复用/)
  assert.equal((await h.url('/api/agent/projects/' + project + '/hide', { ...agent, body: {} })).status, 400)
  assert.equal((await h.url('/api/agent/chats/' + chat + '/edit', { ...agent, body: { archive: true } })).status, 400)
  assert.equal((await turn({ ...input, mode: 'ask' })).status, 400)
  assert.ok((await turn({ ...input, chat: undefined, text: 'ordinary' })).ok)
  assert.ok((await turn(input)).ok)
  await until(() => f.sent.length === 3)
  assert.equal(f.sent[2].item_list[0].text_item.text, '答复 local')
  assert.equal(f.sent[2].context_token, next.context_token)
  assert.equal((await turn({ ...input, chat: undefined, direct: true })).status, 400)
  assert.ok((await turn({ ...input, direct: true, text: '只发到手机' })).ok)
  await until(() => f.sent.length === 4)
  assert.equal(f.sent[3].item_list[0].text_item.text, '只发到手机')
  assert.equal(f.sent[3].context_token, next.context_token)
  assert.equal(f.prompts.length, 4)
  await f.restart()
  assert.ok(f.polls[1].signal.aborted)
  await until(() => f.polls.length === 3)
  assert.equal(f.polls[2].cursor, 'private-cursor')
  assert.equal((await f.meta()).agentChat.chat, chat)
  assert.equal((await f.chats()).find((c: any) => c.id === chat).sendBlocked, undefined)
  f.polls[2].answer({ msgs: [next, message('3', '重启后')] })
  await until(() => f.polls.length === 4)
  assert.equal(f.sent.length, 5)
  assert.equal(f.sent[4].item_list[0].text_item.text, '答复 重启后')
  assert.doesNotMatch(JSON.stringify(f.prompts.at(-1)?.history), /只发到手机|ordinary/)
  assert.equal((await history(f.host, chat)).turns.length, 5)
})

test('Weixin rejects untrusted QR destinations and cancels old approvals on replacement or disconnect', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  for (const status of [{ status: 'scaned_but_redirect', redirect_host: '127.0.0.1' },
    { ...f.confirmed, baseurl: 'https://ilinkai.weixin.qq.com.invalid' }]) {
    const { ticket } = await (await f.scan({})).json()
    f.statuses.push(status)
    assert.equal((await f.scan({ ticket })).status, 502)
    assert.equal((await f.meta()).agentChat.chat, chat)
  }
  assert.equal((await f.chats()).length, 1)
  f.polls[0].answer({ msgs: [message('1', 'approve'), message('2', 'must not run')] })
  await until(() => f.sent.length === 1)
  assert.match(f.sent[0].item_list[0].text_item.text, /确认/)
  assert.doesNotMatch(JSON.stringify(f.sent), /private-tool/)
  assert.equal((await history(f.host, chat)).requests[0].sessionHint, undefined)
  const second = await f.bind()
  assert.notEqual(second.chat, chat)
  await until(() => f.polls.length === 2)
  assert.ok(f.polls[0].signal.aborted)
  assert.equal((await history(f.host, chat)).turns[0].status, 'interrupted')
  assert.equal(f.sent.length, 1)
  assert.equal(f.prompts.length, 1)
  assert.match((await f.chats()).find((c: any) => c.id === second.chat).sendBlocked, /ClawBot/)
  f.failSend('network')
  f.polls[1].answer({ msgs: [message('1', '新会话')] })
  await until(() => f.polls.length === 3)
  assert.equal(f.prompts[1].history?.length, 0)
  const result = await history(f.host, second.chat)
  assert.equal(result.turns[0].status, 'completed')
  assert.match(result.turns[0].error, /无法确认/)
  assert.doesNotMatch(JSON.stringify(result), /private-network-error/)
  assert.ok((await f.host.url('/api/apps/weixin/probe', post)).ok)
  assert.ok((await f.host.url('/api/apps/weixin/disconnect', post)).ok)
  assert.equal((await f.meta()).status, 'disconnected')
  assert.ok(f.polls[2].signal.aborted)
  assert.equal(await f.host.host.ctx.apps.connection('weixin'), undefined)
  assert.equal((await f.chats()).filter((c: any) => c.connected).length, 0)
  assert.equal((await f.host.url('/api/agent/turns', { ...agent, body: { ...second, provider: 'codex', text: 'stale' } })).status, 400)
})

test('Apps QR dialog accepts the phone PIN and opens the pinned Agent chat with direct text delivery', async t => {
  const f = await fixture(t)
  const { window } = new JSDOM('<div id="flowx-root"></div>', { url: f.host.base })
  const { document, Node } = window
  Object.assign(globalThis, { window, document, Node })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new window.Event('close')) },
  })
  const fetchFromHost = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) =>
    fetchFromHost(url.startsWith('/') ? f.host.base + url : url, init))
  const plugins = ['flowx-agent', 'flowx-apps', 'flowx-app-weixin', 'ui-shell'].map(name => ({
    name, url: pathToFileURL('plugins/' + name + '/client.js').href,
  }))
  const kernel = await boot({ plugins })
  t.after(async () => {
    for (const { context } of [...kernel.plugins.values()].reverse()) context.dispose()
    await sleep(20)
    window.close()
    for (const key of ['window', 'document', 'Node']) Reflect.deleteProperty(globalThis, key)
  })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  find('[data-nav="apps"]').click()
  await until(() => !!find('[aria-label="＋ 连接 微信"]'))
  assert.equal(find('.fx-apps-account'), null)
  f.statuses.push({ status: 'need_verifycode' }, f.confirmed)
  find('[aria-label="＋ 连接 微信"]').click()
  await until(() => !!find('dialog img[src]'))
  assert.ok(find('dialog select[aria-label="Agent 项目"]'))
  assert.doesNotMatch(find('dialog').textContent, /开发环境/)
  await until(() => !!find('dialog input[type="password"]:not([hidden])'))
  const pin = find('dialog input[type="password"]') as HTMLInputElement
  pin.value = '1234'
  find('dialog button[type="submit"]').click()
  await until(() => !!find('.fx-apps-state.connected'))
  assert.ok([...document.querySelectorAll('.fx-apps-row button')].some(el => el.textContent === '打开会话'))
  const account = find('[data-filter="category:即时通讯"] + .fx-apps-account')
  const app = await f.meta()
  assert.equal(account.textContent, '微信 - ' + app.label)
  account.click()
  assert.equal(find('.fx-weixin h1').textContent, '微信 · OpenClaw')
  assert.ok(find('.fx-weixin').textContent.includes(app.projects[0].cwd))
  assert.doesNotMatch(find('.fx-weixin').textContent, /private-|hidden-qr/)
  find('.fx-weixin .fx-btn-primary').click()
  await until(() => !!find('.ag-channel'))
  assert.equal(find('.fx-weixin'), null)
  assert.match(find('.ag-head').textContent, /微信 · OpenClaw/)
  assert.equal(document.querySelectorAll('.ag-side [aria-label="微信 · OpenClaw"]').length, 1)
  assert.match(find('.ag-bottom').textContent, /只读/)
  const input = find('.ag-compose textarea') as HTMLTextAreaElement
  function type(value: string) {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  type('来自工作台')
  await until(() => input.value === '来自工作台')
  assert.match(find('.ag-channel').textContent, /先在微信里给 ClawBot/)
  assert.ok(find('[aria-label="直发微信"]:disabled'))
  f.downloads.push(() => new Response(png))
  f.polls[0].answer({ msgs: [photo('1', [{ media: { encrypt_query_param: 'preview' } }], '成都天气')], get_updates_buf: 'after-weather' })
  await until(() => !!find('[aria-label="直发微信"]:enabled'))
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].item_list[0].text_item.text, '答复 成都天气')
  await until(() => !!find('.ag-user img'))
  assert.equal(find('.ag-user img').getAttribute('src'), imageUrl)
  assert.equal(input.value, '来自工作台')
  f.failSend(-2)
  find('[aria-label="直发微信"]').click()
  await until(() => !!find('[aria-label="填回输入框"]:enabled'))
  assert.equal(f.sent[1].item_list[0].text_item.text, '来自工作台')
  assert.equal(f.sent[1].context_token, f.sent[0].context_token)
  assert.match(find('article .ag-error').textContent, /错误码 -2/)
  assert.doesNotMatch(find('article .ag-error').textContent, /private-error/)
  const restore = find('[aria-label="填回输入框"]') as HTMLButtonElement
  const list = find('.ag-messages')
  Object.defineProperties(list, { scrollHeight: { value: 1500 }, clientHeight: { value: 500 } })
  list.scrollTop = 800
  list.dispatchEvent(new window.Event('scroll'))
  await until(() => !!find('.ag-latest'))
  type('新草稿')
  await until(() => restore.disabled)
  assert.equal(find('[aria-label="填回输入框"]'), restore)
  restore.click()
  assert.equal(input.value, '新草稿')
  type('')
  await until(() => !restore.disabled)
  assert.equal(list.scrollTop, 800)
  restore.click()
  await until(() => input.value === '来自工作台')
  assert.equal(f.sent.length, 2)
  assert.equal(f.prompts.length, 1)
})

test('Weixin waits for local approval, keeps the latest context and recovers a paused monitor on probe', async t => {
  const f = await fixture(t)
  const { chat, project } = await f.bind()
  await until(() => f.polls.length === 1)
  const url = '/api/agent/chats/' + chat
  const local = (text: string) => f.host.url('/api/agent/turns', {
    ...agent, body: { chat, project, provider: 'codex', text },
  })
  assert.ok((await local('approve')).ok)
  await until(async () => (await history(f.host, chat)).requests.length === 1)
  const pending = (await history(f.host, chat)).requests[0]
  const first = message('10', '允许')
  const second = message('11', '最新')
  f.polls[0].answer({ msgs: [first, second, first], get_updates_buf: 'after-approval' })
  assert.equal((await local('busy')).status, 409)
  assert.equal(f.prompts.length, 1)
  assert.equal((await f.host.url(url + '/reply', { ...agent, body: {
    request: pending.id, accept: true, scope: 'session',
  } })).status, 400)
  assert.ok((await f.host.url(url + '/reply', { ...agent, body: { request: pending.id, accept: false } })).ok)
  await until(() => f.polls.length === 2)
  assert.deepEqual(f.prompts.map(p => p.text), ['approve', '允许', '最新'])
  assert.equal(f.sent.length, 2)
  assert.equal((await history(f.host, chat)).turns[0].input.localOnly, true)
  assert.equal(f.sent[0].context_token, first.context_token)
  assert.ok((await local('finish')).ok)
  await until(() => f.sent.length === 3)
  assert.equal(f.sent[2].context_token, second.context_token)
  f.polls[1].answer({ errcode: -14 })
  await until(async () => (await f.meta()).status === 'unverified')
  assert.match((await f.meta()).label, /失效/)
  assert.ok((await f.host.url('/api/apps/weixin/probe', post)).ok)
  await until(() => f.polls.length === 3)
  assert.equal(f.polls[2].cursor, 'after-approval')
  assert.equal((await f.meta()).status, 'connected')
  assert.equal((await f.meta()).agentChat.chat, chat)
})
