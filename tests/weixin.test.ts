/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { boot } from './dom.ts'
import type { Answer, Prompt } from '../packages/agent/src/provider.ts'
import type { CloudflareTunnel } from '../packages/cloudflare-tunnel/src/index.ts'
import { apply as linkDevices } from '../packages/device-link/src/index.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'
import { BASE_ENABLED, openSse, startExampleHost, type TestHost } from './host-helpers.ts'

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

async function fixture(t: TestContext, workflowDir?: string, extraPlugins: string[] = [], run?: (input: Prompt) => Promise<void>) {
  const original = globalThis.fetch
  const statuses: object[] = []
  const polls: { cursor: string; signal: AbortSignal; answer(data: object): void }[] = []
  const sent: any[] = []
  const prompts: Prompt[] = []
  const answers: Answer[] = []
  const requests: { url: URL; headers: Headers; body: any }[] = []
  const downloads: ((signal: AbortSignal) => Response | Promise<Response>)[] = []
  const upload: { upload_param: string; upload_full_url?: string } = { upload_param: 'private-upload+/=' }
  let sendFailure: number | 'network' | undefined
  let failAfter = 0
  let probeFailure: boolean | 'network' = false
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    if (input.startsWith('http://127.0.0.1:')) return original(input, init)
    const url = new URL(input)
    const headers = new Headers(init.headers)
    const body = Buffer.isBuffer(init.body) ? init.body : init.body && JSON.parse(String(init.body))
    requests.push({ url, headers, body })
    assert.ok(url.hostname.endsWith('.weixin.qq.com'))
    assert.equal(init.redirect, 'error')
    if (url.hostname.endsWith('.cdn.weixin.qq.com')) {
      assert.equal(headers.get('authorization'), null)
      assert.equal(init.credentials, 'omit')
      if (init.method === 'POST') return new Response(null, { headers: { 'x-encrypted-param': 'private-download' } })
      return downloads.shift()!(init.signal!)
    }
    if (url.pathname.endsWith('/getuploadurl')) return Response.json(upload)
    if (url.pathname.endsWith('/getconfig') && probeFailure) {
      if (probeFailure === 'network') throw new TypeError('private-url', { cause: { code: 'ECONNRESET' } })
      return Response.json({ ret: -14 })
    }
    if (url.pathname.endsWith('/get_bot_qrcode')) return Response.json({ qrcode: 'hidden-qr', qrcode_img_content: 'weixin://scan' })
    if (url.pathname.endsWith('/get_qrcode_status')) return Response.json(statuses.shift())
    if (url.pathname.endsWith('/getupdates')) {
      const signal = init.signal!
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        polls.push({ cursor: body.get_updates_buf, signal, answer: data => {
          if (data instanceof Error) return reject(data)
          if (data instanceof Response) return resolve(data)
          // The two adjacent uint64 message IDs cannot be distinguished as JS numbers.
          resolve(new Response(JSON.stringify(data).replace(/"message_id":"(\d+)"/g, '"message_id":$1')))
        } })
      })
    }
    if (url.pathname.endsWith('/sendmessage')) {
      sent.push(body.msg)
      if (sendFailure && sent.length > failAfter) {
        if (sendFailure === 'network') throw new Error('private-network-error')
        return Response.json({ errcode: sendFailure, errmsg: 'private-error' })
      }
    }
    return Response.json({ ret: 0 })
  })
  async function start(dataDir?: string) {
    const plugins = workflowDir ? [...BASE_ENABLED, ...enabledPlugins.slice(1), ...extraPlugins] : enabledPlugins
    const h = await startExampleHost({ enabledPlugins: plugins, dataDir, workflowDir })
    h.host.ctx.plugin({ name: 'test-channel-agent', inject: ['agents'], apply(ctx) {
      ctx.agents.register({ id: 'codex', name: 'Test', history: 'messages', supportsTools: !!run,
        defaultChatMode: 'auto',
        modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }, { id: 'auto', policy: 'auto', name: '帮我批准' }],
        models: async channel => [{ id: 'test', name: channel?.space ? 'Claw model' : 'Test',
          default: true, defaultEffort: 'medium', efforts: ['low', 'medium'], images: true }],
        async run(input, sink) {
          prompts.push(input)
          await run?.(input)
          if (input.text === 'approve') answers.push(await sink.ask({ title: 'approve?', detail: 'private-tool',
            session: { key: 'command', hint: 'all' } }, sink.signal))
          if (input.text === 'ask') answers.push(await sink.ask({ title: '选择', detail: '', questions: [
            { id: 'where', text: '选择渠道', options: ['微信', '邮件'], descriptions: ['本人私聊', '收件箱'] },
            { id: 'city', text: '填写城市' },
          ] }, sink.signal))
          if (input.text === 'private') answers.push(await sink.ask({ title: '私密', detail: '', questions: [
            { id: 'pin', text: 'private question', secret: true },
          ] }, sink.signal))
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
  const channels = async () => (await (await host.url('/api/agent')).json()).channels
  const confirmed = { status: 'confirmed', bot_token: 'private-token', ilink_user_id: 'private-user',
    ilink_bot_id: 'private-bot', baseurl: 'https://regional.weixin.qq.com' }
  async function bind(workflowsToEnable?: { id: string; title: string }[]) {
    const { ticket } = await (await scan({})).json()
    statuses.push(confirmed)
    assert.deepEqual(await (await scan({ ticket })).json(), { status: 2, ...workflowsToEnable && { workflowsToEnable } })
    return (await meta()).agentChat
  }
  return { get host() { return host }, scan, meta, channels, statuses, confirmed, bind, polls, prompts, answers, sent, requests, downloads, upload,
    failSend(error: number | 'network' | undefined, after = 0) { sendFailure = error; failAfter = after },
    failProbe(failed: boolean | 'network') { probeFailure = failed },
    async restart() {
      await host.host.stop()
      host = await start(host.dataDir)
    },
  }
}

async function history(h: TestHost, id: string) {
  return (await h.url('/api/agent/chats/' + id)).json()
}

test('a Weixin request can approve remote pairing and send to the bound Telegram chat without leaking the URL to the model', async t => {
  const results: { success: boolean; text: string }[] = []
  const f = await fixture(t, makeTempDir(), [], async ({ tools, text }) => {
    const [search, read, call] = tools!.tools
    results.push(await search.execute({ kind: 'capability', query: text }))
    results.push(await read.execute({ id: 'capability:channel.send' }))
    results.push(await call.execute(text === '开启远端访问'
      ? { id: 'action:deviceLink.set', args: { mode: 'remote', enabled: true } }
      : { id: 'action:channel.send', args: { channel: 'tg', text: '跨渠道通知' } }))
  })
  const ctx = f.host.host.ctx
  ctx.plugin({ name: 'flowx-device-link', inject: ['server'], apply: linkDevices }, { key: 'private-desktop' })
  const directory = ctx.discovery!.session({ scope: 'read', signal: new AbortController().signal, approve: async () => false })
  const app = async () => JSON.parse((await directory.tools[1].execute({ id: 'app:weixin' })).text)
  assert.equal((await app()).bound, false)
  let open: ((origin: string) => void) | undefined
  ctx.provide<CloudflareTunnel>('cloudflareTunnel', {
    installed: () => true,
    start(_port, ready) { open = ready; return () => {} },
  })
  const { chat, project } = await f.bind()
  assert.equal((await app()).bound, true)
  const plugin = await directory.tools[1].execute({ id: 'plugin:flowx-app-weixin' })
  assert.match(plugin.text, /app:weixin/)
  assert.match(plugin.text, /node:weixin.send/)
  assert.doesNotMatch(plugin.text, /private-|iLinkUser|sessionId|context_token/)
  const telegram = ctx.agents.prepareChannel({ name: 'Telegram', title: 'private-title', project, provider: 'codex' })()
  const delivered: string[] = []
  ctx.agents.attachChannel(telegram, new AbortController().signal, {
    space: 'telegram', spaceOwner: 'private-account', async send(text) { delivered.push(text) },
  })
  const sent = (n: number) => f.sent[n].item_list[0].text_item.text as string
  async function receive(n: number, text: string) {
    await until(() => !!f.polls[n])
    f.polls[n].answer({ msgs: [message(String(n + 1), text)], get_updates_buf: String(n + 1) })
    await until(() => !!f.polls[n + 1])
  }
  await receive(0, '开启远端访问')
  await until(() => f.sent.length === 1)
  assert.match(sent(0), /开启远程访问.*Cloudflare.*微信.*执行命令.*允许此次/s)
  assert.equal(open, undefined)
  await receive(1, '允许此次')
  await until(() => !!open)
  assert.equal(f.sent.length, 1)
  open!('https://fixture.trycloudflare.com')
  await until(() => f.sent.length === 3)
  assert.match(sent(1), /https:\/\/fixture\.trycloudflare\.com\/pair#[\w-]{32}$/)
  assert.equal(f.sent[1].to_user_id, 'private-user')
  assert.deepEqual(delivered, [])
  assert.match(results[0].text, /capability:deviceLink/)
  assert.deepEqual(JSON.parse(results[1].text).channels, [{ name: '微信', current: true }, { name: 'Telegram', current: false }])
  assert.deepEqual(JSON.parse(results[2].text), { mode: 'remote', enabled: true, sent: true, channel: '微信' })
  await receive(2, '发 TG')
  await until(() => f.sent.length === 4)
  assert.match(results[3].text, /capability:channel.send/)
  assert.match(sent(3), /发送私聊消息.*Telegram/s)
  assert.doesNotMatch(sent(3), /跨渠道通知/)
  await receive(3, '允许此次')
  await until(() => f.sent.length === 5)
  assert.deepEqual(delivered, ['跨渠道通知'])
  assert.equal(f.prompts.length, 2)
  assert.ok(results.every(result => result.success), JSON.stringify(results))
  assert.doesNotMatch(JSON.stringify([results, f.prompts[1].history, await history(f.host, chat)]), /trycloudflare|pair#|private-account|private-desktop|private-title/)
})

test('Weixin exposes only send and receive while bound and never sends without a current context', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'send', ['weixin.send', { text: '{{input.text}}' }])
  writeSteps(dir, 'ask', ['weixin.receive', { filter: '签到' }], ['weixin.send', { text: '收到 {{step1.text}}' }])
  const f = await fixture(t, dir)
  const ctx = f.host.host.ctx
  const { workflows } = ctx
  const catalog = async () => (await (await f.host.url('/api/nodes')).json()).nodes.filter((n: any) => n.name.startsWith('weixin.'))
  const changes: number[] = []
  ctx.on('flowx/nodes-changed', () => changes.push(ctx.nodes.list().filter(n => n.name.startsWith('weixin.')).length))
  assert.deepEqual(await catalog(), [])
  assert.equal(ctx.nodes.get('weixin.send'), undefined)
  const check = async () => (await (await f.host.url('/api/workflows/ask')).json()).workflow.check.issues
  const unavailable = await check()
  assert.deepEqual(unavailable.map((i: any) => i.nodeId), ['step1', 'step2'])
  for (const issue of unavailable) assert.match(issue.message, /微信未绑定/)
  const { chat } = await f.bind()
  assert.deepEqual(await check(), [])
  const nodes = await catalog()
  assert.deepEqual(nodes.map((n: any) => n.name), ['weixin.send', 'weixin.receive'])
  assert.ok(nodes.every((n: any) => n.builtin && n.plugin === 'flowx-app-weixin' && n.help))
  assert.deepEqual(nodes[0].inputSchema.properties.messageType.enum, ['text', 'image'])
  assert.equal(nodes[0].effect, 'external')
  assert.equal(nodes[1].effect, 'idempotent')
  assert.deepEqual(changes, [2])
  async function send(text: string) {
    const { runId } = await workflows.start('send', { text })
    await workflows.waitForIdle()
    return (await workflows.get(runId))!
  }
  assert.match((await send('未就绪')).error!.message, /ClawBot/)
  assert.equal(f.sent.length, 0)
  const { runId } = await workflows.start('ask')
  await workflows.waitForIdle()
  const wait = (await workflows.get(runId))!.wait!
  assert.ok(wait.managed)
  await assert.rejects(workflows.resume(wait.waitId, {}), /节点插件/)
  const msg = message('9007199254740993', '签到成功')
  f.polls[0].answer({ msgs: [{ ...msg, group_id: 'other' }, { ...msg, from_user_id: 'other' }, msg, msg], get_updates_buf: 'ack' })
  await until(() => f.polls.length === 2)
  await workflows.waitForIdle()
  const result = (await workflows.get(runId))!
  assert.equal(result.status, 'completed', JSON.stringify(result.error))
  assert.equal((result.output as any).chatId, chat)
  assert.equal((result.output as any).messageId, f.sent[0].client_id)
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].item_list[0].text_item.text, '收到 签到成功')
  assert.equal(f.sent[0].context_token, msg.context_token)
  assert.equal(f.prompts.length, 0)
  const transcript = await history(f.host, chat)
  assert.deepEqual(transcript.turns, [])
  assert.deepEqual(transcript.workflowMessages.map((m: any) => [m.direction, m.text, m.afterTurn, m.runs]), [
    ['received', '签到成功', null, [{ runId, definitionId: 'ask', workflowTitle: 'ask' }]],
    ['sent', '收到 签到成功', null, [{ runId, definitionId: 'ask', workflowTitle: 'ask' }]],
  ])
  assert.doesNotMatch(JSON.stringify(transcript), /private-/)
  assert.equal((await f.channels())[0].sendBlocked, undefined)
  assert.doesNotMatch(JSON.stringify(await workflows.getEvents(runId)), /private-/)
  f.failSend('network')
  const failed = await send('通知')
  assert.match(failed.error!.message, /无法确认/)
  assert.doesNotMatch(JSON.stringify(failed), /private-/)
  assert.equal(f.sent.length, 2)
  assert.deepEqual((await history(f.host, chat)).workflowMessages, transcript.workflowMessages)
  assert.ok((await f.host.url('/api/apps/weixin/disconnect', post)).ok)
  assert.deepEqual(await catalog(), [])
  assert.deepEqual(changes, [2, 0])
  assert.deepEqual(await check(), unavailable)
  const unbound = await send('断开后')
  assert.equal(unbound.status, 'failed')
  assert.match(unbound.error!.message, /微信未绑定/)
  assert.equal(f.sent.length, 2)
})

test('unbinding Weixin persists schedule shutdown across rebind and restart, unlike a failed probe', async t => {
  const dir = makeTempDir('weixin-schedule-')
  const timer: [string, Record<string, string>] = ['trigger.schedule', { cron: '0 9 29 2 *' }]
  writeSteps(dir, 'send', timer, ['weixin.send', { text: '早安' }])
  writeSteps(dir, 'receive', timer, ['weixin.receive'])
  writeSteps(dir, 'manual', ['weixin.send', { text: '手动' }])
  writeSteps(dir, 'other', timer, ['delay', { durationMs: 1 }])
  const f = await fixture(t, dir, ['flowx-schedule'])
  const enabled = (id: string) => f.host.host.ctx.definitions.triggersEnabled(id)
  const enable = (id: string) => f.host.url('/api/workflows/' + id + '/triggers', { method: 'PUT', body: { enabled: true } })
  const scheduled = ['send', 'receive']
  const paused = [{ id: 'receive', title: 'receive' }, { id: 'send', title: 'send' }]
  const assertOff = () => {
    for (const id of scheduled) assert.equal(enabled(id), false, id)
    for (const id of ['manual', 'other']) assert.equal(enabled(id), true, id)
  }
  assertOff()
  await f.bind(paused)
  assertOff()
  for (const id of scheduled) assert.equal((await enable(id)).status, 200)
  await f.restart()
  for (const id of scheduled) assert.equal(enabled(id), true, 'normal shutdown preserves the switch')
  f.failProbe(true)
  assert.equal((await f.host.url('/api/apps/weixin/probe', post)).status, 502)
  for (const id of scheduled) assert.equal(enabled(id), true, 'a transient failure only pauses scheduling')
  const disconnect = () => f.host.url('/api/apps/weixin/disconnect', post)
  assert.ok((await disconnect()).ok, 'disconnect even when the live session is already gone')
  assertOff()
  assert.equal((await enable('send')).status, 400)
  f.failProbe(false)
  await f.restart()
  await f.bind(paused)
  assertOff()
  await f.restart()
  assertOff()
  const { workflows } = await (await f.host.url('/api/workflows?checks=1')).json()
  for (const id of scheduled) {
    const item = workflows.find((w: { id: string }) => w.id === id)
    assert.deepEqual(item.check.issues, [])
    assert.equal(item.triggersEnabled, false)
    assert.equal(item.graph, undefined)
    assert.ok((await enable(id)).ok)
    assert.equal(enabled(id), true)
  }
  assert.ok((await disconnect()).ok)
  assertOff()
  assert.deepEqual(await f.host.host.ctx.workflows.list(), [])
})

test('Weixin retries a long outage on the same cursor without losing a running approval, queue or workflow', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'wait', ['weixin.receive', { filter: '签到' }])
  const f = await fixture(t, dir)
  const { chat } = await f.bind()
  const { workflows, apps, nodes } = f.host.host.ctx
  const { runId } = await workflows.start('wait')
  await workflows.waitForIdle()
  const epoch = apps.bindingEpoch('weixin')
  const diagnostics = async () => (await f.host.url('/api/apps/weixin/diagnostics')).json()
  await until(() => f.polls.length === 1)
  const original = message('1', 'approve')
  f.polls[0].answer({ msgs: [original, message('2', '排队')], get_updates_buf: 'private-cursor' })
  await until(() => f.polls.length === 2 && f.sent.length === 1)
  const before = await history(f.host, chat)
  const delays: number[] = []
  const wait = timers.setTimeout
  const clock = t.mock.method(timers, 'setTimeout', (ms: number, value: undefined, options: object) => {
    delays.push(ms)
    return wait(1, value, options)
  })
  const errors = [Object.assign(new Error('private-details'), { name: 'TimeoutError' }),
    new Response('private-error', { status: 503 }), { errcode: -2, errmsg: 'private-error' },
    new Response('private-response'), new TypeError('private-path', { cause: { code: 'ENOTFOUND' } }),
    { ret: 'private-token' }, { ret: -8 }]
  for (const [i, error] of errors.entries()) {
    f.polls[i + 1].answer(error)
    await until(() => f.polls.length === i + 3)
    assert.equal(f.polls.at(-1)!.cursor, 'private-cursor')
  }
  clock.mock.restore()
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000])
  const offline = await diagnostics()
  assert.ok(offline.retrying)
  assert.deepEqual(offline.failures.map((item: any) => item.reason), [
    'iLink -8', 'iLink 响应格式异常', 'ENOTFOUND', 'iLink 响应不是有效 JSON', 'iLink -2', 'HTTP 503', '请求超时'])
  assert.doesNotMatch(JSON.stringify(offline), /private-|hidden-qr/)
  assert.equal((await f.meta()).status, 'connected')
  assert.equal((await f.meta()).agentChat.chat, chat)
  assert.match((await f.meta()).label, /重连/)
  assert.equal(apps.bindingEpoch('weixin'), epoch)
  assert.ok(nodes.get('weixin.receive'))
  const current = await history(f.host, chat)
  assert.equal(current.turns[0].status, 'running')
  assert.equal(current.requests[0].id, before.requests[0].id)
  assert.equal(f.sent.length, 2, 'one alert for the entire outage')
  assert.match(f.sent[1].item_list[0].text_item.text, /请求超时.*自动重连/)
  assert.equal(f.sent[1].context_token, original.context_token)
  assert.equal(f.sent[1].to_user_id, original.from_user_id)
  f.polls.at(-1)!.answer({ msgs: [original, message('3', '签到'), message('4', '允许此次')], get_updates_buf: 'next' })
  await until(() => f.polls.at(-1)?.cursor === 'next' && f.sent.length === 4)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))!.status, 'completed')
  assert.equal(f.answers[0].scope, 'once')
  assert.deepEqual(f.prompts.map(p => p.text), ['approve', '排队'])
  assert.deepEqual((await history(f.host, chat)).turns.map((t: any) => t.status), ['completed', 'completed'])
  assert.equal((await diagnostics()).retrying, false)
  assert.doesNotMatch((await f.meta()).label, /重连/)
  f.polls.at(-1)!.answer({ ret: -3 })
  await until(async () => (await diagnostics()).retrying)
  assert.equal((await diagnostics()).failures[0].retryInMs, 1000)
  await f.restart()
  await until(() => f.polls.length === errors.length + 4)
  assert.equal(f.polls.at(-1)!.cursor, 'next')
  assert.equal((await f.meta()).agentChat.chat, chat)
  const saved = await diagnostics()
  assert.equal(saved.failures.length, 8)
  assert.doesNotMatch(JSON.stringify(saved), /private-/)
  assert.ok((await f.host.url('/api/apps/weixin/disconnect', post)).ok)
  assert.deepEqual((await diagnostics()).failures, [])
})

