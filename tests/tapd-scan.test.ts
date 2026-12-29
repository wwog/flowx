import assert from 'node:assert/strict'
import { duplexPair } from 'node:stream'
import { createInterface } from 'node:readline'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apply, registerTapd } from '../packages/app-tapd/src/index.ts'
import type { Browser, Command } from '../packages/app-tapd/src/browser.ts'
import type { ProjectService } from '../packages/projects/src/index.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { startExampleHost } from './host-helpers.ts'
import { makeTempDir } from './helpers.ts'

const enabledPlugins = ['flowx-server', 'flowx-apps']
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const id = '1145336192001010606'
const bug = { id, project_id: '42', title: '缺陷', status: 'new', current_owner: '小李;', description: '详情',
  fixer: '小张; 小王;', resolved: '2026-12-29 08:10:20', resolution: 'fixed' }
const signal = new AbortController().signal

test('TAPD login only accepts the current WeCom frame and detects a short confirmation before the next poll', async t => {
  const source = readFileSync('src-tauri/src/tapd/login.js', 'utf8')
  const origin = 'https://login.work.weixin.qq.com'
  const { window } = new JSDOM('<div id="ww-login-container"><iframe></iframe></div>', {
    url: 'https://www.tapd.cn/cloud_logins/login?', runScripts: 'outside-only',
  })
  const child = new JSDOM('<img class="wwLogin_qrcode_img" src="scan"><div class="wwLogin_qrcode_tips_cnt"><h4></h4></div>', {
    url: origin, runScripts: 'outside-only',
  })
  t.after(() => { child.window.close(); window.close() })
  const frame = window.document.querySelector('iframe')!.contentWindow
  const send = (data: unknown, sender = origin, source = frame) =>
    window.dispatchEvent(new window.MessageEvent('message', { origin: sender, source, data }))
  window.eval(source)
  send({ flowxScan: { scanned: true } }, 'https://other.invalid')
  send({ flowxScan: { scanned: true } }, origin, null)
  assert.equal(window.__flowxScan.status, 0)
  child.reconfigure({ windowTop: { postMessage(data: unknown, target: string) {
    assert.equal(target, window.location.origin)
    send(data)
  } } as unknown as typeof window })
  const img = child.window.document.querySelector('img')!
  Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 32 },
    naturalHeight: { value: 32 }, getClientRects: { value: () => [1] } })
  Object.assign(child.window.HTMLCanvasElement.prototype, {
    getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/png;base64,fixture',
  })
  child.window.eval(source)
  assert.equal(window.__flowxScan.image, 'data:image/png;base64,fixture')
  child.window.document.querySelector('h4')!.textContent = '扫码成功'
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(window.__flowxScan.status, 1)
  send({ flowxScan: { expired: true } })
  assert.equal(window.__flowxScan.status, -1)
})

test('TAPD desktop channel separates rebinding, cancellation and the current account', async t => {
  const h = await startExampleHost({ enabledPlugins })
  const [tapd, peer] = duplexPair()
  const lines = createInterface({ input: peer })[Symbol.asyncIterator]()
  async function next() { return JSON.parse((await lines.next()).value!) }
  function reply(msg: any, result: unknown, cookies?: string) {
    peer.write(JSON.stringify({ session: msg.session, id: msg.id, result, cookies }) + '\n')
  }
  t.after(async () => { await h.host.stop(); tapd.destroy(); peer.destroy() })
  h.host.ctx.provide('desktop', { tapd })
  h.host.ctx.plugin({ name: 'flowx-app-tapd', inject: ['apps', 'server'], apply }, { dataDir: h.dataDir })
  const scan = (body = {}) => h.url('/api/apps/tapd/scan', { ...post, body })
  const first = scan()
  const start = await next()
  assert.equal(start.op, 'scan')
  reply(start, 'data:image/png;base64,fixture')
  const { ticket } = await (await first).json()
  const bind = scan({ ticket })
  const poll = await next()
  assert.equal(poll.op, 'poll')
  reply(poll, 2)
  const profile = await next()
  assert.equal(profile.op, 'request')
  const user = { get_current_user_ret: { data: { user_id: '1', user_nick: 'A' } }, my_workspaces: { data: [] } }
  reply(profile, user, 'private-state')
  assert.deepEqual(await (await bind).json(), { status: 2 })
  const second = scan()
  const other = await next()
  assert.notEqual(other.session, start.session)
  reply(other, 'data:image/png;base64,other')
  const otherTicket = (await (await second).json()).ticket
  assert.ok((await scan({ ticket: otherTicket, cancel: true })).ok)
  assert.deepEqual(await next(), { session: other.session, op: 'close' })
  const probe = h.url('/api/apps/tapd/probe', post)
  const current = await next()
  assert.equal(current.session, start.session)
  reply(current, user)
  assert.ok((await probe).ok)
  assert.ok((await h.url('/api/apps/tapd/disconnect', post)).ok)
  assert.deepEqual(await next(), { session: start.session, op: 'close' })
})

