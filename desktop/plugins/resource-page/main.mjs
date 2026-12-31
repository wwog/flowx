import { installEditMenu } from '../windows/edit-menu.mjs'
import { clipboard, ClipboardItem, session } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { validId, pageURL } from '../../src/policy.ts'

function find(web, query, backwards, initial) {
  if (typeof query !== 'string' || Buffer.byteLength(query) > 4096) throw Error('查找内容过长')
  if (!query) {
    web.stopFindInPage('clearSelection')
    return { found: false }
  }
  return new Promise(resolve => {
    const done = found => {
      clearTimeout(timer)
      web.off('found-in-page', onResult)
      resolve({ found })
    }
    const onResult = (_, result) => {
      if (result.requestId === id && result.finalUpdate) done(result.matches > 0)
    }
    const id = web.findInPage(query, { forward: !backwards, findNext: initial })
    const timer = setTimeout(() => done(false), 3000)
    web.on('found-in-page', onResult)
  })
}

export function configure(ctx, owner, tab) {
  const { id, web } = tab
  // Exclude the bootstrap document from Back / Forward.
  web.once('did-navigate', function first(_, url) {
    if (url === 'about:blank') web.once('did-navigate', first)
    else web.navigationHistory.clear()
  })
  tab.document = 0
  web.on('did-navigate', () => { tab.document++ })
  tab.logs = []
  tab.downloads = []
  web.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) tab.logs.length = 0
  })
  web.on('console-message', ({ level, message, lineNumber }) => {
    if (tab.privateInput || typeof message !== 'string') return
    tab.logs.push({ level, line: lineNumber, message: message.slice(0, 1000) })
    if (tab.logs.length > 80) tab.logs.shift()
  })
  // Each guest has its own session. Keep the native save dialog and never
  // accept a destination from a web page or the model.
  const download = (_, item, source) => {
    if (source !== web) return
    tab.transfers?.download(item)
    if (tab.privateInput) return
    const entry = { name: item.getFilename().slice(0, 200), status: 'pending' }
    tab.downloads.push(entry)
    if (tab.downloads.length > 20) tab.downloads.shift()
    item.once('done', (_, status) => { entry.status = status })
  }
  web.session.on('will-download', download)
  web.once('destroyed', () => tab.session.off('will-download', download))
  if (owner) installEditMenu(owner, web)
  web.on('before-input-event', (event, input) => {
    if (!owner || input.type !== 'keyDown' || !input.meta || input.alt || input.control || input.isComposing) return
    const key = input.key.toLowerCase()
    if (!['l', 'f', 'p', 'r', 'w', '[', ']', '=', '+', '-', '0'].includes(key)) return
    event.preventDefault()
    if (key === 'l' || key === 'f') owner.webContents.focus()
    ctx.notify(owner, 'flowx-page-shortcut', { id, key })
  })
  web.setWindowOpenHandler(({ url }) => {
    if (!ctx.blocked() && pageURL(url)) {
      if (tab?.onNewTab) tab.onNewTab(url)
      else web.loadURL(url).catch(() => {})
    }
    return { action: 'deny' }
  })
  for (const event of ['will-navigate', 'will-redirect']) web.on(event, event => {
    if (event.isMainFrame && !pageURL(event.url)) event.preventDefault()
  })
}

