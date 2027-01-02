import { app, dialog, ipcMain, session } from 'electron'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { startHost } from './src/host.mjs'
import { windows } from './plugins/windows/main.mjs'
import { tray } from './plugins/tray/main.mjs'
import { decorations } from './plugins/decorations/main.mjs'
import { pages } from './plugins/resource-page/main.mjs'
import { tapd } from './plugins/tapd/main.mjs'
import { agentBrowser } from './plugins/ui-browser/main.mjs'
import { updates } from './plugins/ui-update/main.mjs'
import { welcome } from './plugins/ui-welcome/main.mjs'
import { openWith } from './plugins/ui-open-with/main.mjs'
import { speech } from './plugins/speech/main.mjs'

const dev = !app.isPackaged
const workspace = dev ? process.env.FLOWX_WORKSPACE : undefined
const root = app.getAppPath()
const directory = process.env.FLOWX_APP_DATA_DIR ||
  (dev ? join(workspace, 'data') : join(app.getPath('appData'), 'Flowx-App'))
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !isAbsolute(directory)) {
  throw Error('Flowx requires Apple Silicon and an absolute data directory')
}
app.setName('Flowx')
mkdirSync(join(directory, 'Chromium'), { recursive: true })
app.setPath('userData', join(directory, 'Chromium'))
app.setPath('sessionData', app.getPath('userData'))
const mac = require(join(dev ? join(workspace, '.tmp') : process.resourcesPath, 'flowx-mac.node'))
const clients = []
const commands = new Map()
const views = new Map()
const events = new EventEmitter()
const ctx = {
  root, mac, dev, workspace, directory, events, channels: new Map(), windows: new Map(),
  quitting: false, blocked: () => false, exit,
  command(name, role, handler) {
    if (commands.has(name)) throw Error('Duplicate desktop command ' + name)
    commands.set(name, { role, handler })
  },
  client(id, enabled = () => true) {
    const folder = join(root, 'plugins', id)
    const { name, client } = JSON.parse(readFileSync(join(folder, 'plugin.json'), 'utf8'))
    if (name !== id || client !== './client.js') throw Error('Invalid desktop client ' + id)
    clients.push({ name, source: readFileSync(join(folder, client), 'utf8'), enabled })
  },
  bind(win, role, path, label) {
    const web = win.webContents
    const id = web.id
    views.set(id, { win, role, path, label })
    web.once('destroyed', () => views.delete(id))
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    for (const event of ['will-navigate', 'will-redirect']) {
      web.on(event, e => { if (e.isMainFrame && !trusted(views.get(id), e.url)) e.preventDefault() })
    }
    web.on('render-process-gone', (_, details) => {
      if (!ctx.quitting && details.reason !== 'clean-exit') console.error('Flowx renderer stopped', role, details.reason)
    })
    if (dev) web.on('console-message', details => {
      if (details.level === 'error') console.error('[' + role + ']', details.message.slice(0, 500))
    })
  },
  notify(win, name, detail) {
    if (!win || win.isDestroyed()) return
    const web = win.webContents
    if (web.isLoadingMainFrame()) {
      web.once('did-finish-load', () => ctx.notify(win, name, detail))
      return
    }
    if (!trusted(views.get(web.id), web.getURL())) return
    const values = { 'flowx-open-device-link': '__flowxOpenDeviceLink', 'flowx-open-interrupted': '__flowxOpenInterrupted',
      'flowx-panel-open': '__flowxPanelOpen', 'flowx-panel-close': '__flowxPanelOpen' }
    const assign = values[name] ? 'window.' + values[name] + '=' + JSON.stringify(detail) + ';' : ''
    web.executeJavaScript(assign + 'window.dispatchEvent(new CustomEvent(' + JSON.stringify(name) +
      ', {detail:' + JSON.stringify(detail ?? null) + '}))').catch(() => {})
  },
}