test('a transient manual Weixin check leaves the active turn and the only receiver online', async t => {
  const done = Promise.withResolvers<void>()
  const f = await fixture(t, makeTempDir(), [], () => done.promise)
  const { chat } = await f.bind()
  const { apps } = f.host.host.ctx
  const grant = (await apps.connection('weixin'))!
  const probe = () => f.host.url('/api/apps/weixin/probe', post)
  await until(() => f.polls.length === 1)
  f.polls[0].answer({ msgs: [message('11', '工作')], get_updates_buf: 'more' })
  await until(() => f.prompts.length === 1 && f.polls.length === 2)
  f.failProbe('network')
  const result = await probe()
  assert.equal(result.status, 502)
  assert.equal((await result.json()).error.code, 'VERIFY_RETRYING')
  assert.ok(apps.isCurrent('weixin', grant))
  assert.equal((await f.meta()).status, 'connected')
  assert.match((await f.meta()).label, /ECONNRESET/)
  assert.equal(f.polls[1].signal.aborted, false)
  f.polls[1].answer({ ret: -1 })
  await until(async () => (await f.meta()).label.includes('iLink -1'))
  f.failProbe(false)
  assert.ok((await probe()).ok)
  await until(() => f.polls.length === 3)
  assert.equal(f.polls[2].cursor, 'more')
  assert.equal((await history(f.host, chat)).turns[0].status, 'running')
  done.resolve()
  await until(() => f.sent.length === 2)
  assert.match(f.sent[0].item_list[0].text_item.text, /ECONNRESET.*自动重连/)
  assert.equal(f.sent[1].item_list[0].text_item.text, '答复 工作')
  assert.equal((await history(f.host, chat)).turns[0].status, 'completed')
  assert.equal(f.requests.filter(r => r.url.pathname.endsWith('/notifystart')).length, 1)
  assert.equal(f.requests.filter(r => r.url.pathname.endsWith('/notifystop')).length, 0)
  const diagnostics = await (await f.host.url('/api/apps/weixin/diagnostics')).json()
  assert.equal(diagnostics.failures[1].reason, 'ECONNRESET')
  assert.doesNotMatch(JSON.stringify(diagnostics), /private-/)
})