function fixture() {
  const browsers: { cookies?: string; closed: boolean }[] = []
  const writes: { path: string; body: any }[] = []
  const started = Promise.withResolvers<void>()
  const state = { user: 'user-private', status: 2, required: false, wait: undefined as Promise<void> | undefined }
  function open(cookies: string | undefined, save: (value: string) => void): Browser {
    const entry = { cookies, closed: false }
    browsers.push(entry)
    async function execute(command: Command) {
      if (command.op === 'scan') return 'data:image/png;base64,one'
      if (command.op === 'poll') {
        if (state.wait) started.resolve()
        await state.wait
        return state.status
      }
      const { path, body, write } = command
      if (path.includes('get_user_and_workspace_basic_info')) {
        save('secret-session')
        return {
          get_current_user_ret: { data: { user_id: state.user, user_nick: '小张' } },
          my_workspaces: { data: [{ id: '42', project_name: '项目一' }] },
        }
      }
      if (write) return writes.push({ path, body })
      if (path.endsWith('get_bugs_list')) return { bugs_list_ret: { data: {
        page: '1', total_count: 1, status_map: { 42: { new: '新' } }, bugs_list: [{ Bug: bug }],
      } } }
      if (path.endsWith('common_get_info')) return { get_info_ret: { data: { Bug: bug } } }
      if (path.includes('get_workspace_members')) return { members: [{ user: '小王' }] }
      if (path.includes('get_bug_transition_info')) return { get_workflow_by_bug: { data: {
        current_status: 'new', my_all_transitions: [
          { StepNext: 'no', has_permission: '0' }, { StepNext: 'hidden', condition_hidden: true },
          { StepPrevious: 'new', StepNext: 'open', to_name: '接受' },
        ],
      } } }
      if (path.includes('get_transition_fields')) return { fields: [
        { name: 'current_owner', html_type: 'user_chooser', default_value: [{ nick: '小王' }] },
        { name: 'note', required: state.required },
      ] }
      throw new Error('Unexpected request ' + path)
    }
    return {
      get closed() { return entry.closed },
      call: <T>(command: Command) => execute(command) as Promise<T>,
      close: () => { entry.closed = true },
    }
  }
  const dataDir = makeTempDir()
  async function start() {
    const h = await startExampleHost({ enabledPlugins, dataDir })
    h.host.ctx.plugin({ name: 'flowx-app-tapd', inject: ['apps', 'server'], apply(ctx) {
      registerTapd(ctx, { dataDir }, open)
    } })
    const send = (method: string, body: object = {}) => h.url('/api/apps/tapd/' + method, { ...post, body })
    const scan = (body = {}) => send('scan', body)
    const meta = async () => (await (await h.url('/api/apps')).json())[0]
    const bind = async () => {
      const { ticket } = await (await scan()).json()
      assert.ok(ticket)
      assert.deepEqual(await (await scan({ ticket })).json(), { status: 2 })
    }
    return { ...h, send, scan, meta, bind }
  }
  return { start, dataDir, browsers, writes, state, started: started.promise }
}