function trusted(view, url) {
  if (!view || !URL.canParse(url)) return false
  const parsed = new URL(url)
  return parsed.origin === ctx.origin && parsed.pathname === view.path
}
function sender(event) {
  const frame = event.senderFrame
  const view = views.get(event.sender.id)
  if (frame && frame === event.sender.mainFrame && trusted(view, frame.url)) return view
}
ipcMain.on('flowx:bootstrap', event => {
  const view = sender(event)
  if (!view) { event.returnValue = null; return }
  const { role, path, label } = view
  event.returnValue = {
    origin: ctx.origin, version: app.getVersion(), role, path, label,
    commands: [...commands].filter(([, command]) => command.role === role).map(([name]) => name),
    plugins: role === 'workbench'
      ? clients.filter(client => client.enabled(label)).map(({ name, source }) => ({ name, source })) : [],
  }
})
ipcMain.on('flowx:paste-files', event => {
  event.returnValue = sender(event)?.role === 'workbench' ? JSON.parse(mac.pasteFiles()) : []
})
ipcMain.handle('flowx:command', (event, name, data) => {
  const view = sender(event)
  const command = commands.get(name)
  if (!view || view.role !== command?.role || !data || typeof data !== 'object') throw Error('Desktop command denied')
  if (ctx.quitting) return
  return command.handler(view, data)
})

function exit(code = 0) {
  if (ctx.quitting) return
  ctx.quitting = true
  events.emit('shutdown')
  Promise.resolve(ctx.stopHost?.()).finally(() => {
    if (ctx.relaunch) app.relaunch()
    app.exit(code)
  })
}
app.on('before-quit', event => {
  if (ctx.quitting) return
  if (ctx.installing) {
    ctx.quitting = true
    events.emit('shutdown')
    return
  }
  event.preventDefault()
  if (!ctx.deferExit?.()) exit()
})
app.on('activate', () => ctx.restore?.())
app.on('second-instance', () => ctx.restore?.())
app.on('window-all-closed', () => {})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => exit())

async function launch() {
  if (!app.requestSingleInstanceLock() || !mac.lock(join(directory, 'host.lock'))) return app.exit(0)
  await app.whenReady()
  if (dev) app.dock.setIcon(join(root, 'icons/icon.png'))
  // Native plugins register first. Only the managed host receives their private pipes.
  for (const plugin of [windows, tapd, pages, decorations, updates, openWith, speech, welcome, agentBrowser, tray]) plugin(ctx)
  // Start the sandboxed renderer while the host loads. Keep it hidden and
  // blank until the trusted origin and all permission handlers are installed.
  const host = startHost(ctx)
  ctx.prepareMain(1320, 860)
  const { origin, key } = await host
  if (ctx.quitting) return
  ctx.origin = origin
  configureLocalSession(session.defaultSession, origin, key)
  // Long-lived event streams in multiple windows can exhaust Chromium's
  // per-origin HTTP/1.1 pool. Reuse a memory-only session once its window closes.
  const extraSessions = []
  ctx.extraWindowSession = () => {
    const busy = new Set(Array.from(ctx.windows.values(), win => win.webContents.session))
    const available = extraSessions.find(local => !busy.has(local))
    if (available) return available
    const local = session.fromPartition('flowx-workbench-' + extraSessions.length)
    configureLocalSession(local, origin, key)
    extraSessions.push(local)
    return local
  }
  ctx.open('main', null, 1320, 860)
  events.emit('ready')
}

function configureLocalSession(local, origin, key) {
  local.setPermissionRequestHandler((web, permission, allow, details) => {
    const view = views.get(web?.id)
    if (!details.isMainFrame || !trusted(view, details.requestingUrl)) return allow(false)
    if (permission === 'clipboard-sanitized-write') return allow(view.role === 'workbench')
    allow(permission === 'media' && details.mediaTypes?.every(type => type === 'audio'))
  })
  local.webRequest.onBeforeSendHeaders({ urls: [origin + '/api/device-link*', origin + '/api/agent/desktop-browser'] }, (info, done) => {
    const headers = info.requestHeaders
    const view = views.get(info.webContentsId)
    const header = Object.keys(headers).find(name => name.toLowerCase() === 'x-flowx-desktop')
    if (header) {
      const local = view && info.frame && info.frame === view.win.webContents.mainFrame && trusted(view, info.frame.url) && new URL(info.url).origin === origin
      const path = new URL(info.url).pathname
      const permitted = path === '/api/device-link/devices' || (view?.role === 'workbench' &&
        (path === '/api/device-link' || path === '/api/agent/desktop-browser'))
      if (headers[header] === 'managed' && local && permitted) headers[header] = key
      else delete headers[header]
    }
    done({ requestHeaders: headers })
  })
}
export const ready = launch().then(() => ctx).catch(error => {
  console.error(error)
  if (!ctx.quitting) dialog.showErrorBox('Flowx 启动失败', error.message)
  exit(1)
})