test('one Weixin expiry response cannot invalidate a working login or a pending approval', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  f.polls[0].answer({ msgs: [message('1', 'approve')], get_updates_buf: 'first' })
  await until(() => f.polls.length === 2 && f.sent.length === 1)
  f.polls[1].answer({ errcode: -14, errmsg: 'private-error' })
  await until(() => f.sent.length === 2)
  assert.match(f.sent[1].item_list[0].text_item.text, /登录验证正常/)
  assert.doesNotMatch(f.sent[1].item_list[0].text_item.text, /失效|private-/)
  assert.equal((await f.meta()).agentChat.chat, chat)
  assert.equal((await history(f.host, chat)).turns[0].status, 'running')
  await until(() => f.polls.length === 3)
  f.failProbe('network')
  f.polls[2].answer({ ret: -14 })
  await until(async () => (await f.meta()).label.includes('ECONNRESET'))
  assert.equal((await f.meta()).status, 'connected')
  f.failProbe(false)
  await until(() => f.polls.length === 4)
  f.polls[3].answer({ msgs: [message('2', '允许此次')], get_updates_buf: 'second' })
  await until(() => f.sent.length === 3)
  assert.equal(f.answers[0].scope, 'once')
  assert.equal((await history(f.host, chat)).turns[0].status, 'completed')
})