test('TAPD QR verifies the account, supports the bug catalog and validates each external action', async t => {
  const f = fixture()
  const h = await f.start()
  t.after(() => h.host.stop())
  const info = await h.meta()
  assert.ok(info.token && info.qr && !info.oauth)
  assert.equal(info.scanner, '企业微信')
  assert.equal(f.browsers.length, 0)
  const first = await h.scan()
  assert.equal(first.headers.get('cache-control'), 'no-store')
  const { ticket } = await first.json()
  f.state.status = 1
  assert.deepEqual(await (await h.scan({ ticket })).json(), { status: 1 })
  assert.equal((await h.meta()).status, 'disconnected')
  f.state.status = 2
  assert.deepEqual(await (await h.scan({ ticket })).json(), { status: 2 })
  const meta = await h.meta()
  assert.equal(meta.method, 'qr')
  assert.equal(meta.label, '小张')
  assert.doesNotMatch(JSON.stringify(meta), /secret-session|user-private|sessionId|cookies/)
  const { payload } = openFlowxDatabase(h.dataDir).prepare('SELECT payload FROM app_connections').get()!
  assert.ok(!Buffer.from(payload as Uint8Array).includes('secret-session'))
  const api = h.host.ctx.get<ProjectService>('projects:tapd')!
  const tapd = h.host.ctx.tapd
  const target = { project: '42', issue: id, kind: 'bug' }
  assert.equal((await api.sync({}, signal)).items[0].name, '项目一')
  const page = await api.sync({ project: '42' }, signal)
  assert.equal(page.total, 1)
  assert.deepEqual(page.warnings, [])
  assert.equal(page.items[0].status, '新')
  const listed = (await tapd.list(target, signal)).items[0]
  assert.equal(listed.id, id)
  assert.deepEqual(listed, { ...listed, fixers: ['小张', '小王'], resolvedAt: bug.resolved, resolution: 'fixed', fixerMatchesAccount: true })
  const detail = await tapd.get(target, signal)
  assert.equal(detail.description, '详情')
  assert.deepEqual(detail, { ...detail, fixers: ['小张', '小王'], resolvedAt: bug.resolved, resolution: 'fixed', fixerMatchesAccount: true })
  assert.deepEqual(detail.transitions, [{ id: 'open', to: '接受' }])
  for (const catalog of [true, false]) {
    assert.deepEqual(await (await h.send('options', { field: 'kind', catalog })).json(), { items: [{ value: 'bug', label: '缺陷' }] })
  }
  await assert.rejects(tapd.get({ ...target, issue: '99' }, signal), /未找到/)
  await assert.rejects(tapd.list({ ...target, project: '99' }, signal), /未参与/)
  await assert.rejects(tapd.list({ ...target, kind: 'task' }, signal), /仅支持缺陷/)
  await assert.rejects(tapd.change(target, { action: 'assign', assignee: '小周' }, signal), /不在/)
  await assert.rejects(tapd.change(target, { action: 'transition', transition: 'hidden' }, signal), /未找到/)
  f.state.required = true
  await assert.rejects(tapd.change(target, { action: 'transition', transition: 'open' }, signal), /必填/)
  f.state.required = false
  assert.equal(f.writes.length, 0)
  await tapd.change(target, { action: 'transition', transition: '接受' }, signal)
  await tapd.change(target, { action: 'comment', body: '<hi>' }, signal)
  await tapd.change(target, { action: 'assign', assignee: '小王' }, signal)
  assert.equal(f.writes[0].body.data['STATUS_new-open'].current_owner, '小王;')
  assert.equal(f.writes[1].body.description, '<p>&lt;hi&gt;</p>')
  assert.equal(f.writes[2].body.data.value, '小王;')
  assert.equal(f.browsers.length, 1)
})

