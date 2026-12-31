import { BrowserWindow, session } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

const origin = 'https://www.tapd.cn'
const reads = new Set([
  '/api/aggregation/user_and_workspace_aggregation/get_user_and_workspace_basic_info',
  '/api/aggregation/bug_aggregation/get_bugs_list', '/api/aggregation/workitem_aggregation/common_get_info',
  '/api/basic/user/get_workspace_members', '/api/aggregation/bug_aggregation/get_bug_transition_info',
  '/api/entity/workflow/get_transition_fields',
])
const writes = new Set(['/api/entity/comments/add_comment', '/api/entity/bugs/inline_update', '/api/entity/workflow/change_bug_status'])
const domain = c => /^\.?(www\.)?tapd\.cn$/.test(c.domain)
function trusted(value) {
  if (value === 'about:blank') return true
  const url = new URL(value)
  return url.protocol === 'https:' && !url.port && /(^|\.)(tapd\.cn|work\.weixin\.qq\.com)$/.test(url.hostname)
}

function browser(ctx, scan) {
  const isolated = session.fromPartition('flowx-tapd-' + randomUUID(), { cache: false })
  isolated.setPermissionRequestHandler((_web, _permission, allow) => allow(false))
  isolated.on('will-download', event => event.preventDefault())
  const win = new BrowserWindow({
    show: false, focusable: false, width: 1100, height: 850, skipTaskbar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: isolated, backgroundThrottling: false },
  })
  const web = win.webContents
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const type of ['will-frame-navigate', 'will-redirect']) web.on(type, event => {
    if (!trusted(event.url)) event.preventDefault()
  })
  const login = readFileSync(join(ctx.root, 'src/tapd/login.js'), 'utf8')
  const request = readFileSync(join(ctx.root, 'src/tapd/request.js'), 'utf8')
  let ready = false, scanned = false, snapshot
  if (scan) {
    web.on('dom-ready', () => {
      if (trusted(web.getURL())) web.executeJavaScript(login).catch(() => {})
    })
    web.on('frame-created', (_, { frame }) => {
      frame.on('dom-ready', () => {
        if (!frame.detached && frame !== web.mainFrame && trusted(frame.url)) frame.executeJavaScript(login).catch(() => {})
      })
    })
    web.loadURL(origin + '/cloud_logins/login?').catch(() => {})
  }
  async function prepare() {
    // Use a session-local empty document at the TAPD origin, never the login
    // page's JS context, for the fixed request adapter.
    const blank = origin + '/.flowx-' + randomUUID()
    isolated.protocol.handle('https', req => req.url === blank
      ? new Response('<!doctype html><title>Flowx TAPD</title>', { headers: { 'Content-Type': 'text/html' } })
      : isolated.fetch(req, { bypassCustomProtocolHandlers: true }))
    try { await web.loadURL(blank) } finally { isolated.protocol.unhandle('https') }
    ready = web.getURL() === blank
  }
  return {
    close() {
      if (!win.isDestroyed()) win.destroy()
      isolated.clearStorageData().catch(() => {})
    },
    async run({ op, path, body, write, cookies }) {
      if (op === 'scan') {
        const deadline = Date.now() + 32000
        while (!web.isDestroyed() && Date.now() < deadline) {
          const result = await web.executeJavaScript('window.__flowxScan?.image').catch(() => null)
          if (typeof result === 'string' && result.startsWith('data:image/png;base64,') && result.length < 524288) return { result }
          await sleep(180)
        }
        return { error: 'network' }
      }
      if (op === 'poll') {
        if (!ready && web.getURL().startsWith(origin + '/')) {
          const status = await web.executeJavaScript('window.__flowxScan?.status').catch(() => 0)
          if (status === -1) return { error: 'expired' }
          scanned ||= status === 1
          if (/^\/(tapd_fe|my_work|company|dashboard|[0-9]+)(\/|$)/.test(new URL(web.getURL()).pathname)) await prepare()
        }
        return { result: ready ? 2 : Number(scanned) }
      }
      if (op !== 'request' || typeof path !== 'string' || !(write ? writes : reads).has(path.split('?')[0]) ||
          (write && (!body || typeof body !== 'object' || Array.isArray(body)))) return { error: 'denied' }
      if (cookies) {
        if (ready || write) return { error: 'denied' }
        const entries = JSON.parse(ctx.mac.readCookies(cookies)).filter(domain)
        if (!entries.length) return { error: 'expired' }
        for (const entry of entries) await isolated.cookies.set({ ...entry, url: origin })
        snapshot = cookies
        await prepare()
      }
      if (!ready || web.isDestroyed()) return { error: 'expired' }
      if (write) {
        const token = (await isolated.cookies.get({ url: origin, name: 'dsc-token' }))[0]?.value
        if (!token) return { error: 'denied' }
        body.dsc_token = token
      }
      const args = JSON.stringify({ path, payload: body, write })
      const reply = await web.executeJavaScriptInIsolatedWorld(1001, [{ code: '(' + request + ')(' + args + ')' }])
      if (!reply.error) {
        const entries = (await isolated.cookies.get({})).filter(domain)
        const next = entries.length && ctx.mac.writeCookies(JSON.stringify(entries))
        if (next && next !== snapshot) reply.cookies = snapshot = next
      }
      return reply
    },
  }
}

// Only the managed host gets this duplex pipe. There is no renderer IPC for TAPD.
export function tapd(ctx) {
  ctx.channels.set('FLOWX_DESKTOP_TAPD_FD', pipe => {
    const sessions = new Map()
    const lines = createInterface({ input: pipe })
    pipe.on('error', () => pipe.destroy())
    function stop() {
      for (const item of sessions.values()) item.close()
      sessions.clear()
    }
    ctx.events.once('shutdown', stop)
    lines.on('close', stop)
    lines.on('line', line => {
      let msg
      try { msg = JSON.parse(line) } catch { pipe.destroy(); return }
      const { session, id, op, cookies } = msg
      const reply = data => { if (pipe.writable) pipe.write(JSON.stringify({ ...data, session, id }) + '\n') }
      let item = sessions.get(session)
      if (op === 'close') { item?.close(); sessions.delete(session); return }
      if (!item && sessions.size < 2 && /^[a-f0-9-]{36}$/i.test(session) && (op === 'scan' || (op === 'request' && cookies))) {
        item = { ...browser(ctx, op === 'scan'), pending: Promise.resolve(), depth: 0 }
        sessions.set(session, item)
      }
      if (!item || item.depth >= 32) return reply({ error: 'network' })
      item.depth++
      item.pending = item.pending.then(async () => {
        if (sessions.get(session) === item) reply(await item.run(msg))
      }).catch(() => reply({ error: 'network' })).finally(() => item.depth--)
    })
  })
}