test('Weixin reports a missed error on recovery after restart, never replaying the answer or leaking it to a new binding', async t => {
  const f = await fixture(t)
  await f.bind()
  await until(() => f.polls.length === 1)
  f.polls[0].answer({ msgs: [message('1', '原始问题')], get_updates_buf: 'first' })
  await until(() => f.sent.length === 1 && f.polls.length === 2)
  f.failSend('network')
  f.polls[1].answer(new Response('private-error', { status: 503 }))
  const diagnostics = async () => (await f.host.url('/api/apps/weixin/diagnostics')).json()
  await until(async () => (await diagnostics()).failures.length === 2)
  assert.equal(f.sent.length, 2)
  assert.match(f.sent[1].item_list[0].text_item.text, /HTTP 503/)
  await f.restart()
  f.failSend(undefined)
  await until(() => f.polls.length === 3)
  f.polls[2].answer({ ret: 0 })
  await until(() => f.sent.length === 3)
  const note = f.sent[2].item_list[0].text_item.text
  assert.match(note, /恢复收信.*未确认送达/)
  assert.doesNotMatch(note, /原始问题|private-|答复/)
  await until(() => f.polls.length === 4)
  f.failSend('network')
  f.polls[3].answer({ ret: -1 })
  await until(async () => (await diagnostics()).failures.length === 4)
  await f.bind()
  f.failSend(undefined)
  await until(() => f.polls.length === 5)
  f.polls[4].answer({ msgs: [message('2', '新会话')], get_updates_buf: 'new' })
  await until(() => f.sent.length >= 5 && f.polls.length === 6)
  assert.deepEqual(f.sent.slice(4).map(m => m.item_list[0].text_item.text), ['答复 新会话'])
})

test('a provider failure reaches the originating Weixin peer immediately without exposing exception details', async t => {
  const f = await fixture(t, undefined, [], async () => { throw new Error('private-exception') })
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  const inbound = message('1', '处理任务')
  f.polls[0].answer({ msgs: [inbound], get_updates_buf: 'one' })
  await until(() => f.sent.length === 1)
  assert.equal(f.sent[0].to_user_id, inbound.from_user_id)
  assert.equal(f.sent[0].context_token, inbound.context_token)
  assert.match(f.sent[0].item_list[0].text_item.text, /未能完成回复/)
  assert.doesNotMatch(f.sent[0].item_list[0].text_item.text, /private-/)
  assert.equal((await history(f.host, chat)).turns[0].status, 'failed')
  assert.equal((await f.meta()).status, 'connected')
})