test('TAPD CLI preserves a desktop binding without launching a browser and only restores on desktop demand', async t => {
  const f = fixture()
  const first = await f.start()
  await first.bind()
  await first.host.stop()
  assert.ok(f.browsers[0].closed)
  const cli = await startExampleHost({ enabledPlugins: [...enabledPlugins, 'flowx-app-tapd'], dataDir: f.dataDir,
    plugins: { 'flowx-app-tapd': { managed: true } } })
  try {
    const [app] = await (await cli.url('/api/apps')).json()
    assert.equal(app.status, 'unavailable')
    assert.ok(!app.qr && app.token)
    assert.equal(await cli.host.ctx.apps.connection('tapd'), undefined)
    assert.equal((await cli.url('/api/apps/tapd/scan', post)).status, 409)
  } finally { await cli.host.stop() }
  const h = await f.start()
  t.after(() => h.host.stop())
  assert.equal((await h.meta()).status, 'connected')
  assert.equal(f.browsers.length, 1)
  f.state.user = 'wrong'
  assert.equal((await h.send('projects')).status, 409)
  assert.equal(f.browsers[1].cookies, 'secret-session')
  assert.equal((await h.meta()).status, 'unverified')
  assert.ok(f.browsers[1].closed)
  f.state.user = 'user-private'
  assert.ok((await h.send('probe')).ok)
  assert.equal((await h.meta()).status, 'connected')
  const next = await (await h.scan()).json()
  assert.ok((await h.scan({ ticket: next.ticket, cancel: true })).ok)
  assert.ok(f.browsers.at(-1)?.closed && !f.browsers.at(-2)?.closed)
  assert.ok((await h.send('disconnect')).ok)
  assert.ok(f.browsers.every(b => b.closed))
  assert.equal((await h.meta()).status, 'disconnected')
})

test('TAPD rejects a late QR poll after token binding and leaves a good connection intact on failed rebind', async t => {
  const f = fixture()
  const h = await f.start()
  t.after(() => h.host.stop())
  const fetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== 'https://api.tapd.cn/users/info') return fetch(url, init)
    const good = new Headers(init.headers).get('authorization') === 'Bearer good-token'
    return Response.json(good ? { status: 1, data: { nick: 'token-user' } } : { status: 0 })
  })
  await h.bind()
  assert.equal((await h.send('bind', { token: 'bad-token' })).status, 400)
  assert.equal((await h.meta()).method, 'qr')
  assert.equal(f.browsers[0].closed, false)
  const { ticket } = await (await h.scan()).json()
  const gate = Promise.withResolvers<void>()
  f.state.wait = gate.promise
  const delayed = h.scan({ ticket })
  await f.started
  assert.ok((await h.send('bind', { token: 'good-token' })).ok)
  assert.ok(f.browsers.every(b => b.closed))
  gate.resolve()
  assert.equal((await delayed).status, 409)
  assert.equal((await h.meta()).method, 'token')
  assert.ok((await h.send('probe')).ok)
  assert.equal((await h.meta()).label, 'token-user')
  await h.bind()
  assert.equal((await h.meta()).method, 'qr')
})

test('idle TAPD sessions release WebKit and abandoned tickets expire without browser polling', async t => {
  const f = fixture()
  const h = await f.start()
  t.after(() => h.host.stop())
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  try {
    await h.bind()
    const { ticket } = await (await h.scan()).json()
    t.mock.timers.tick(120001)
    assert.equal(f.browsers[0].closed, true)
    assert.equal(f.browsers[1].closed, false)
    t.mock.timers.tick(60000)
    assert.equal(f.browsers[1].closed, true)
    assert.equal((await h.scan({ ticket })).status, 409)
    assert.equal((await h.meta()).status, 'connected')
    assert.ok((await h.send('catalog', { mode: 'local' })).ok)
    assert.equal(f.browsers.length, 2)
    assert.ok((await h.send('projects')).ok)
    assert.equal(f.browsers[2].cookies, 'secret-session')
  } finally {
    t.mock.timers.reset()
  }
})