export function pages(ctx) {
  const tabs = new Map()
  const icon = readFileSync(join(ctx.root, 'src/resource-icon.js'), 'utf8')
  ctx.pageAction = (tab, action) => pageAction(tab, action, icon)
  ctx.resourceTab = (win, id) => tabs.get(win)?.get(id)
  function close(win, id) {
    const group = tabs.get(win)
    const tab = group?.get(id)
    if (!tab) return
    group.delete(id)
    if (!group.size) tabs.delete(win)
    if (tab.web && !tab.web.isDestroyed()) tab.web.close({ waitForBeforeUnload: false })
  }
  function clear(win) {
    for (const id of tabs.get(win)?.keys() || []) close(win, id)
  }
  ctx.events.on('reset', clear)
  ctx.events.on('shutdown', () => { for (const win of tabs.keys()) clear(win) })
  // The host DOM owns geometry and visibility. Only a workbench that reserved
  // a fresh partition may attach a blank guest, once, before any navigation.
  ctx.attachResourcePages = win => {
    const host = win.webContents
    host.on('will-attach-webview', (event, prefs, params) => {
      const tab = Array.from(tabs.get(win)?.values() || []).find(t => t.partition === params.partition)
      if (!tab || tab.attaching || tab.web || ctx.blocked() || params.src !== 'about:blank' ||
          params.preload || params.webpreferences || params.allowpopups || params.nodeintegration ||
          params.nodeintegrationinsubframes || params.disablewebsecurity || params.plugins ||
          params.blinkfeatures || params.disableblinkfeatures || params.useragent || params.httpreferrer) {
        event.preventDefault()
        return
      }
      tab.attaching = true
      // Route target=_blank through the main-process handler above. It always
      // denies window creation and only navigates this guest to a valid URL.
      params.allowpopups = ''
      delete prefs.preload
      Object.assign(prefs, {
        partition: tab.partition, disablePopups: false, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
        webviewTag: false, plugins: false, allowRunningInsecureContent: false, navigateOnDragDrop: false,
      })
    })
    host.on('did-attach-webview', (_, web) => {
      const group = tabs.get(win)
      const tab = Array.from(group?.values() || []).find(t => t.session === web.session)
      if (!tab?.attaching || tab.web || web.hostWebContents !== host || ctx.blocked()) {
        web.close({ waitForBeforeUnload: false })
        return
      }
      tab.attaching = false
      tab.web = web
      web.once('destroyed', () => {
        if (tabs.get(win)?.get(tab.id) === tab) close(win, tab.id)
      })
      configure(ctx, win, tab)
    })
  }
  ctx.command('resource_page', 'workbench', async ({ win }, { id, action }) => {
    if (!validId(id) || (ctx.blocked() && action.type !== 'close')) throw Error('无法访问此窗口')
    if (action.type === 'close') return close(win, id)
    if (action.type === 'prepare') {
      if (!tabs.has(win)) tabs.set(win, new Map())
      const group = tabs.get(win)
      if (group.has(id)) throw Error('网页标签已存在')
      const tab = isolatedTab(id)
      group.set(id, tab)
      return { partition: tab.partition }
    }
    return ctx.pageAction(tabs.get(win)?.get(id), action)
  })
}

export function isolatedTab(id) {
  const partition = 'flowx-page-' + randomUUID()
  const isolated = session.fromPartition(partition, { cache: false })
  isolated.setPermissionRequestHandler((_web, _permission, allow) => allow(false))
  isolated.setPermissionCheckHandler(() => false)
  return { id, session: isolated, partition }
}

export function pageState(tab) {
  const { web } = tab
  const history = web.navigationHistory
  return { url: web.getURL(), title: web.getTitle(), back: history.canGoBack(), forward: history.canGoForward(),
    loading: web.isLoading(), document: tab.document }
}

async function pageAction(tab, action, icon) {
  const web = tab?.web
  if (!web || web.isDestroyed()) throw Error('网页尚未连接')
  const history = web.navigationHistory
  switch (action.type) {
    case 'navigate':
      if (!pageURL(action.url)) throw Error('请输入 HTTP 或 HTTPS 地址')
      web.loadURL(action.url).catch(() => {})
      break
    case 'zoom':
      if (!Number.isFinite(action.zoom) || action.zoom <= 0) throw Error('缩放比例无效')
      web.setZoomFactor(action.zoom)
      return
    case 'back': if (history.canGoBack()) history.goBack(); break
    case 'forward': if (history.canGoForward()) history.goForward(); break
    case 'reload': web.reload(); break
    case 'stop': web.stop(); break
    case 'favicon': {
      const result = await web.executeJavaScriptInIsolatedWorld(1234, [{ code: '(' + icon + ')()' }])
      return result ? JSON.parse(result) : null
    }
    case 'find': return find(web, action.query, action.backwards, !!action.initial)
    case 'screenshot': {
      const image = await web.capturePage().catch(() => null)
      if (web.isDestroyed() || !image || image.isEmpty()) return false
      const scaleFactor = Math.max(...image.getScaleFactors())
      const png = new Blob([image.toPNG({ scaleFactor })], { type: 'image/png' })
      return clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => true, () => false)
    }
    case 'print': return web.print({})
    case 'state': break
    default: throw Error('Unsupported page command')
  }
  return pageState(tab)
}