test('an expired Weixin probe stops polling before workflow messages can fall through to Agent', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'wait', ['weixin.receive', { filter: '确认' }])
  const f = await fixture(t, dir)
  const { chat } = await f.bind()
  const { workflows, nodes } = f.host.host.ctx
  const { runId } = await workflows.start('wait')
  await workflows.waitForIdle()
  await until(() => f.polls.length === 1)
  const probe = () => f.host.url('/api/apps/weixin/probe', post)
  f.failProbe(true)
  assert.equal((await probe()).status, 502)
  assert.ok(f.polls[0].signal.aborted)
  assert.equal(nodes.get('weixin.receive'), undefined)
  assert.equal((await f.channels())[0].connected, false)
  const batch = { msgs: [message('82', '确认')], get_updates_buf: 'consumed' }
  f.polls[0].answer(batch)
  f.failProbe(false)
  assert.ok((await probe()).ok)
  await until(() => f.polls.length === 2)
  assert.equal(f.polls[1].cursor, '')
  f.polls[1].answer(batch)
  await until(() => f.polls.length === 3)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))!.status, 'completed')
  assert.deepEqual((await history(f.host, chat)).turns, [])
})

test('Weixin removes nodes on expiry and cancels a download when the receiving run stops', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'wait', ['weixin.receive'])
  const f = await fixture(t, dir)
  await f.bind()
  const { nodes, workflows } = f.host.host.ctx
  const { runId } = await workflows.start('wait')
  await workflows.waitForIdle()
  f.failProbe(true)
  f.polls[0].answer({ errcode: -14 })
  await until(() => !nodes.get('weixin.receive'))
  assert.equal(nodes.get('weixin.send'), undefined)
  f.failProbe(false)
  assert.ok((await f.host.url('/api/apps/weixin/probe', post)).ok)
  assert.ok(nodes.get('weixin.receive'))
  await until(() => f.polls.length === 2)
  let download: AbortSignal | undefined
  f.downloads.push(signal => new Promise((_, reject) => {
    download = signal
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const msg = photo('1', [{ media: { encrypt_query_param: 'private' } }])
  f.polls[1].answer({ msgs: [msg, msg], get_updates_buf: 'stop' })
  await until(() => !!download)
  await workflows.cancel(runId)
  await until(() => f.polls.length === 3)
  assert.ok(download?.aborted)
  assert.equal((await workflows.get(runId))?.status, 'cancelled')
  assert.equal(f.prompts.length, 0)
  assert.equal(f.sent.length, 0)
})

test('Weixin waits persist, consume each message once and isolate Agent messages and replacement bindings', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'wait', ['weixin.receive', { messageType: 'text', filter: '同意' }])
  const f = await fixture(t, dir)
  const { chat } = await f.bind()
  async function start() {
    const { workflows } = f.host.host.ctx
    const { runId } = await workflows.start('wait')
    await workflows.waitForIdle()
    assert.equal((await workflows.get(runId))?.status, 'waiting')
    return runId
  }
  const first = await start()
  const second = await start()
  await f.restart()
  await until(() => f.polls.length === 2)
  const { workflows } = f.host.host.ctx
  const yes = message('4', '同意')
  const old = { ...message('1', '过去的同意'), create_time_ms: 1 }
  f.polls[1].answer({ msgs: [old, message('3', '天气'), yes, yes], get_updates_buf: 'batch' })
  await until(() => f.polls.length === 3)
  assert.deepEqual((await workflows.get(first))?.output, { messageId: '4', chatId: chat, text: '同意', messageType: 'text', images: [], imageError: '' })
  assert.equal((await workflows.get(second))?.status, 'waiting')
  assert.deepEqual(f.prompts.map(p => p.text), ['过去的同意', '天气'])
  await f.restart()
  await until(() => f.polls.length === 4)
  assert.equal(f.polls[3].cursor, 'batch')
  f.polls[3].answer({ msgs: [yes, message('3', '同意'), message('5', '同意 2')], get_updates_buf: 'next' })
  await until(() => f.polls.length === 5)
  const current = f.host.host.ctx.workflows
  assert.equal(((await current.get(second))!.output as any).messageId, '5')
  assert.equal(f.prompts.length, 2)
  const received = (await history(f.host, chat)).workflowMessages
  assert.deepEqual(received.map((m: any) => m.runs[0].runId), [first, second])
  const stale = await start()
  const replacement = await f.bind()
  assert.notEqual(replacement.chat, chat)
  const cancelled = await start()
  await current.cancel(cancelled)
  await until(() => f.polls.length === 6)
  f.polls[5].answer({ msgs: [yes], get_updates_buf: 'rebound' })
  await until(() => f.polls.length === 7)
  assert.equal((await current.get(cancelled))?.status, 'cancelled')
  assert.equal((await current.get(stale))?.status, 'waiting')
  assert.equal(f.prompts.length, 3)
  assert.deepEqual((await history(f.host, replacement.chat)).workflowMessages, [])
  assert.deepEqual((await history(f.host, chat)).workflowMessages, received)
  await current.cancel(stale)
})

test('Weixin workflow images round-trip as blobs and uploads never expose credentials', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'receive', ['weixin.receive', { messageType: 'image', filter: '收图' }])
  writeSteps(dir, 'image', ['weixin.send', { messageType: 'image', path: '{{input.path}}' }])
  const f = await fixture(t, dir)
  const { chat } = await f.bind()
  const { workflows, blobs } = f.host.host.ctx
  const { runId } = await workflows.start('receive')
  await workflows.waitForIdle()
  f.downloads.push(() => new Response(png))
  const msg = photo('8', [{ media: { encrypt_query_param: 'private-photo' } }], '收图')
  f.polls[0].answer({ msgs: [msg, msg], get_updates_buf: 'image' })
  await until(() => f.polls.length === 2)
  assert.equal(f.prompts.length, 0)
  const output = (await workflows.get(runId))!.output as any
  const [file] = output.images
  assert.equal(file.mime, 'image/png')
  assert.equal(file.size, png.length)
  assert.deepEqual(Buffer.from(blobs!.get(file.id)), png)
  assert.doesNotMatch(JSON.stringify(await workflows.getEvents(runId)), /private-|data:image/)
  async function send(path: string) {
    const { runId } = await workflows.start('image', { path })
    await workflows.waitForIdle()
    assert.doesNotMatch(JSON.stringify(await workflows.getEvents(runId)), /private-|data:image/)
    return (await workflows.get(runId))!.status
  }
  assert.equal(await send(file.id), 'completed')
  const params = f.requests.find(r => r.url.pathname.endsWith('/getuploadurl'))!.body
  const upload = f.requests.find(r => r.url.pathname.endsWith('/upload'))!
  assert.equal(upload.url.searchParams.get('encrypted_query_param'), f.upload.upload_param)
  assert.equal(upload.url.searchParams.get('filekey'), params.filekey)
  assert.equal(upload.headers.get('content-type'), 'application/octet-stream')
  const decipher = createDecipheriv('aes-128-ecb', Buffer.from(params.aeskey, 'hex'), null)
  assert.deepEqual(Buffer.concat([decipher.update(upload.body), decipher.final()]), png)
  const image = f.sent[0].item_list[0].image_item
  assert.equal(image.media.encrypt_query_param, 'private-download')
  assert.equal(Buffer.from(image.media.aes_key, 'base64').toString(), params.aeskey)
  assert.equal(image.mid_size, upload.body.length)
  const path = join(makeTempDir(), 'sample.png')
  writeFileSync(path, png)
  assert.equal(await send(path), 'completed')
  const { workflowMessages } = await history(f.host, chat)
  assert.deepEqual(workflowMessages.map((m: any) => [m.direction, m.text, m.imageCount]),
    [['received', '收图', 1], ['sent', '', 1], ['sent', '', 1]])
  assert.ok(!JSON.stringify(workflowMessages).includes(file.id))
  for (const row of workflowMessages) {
    const image = await f.host.url('/api/agent/chats/' + chat + '/workflow-image',
      { ...agent, body: { message: row.id, index: 0 } })
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  }
  f.upload.upload_full_url = 'https://127.0.0.1/upload'
  assert.equal(await send(path), 'failed')
  writeFileSync(path, 'not an image')
  assert.equal(await send(path), 'failed')
  assert.equal(f.sent.length, 2)
})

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
  assert.equal((await f.channels())[0].sendBlocked, undefined)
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
  const [entry] = await f.channels()
  assert.deepEqual((await (await h.url('/api/agent')).json()).chats, [])
  assert.equal(entry.id, chat)
  assert.equal(entry.connected, true)
  assert.equal(entry.title, '微信 · OpenClaw')
  assert.equal(entry.space, 'wechat_claw')
  assert.equal(entry.mode, 'auto')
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
  assert.deepEqual(f.prompts.map(p => [p.cwd, p.mode, p.text]), [[cwd, 'auto', '你好'], [cwd, 'auto', '继续']])
  assert.equal(f.prompts[1].history?.[0].text, '你好')
  assert.equal(f.prompts[0].channel?.name, '微信')
  assert.equal(f.prompts[0].channel?.space, 'wechat_claw')
  assert.match(f.prompts[0].channel?.spaceOwner ?? '', /^[a-f0-9]{64}$/)
  assert.equal('spaceOwner' in entry, false)
  assert.equal(f.prompts[0].channel?.chat, chat)
  assert.equal(f.prompts[0].channel?.project, project)
  assert.equal(f.prompts[0].channel, f.prompts[1].channel)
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
  assert.equal((await f.channels())[0].resumable, false)
  assert.equal((await f.channels())[0].sendBlocked, undefined)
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
  assert.equal(f.prompts.find(p => p.text === 'ordinary')?.channel, undefined)
  assert.equal(f.prompts.find(p => p.text === 'local')?.channel, f.prompts[0].channel)
  assert.ok((await h.url('/api/agent/chats/' + chat + '/mode', {
    ...agent, body: { previous: 'auto', mode: 'ask' },
  })).ok)
  await f.restart()
  assert.equal(f.prompts[0].channel?.signal.aborted, true)
  assert.ok(f.polls[1].signal.aborted)
  await until(() => f.polls.length === 3)
  assert.equal(f.polls[2].cursor, 'private-cursor')
  assert.equal((await f.meta()).agentChat.chat, chat)
  assert.equal((await f.channels()).find((c: any) => c.id === chat).sendBlocked, undefined)
  f.polls[2].answer({ msgs: [next, message('3', '重启后')] })
  await until(() => f.polls.length === 4)
  assert.equal(f.sent.length, 5)
  assert.equal(f.sent[4].item_list[0].text_item.text, '答复 重启后')
  assert.equal(f.prompts.at(-1)?.mode, 'ask')
  assert.notEqual(f.prompts.at(-1)?.channel, f.prompts[0].channel)
  assert.doesNotMatch(JSON.stringify(f.prompts.at(-1)?.history), /只发到手机|ordinary/)
  assert.equal((await history(f.host, chat)).turns.length, 5)
})

test('Weixin records each acknowledged text fragment, even if a later fragment fails', async t => {
  const dir = makeTempDir()
  const first = '☀'.repeat(2000)
  writeSteps(dir, 'forecast', ['weixin.receive'], ['weixin.send', { text: first + '天气' }])
  const f = await fixture(t, dir)
  const { chat } = await f.bind()
  const { workflows } = f.host.host.ctx
  const { runId } = await workflows.start('forecast')
  await workflows.waitForIdle()
  f.failSend('network', 1)
  f.polls[0].answer({ msgs: [message('hello', '天气')], get_updates_buf: 'next' })
  await until(() => f.sent.length === 2)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'failed')
  const { workflowMessages } = await history(f.host, chat)
  assert.deepEqual(workflowMessages.map((m: any) => m.text), ['天气', first])
})

test('Weixin workflow receipts during an approval leave the same request active and stay out of model history', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'weather', ['weixin.send', { text: '天气通知' }], ['weixin.receive', { filter: '已阅' }])
  const f = await fixture(t, dir)
  const { chat } = await f.bind()
  const { workflows } = f.host.host.ctx
  await until(() => f.polls.length === 1)
  f.polls[0].answer({ msgs: [message('1', 'approve')], get_updates_buf: 'one' })
  await until(() => f.sent.length === 1 && f.polls.length === 2)
  const original = await history(f.host, chat)
  const events = await openSse(f.host.base + '/api/agent/events')
  const { runId } = await workflows.start('weather')
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'waiting')
  const reply = message('2', '已阅')
  f.polls[1].answer({ msgs: [reply, reply], get_updates_buf: 'two' })
  await until(() => f.polls.length === 3)
  const current = await history(f.host, chat)
  for (const message of current.workflowMessages) {
    const event = await events.waitForEvent(e => e.event === 'workflow-message', message.text)
    assert.deepEqual(event.data, message)
  }
  await events.close()
  assert.deepEqual(current.requests, original.requests)
  assert.equal(current.requests.length, 1)
  assert.equal(current.turns.length, 1)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.answers.length, 0)
  assert.deepEqual(current.workflowMessages.map((m: any) => [m.text, m.afterTurn, m.runs[0].runId]),
    [['天气通知', original.turns[0].id, runId], ['已阅', original.turns[0].id, runId]])
  f.polls[2].answer({ msgs: [message('3', '允许此次'), message('4', '继续')], get_updates_buf: 'three' })
  await until(() => f.prompts.length === 2)
  assert.equal(f.answers[0].scope, 'once')
  assert.equal(f.prompts[1].text, '继续')
  assert.doesNotMatch(JSON.stringify(f.prompts[1].history), /天气通知|已阅/)
  assert.equal((await history(f.host, chat)).turns.length, 2)
})

test('a pending workflow approval reaches the bound Weixin owner after the first message and stays out of chat history', async t => {
  const f = await fixture(t, makeTempDir())
  const { chat } = await f.bind()
  const { definitions, workflows } = f.host.host.ctx
  definitions.saveGraph({ id: 'daily', nodes: [{ id: 'step', type: 'agent.call',
    config: { mode: 'ask', text: 'approve', approvalChat: chat } }], edges: [] })
  const { runId } = await workflows.start('daily')
  await until(() => f.prompts.length === 1)
  assert.equal(f.sent.length, 0)
  let index = 0
  const update = async (...msgs: object[]) => {
    await until(() => f.polls.length > index)
    f.polls[index++].answer({ msgs, get_updates_buf: String(index) })
    await until(() => f.polls.length > index)
  }
  const texts = () => f.sent.map(m => m.item_list[0].text_item.text).join('\n')
  await update(message('1', '连接'))
  await until(() => f.sent.length >= 2)
  assert.match(texts(), /工作流.*daily.*step.*允许此次/s)
  assert.equal(f.prompts[0].channel, undefined)
  definitions.saveGraph({ id: 'inbox', nodes: [{ id: 'any', type: 'weixin.receive', config: {} }], edges: [] })
  const inbox = await workflows.start('inbox')
  await until(async () => (await workflows.get(inbox.runId))?.status === 'waiting')
  const once = message('2', '允许此次')
  await update({ ...once, from_user_id: 'stranger' }, { ...once, group_id: 'group' })
  assert.equal(f.answers.length, 0)
  await update(once, once)
  await until(() => f.answers.length === 1)
  await workflows.waitForIdle()
  assert.equal(f.answers[0].scope, 'once')
  assert.equal((await workflows.get(runId))?.status, 'completed')
  assert.equal((await workflows.get(inbox.runId))?.status, 'waiting')
  await update(message('3', '继续'))
  await workflows.waitForIdle()
  assert.equal((await workflows.get(inbox.runId))?.status, 'completed')
  assert.doesNotMatch(texts(), /private-tool|答复 approve/)
  assert.equal((await history(f.host, chat)).turns.length, 1)
})

test('Weixin reserves exact live approval commands and leaves other text to a matching workflow', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'inbox', ['weixin.receive', {}])
  const f = await fixture(t, dir)
  await f.bind()
  const { workflows } = f.host.host.ctx
  let index = 0
  const update = async (msg: object) => {
    await until(() => f.polls.length > index)
    f.polls[index++].answer({ msgs: [msg], get_updates_buf: String(index) })
    await until(() => f.polls.length > index)
  }
  const wait = async () => {
    const { runId } = await workflows.start('inbox')
    await until(async () => (await workflows.get(runId))?.status === 'waiting')
    return runId
  }
  await update(message('1', 'approve'))
  await until(() => f.sent.length === 1)
  const first = await wait()
  await update(message('2', '允许此次之后'))
  await workflows.waitForIdle()
  assert.equal((await workflows.get(first))?.status, 'completed')
  const second = await wait()
  await update({ ...message('3', '允许此次'), create_time_ms: 1 })
  assert.equal(f.answers.length, 0)
  assert.equal((await workflows.get(second))?.status, 'waiting')
  await update(message('4', '拒绝此次'))
  await until(() => f.answers.length === 1)
  assert.equal(f.answers[0].accept, false)
  assert.equal((await workflows.get(second))?.status, 'waiting')
  await update(message('5', '允许此次'))
  await workflows.waitForIdle()
  assert.equal((await workflows.get(second))?.status, 'completed')
  assert.equal(f.prompts.length, 1)
})

test('Weixin polls during approvals, consumes only owner replies once and queues ordinary messages separately', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  let index = 0
  const update = async (...msgs: object[]) => {
    await until(() => f.polls.length > index)
    f.polls[index++].answer({ msgs, get_updates_buf: String(index) })
    await until(() => f.polls.length > index)
  }
  const sent = (i: number) => f.sent[i]?.item_list[0].text_item.text
  await update(message('1', 'approve'), message('2', '排队'))
  await until(() => !!sent(0))
  assert.match(sent(0), /允许此次对话/)
  const once = message('3', '允许此次')
  await update({ ...once, from_user_id: 'stranger' }, { ...once, group_id: 'group' })
  assert.equal(f.answers.length, 0)
  await update(once, once)
  await until(() => !!sent(2))
  assert.equal(f.answers[0].scope, 'once')
  assert.equal(sent(1), '答复 approve')
  assert.equal(sent(2), '答复 排队')
  await update(message('4', 'approve'))
  await until(() => !!sent(3))
  await update(once, message('5', '允许此次对话'))
  await until(() => !!sent(4))
  await update(message('6', 'approve'))
  await until(() => !!sent(5))
  assert.equal(sent(5), '答复 approve')
  assert.deepEqual(f.answers.map(a => a.scope), ['once', 'session', 'session'])
  await update(message('7', 'ask'))
  await until(() => !!sent(6))
  assert.match(sent(6), /问题 1\/2.*1\. 微信.*2\. 邮件.*收件箱/s)
  const choice = message('8', '2')
  await update(choice)
  await until(() => !!sent(7))
  assert.match(sent(7), /问题 2\/2.*填写城市/s)
  await update(choice, message('9', '杭州'))
  await until(() => !!sent(8))
  assert.deepEqual(f.answers.at(-1)?.answers, { where: '邮件', city: '杭州' })
  assert.equal(sent(8), '答复 ask')
  assert.equal(f.sent[8].context_token, 'private-context-9')
  assert.deepEqual(f.prompts.map(p => p.text), ['approve', '排队', 'approve', 'approve', 'ask'])
  assert.equal((await history(f.host, chat)).turns.length, 5)
})

test('Weixin keeps secret fields local and replays the ordinary backlog after an interrupted turn', async t => {
  const f = await fixture(t)
  const { chat } = await f.bind()
  await until(() => f.polls.length === 1)
  f.polls[0].answer({ msgs: [message('1', 'private')], get_updates_buf: 'one' })
  await until(() => f.sent.length === 1 && f.polls.length === 2)
  assert.match(f.sent[0].item_list[0].text_item.text, /私密/)
  assert.doesNotMatch(JSON.stringify(f.sent), /private question/)
  f.polls[1].answer({ msgs: [message('2', 'private answer')], get_updates_buf: 'two' })
  await until(() => f.polls.length === 3)
  const { requests } = await history(f.host, chat)
  assert.equal(f.answers.length, 0)
  assert.ok((await f.host.url('/api/agent/chats/' + chat + '/reply', { ...agent, body: {
    request: requests[0].id, accept: false,
  } })).ok)
  await until(() => f.sent.length === 3)
  f.polls[2].answer({ msgs: [message('3', 'approve'), message('4', '排队')], get_updates_buf: 'three' })
  await until(() => f.polls.length === 4 && f.sent.length === 4)
  await f.restart()
  await until(() => f.prompts.length === 3 && f.polls.length === 5)
  assert.equal(f.polls[4].cursor, 'three')
  assert.deepEqual(f.prompts.map(p => p.text), ['private', 'approve', '排队'])
  assert.doesNotMatch(JSON.stringify(await history(f.host, chat)), /private answer/)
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
  assert.equal((await f.channels()).length, 1)
  f.polls[0].answer({ msgs: [message('1', 'approve'), message('2', 'must not run')] })
  await until(() => f.sent.length === 1)
  assert.match(f.sent[0].item_list[0].text_item.text, /确认/)
  assert.doesNotMatch(JSON.stringify(f.sent), /private-tool/)
  assert.equal((await history(f.host, chat)).requests[0].sessionHint, 'all')
  await until(() => f.polls.length === 2)
  const second = await f.bind()
  assert.notEqual(second.chat, chat)
  await until(() => f.polls.length === 3)
  assert.ok(f.polls[1].signal.aborted)
  assert.equal((await history(f.host, chat)).turns[0].status, 'interrupted')
  assert.equal(f.sent.length, 1)
  assert.equal(f.prompts.length, 1)
  assert.match((await f.channels()).find((c: any) => c.id === second.chat).sendBlocked, /ClawBot/)
  f.failSend('network')
  f.polls[2].answer({ msgs: [message('1', '新会话')] })
  await until(() => f.polls.length === 4 && f.prompts.length === 2)
  assert.equal(f.prompts[1].history?.length, 0)
  const result = await history(f.host, second.chat)
  assert.equal(result.turns[0].status, 'completed')
  assert.match(result.turns[0].error, /无法确认/)
  assert.doesNotMatch(JSON.stringify(result), /private-network-error/)
  assert.ok((await f.host.url('/api/apps/weixin/probe', post)).ok)
  assert.ok((await f.host.url('/api/apps/weixin/disconnect', post)).ok)
  assert.equal((await f.meta()).status, 'disconnected')
  assert.ok(f.polls[3].signal.aborted)
  assert.equal(await f.host.host.ctx.apps.connection('weixin'), undefined)
  assert.equal((await f.channels()).filter((c: any) => c.connected).length, 0)
  assert.equal((await f.host.url('/api/agent/turns', { ...agent, body: { ...second, provider: 'codex', text: 'stale' } })).status, 400)
  const path = '/api/agent/chats/' + second.chat
  for (const body of [{ title: 'ordinary' }, { archive: true }]) {
    assert.equal((await f.host.url(path + '/edit', { ...agent, body })).status, 400)
  }
  // Neither an archive flag nor removal of the working directory changes channel ownership.
  openFlowxDatabase(f.host.dataDir).prepare('UPDATE agent_chats SET archived=1 WHERE id=?').run(second.chat)
  assert.deepEqual(await (await f.host.url('/api/agent/archive')).json(), [])
  assert.equal((await f.host.url(path + '/restore', { ...agent, body: {} })).status, 404)
  assert.equal((await f.host.url('/api/agent/projects/' + second.project + '/hide', { ...agent, body: {} })).status, 200)
  await f.restart()
  const meta = await (await f.host.url('/api/agent')).json()
  assert.deepEqual(meta.chats, [])
  assert.deepEqual(meta.projects, [])
  assert.equal(meta.channels.length, 2)
  assert.ok(meta.channels.every((c: any) => !c.connected && !c.resumable && c.projectName))
  assert.equal((await history(f.host, second.chat)).turns[0].input.text, '新会话')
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
  assert.ok(find('dialog select[aria-label="智能体项目"]'))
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
  assert.equal(account.getAttribute('aria-current'), 'page')
  assert.equal(find('.fx-weixin h1').textContent, '微信 · OpenClaw')
  assert.match(find('.fx-weixin').textContent, /wechat_claw/)
  assert.match(find('.fx-weixin').textContent, /新会话默认「帮我批准」/)
  assert.ok(find('.fx-weixin').textContent.includes(app.projects[0].cwd))
  assert.doesNotMatch(find('.fx-weixin').textContent, /private-|hidden-qr/)
  find('.fx-weixin .fx-btn-primary').click()
  await until(() => !!find('.ag-channel'))
  assert.equal(find('.fx-weixin'), null)
  assert.equal(find('.ag-head').textContent, '微信 · OpenClaw')
  assert.equal(find('.ag-head [aria-label="新建聊天"]'), null)
  await until(() => !!find('.ag-model')?.textContent.includes('Claw model'))
  assert.match(find('.ag-model').textContent, /中/)
  assert.equal(document.querySelectorAll('.ag-side [aria-label="微信 · OpenClaw"]').length, 1)
  assert.match(find('.ag-bottom').textContent, /帮我批准/)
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
  await until(() => !!find('.ag-sent-images img'))
  assert.equal(find('.ag-sent-images img').getAttribute('src'), imageUrl)
  assert.equal(find('.ag-sent-images + .ag-user').textContent, '成都天气')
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
  await until(() => !!find('.ag-latest:not([inert])'))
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
  assert.ok((await f.host.url('/api/apps/weixin/disconnect', post)).ok)
  await until(() => !!find('.ag-disconnected'))
  assert.equal(find('.ag-compose'), null)
  assert.equal(find('.ag-side [aria-label="微信 · OpenClaw"]'), null)
  assert.equal(find('[aria-label="管理对话"]'), null)
  find('[aria-label="新聊天"]').click()
  await until(() => !!find('.ag-empty'))
  await until(() => !!find('[aria-label="通讯会话历史"]'))
  find('[aria-label="通讯会话历史"]').click()
  await until(() => !!find('.ag-dialog [aria-label="查看"]'))
  assert.match(find('.ag-dialog').textContent, /微信 · OpenClaw/)
  assert.equal(find('.ag-dialog [aria-label="恢复"]'), null)
  find('.ag-dialog [aria-label="查看"]').click()
  await until(() => !!find('.ag-disconnected') && !!find('.ag-sent-images img'))
  assert.equal(find('.ag-compose'), null)
  assert.equal(find('.ag-side [aria-label="微信 · OpenClaw"]'), null)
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
    request: pending.id, accept: true, scope: 'invalid',
  } })).status, 400)
  assert.ok((await f.host.url(url + '/reply', { ...agent, body: { request: pending.id, accept: false } })).ok)
  await until(() => f.polls.length === 2 && f.sent.length === 2)
  assert.deepEqual(f.prompts.map(p => p.text), ['approve', '允许', '最新'])
  assert.equal(f.sent.length, 2)
  assert.equal((await history(f.host, chat)).turns[0].input.localOnly, true)
  assert.equal(f.sent[0].context_token, first.context_token)
  assert.ok((await local('finish')).ok)
  await until(() => f.sent.length === 3)
  assert.equal(f.sent[2].context_token, second.context_token)
  f.failProbe(true)
  f.polls[1].answer({ errcode: -14 })
  await until(async () => (await f.meta()).status === 'unverified')
  f.failProbe(false)
  assert.match((await f.meta()).label, /失效/)
  assert.equal((await f.meta()).agentChat, undefined)
  assert.equal((await f.channels())[0].connected, false)
  assert.equal(f.prompts.at(-1)?.channel?.signal.aborted, true)
  assert.equal((await local('expired')).status, 400)
  assert.ok((await f.host.url('/api/apps/weixin/probe', post)).ok)
  await until(() => f.polls.length === 3)
  assert.equal(f.polls[2].cursor, 'after-approval')
  assert.equal((await f.meta()).status, 'connected')
  assert.equal((await f.meta()).agentChat.chat, chat)
  assert.equal((await f.channels())[0].connected, true)
})
