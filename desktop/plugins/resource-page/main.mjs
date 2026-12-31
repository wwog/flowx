import { installEditMenu } from '../windows/edit-menu.mjs'
import { clipboard, ClipboardItem, session, WebContentsView } from 'electron'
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

function layout(win, view, { x, y, width, height, zoom }) {
  if (![x, y, width, height, zoom].every(Number.isFinite) || zoom <= 0) throw Error('缩放比例无效')
  const [w, h] = win.getContentSize()
  x = Math.max(0, Math.min(w, Math.round(x)))
  y = Math.max(0, Math.min(h, Math.round(y)))
  width = Math.max(0, Math.min(w - x, Math.round(width)))
  height = Math.max(0, Math.min(h - y, Math.round(height)))
  if (!width || !height) return view.setVisible(false)
  view.setBounds({ x, y, width, height })
  view.webContents.setZoomFactor(zoom)
  view.setVisible(true)
}

function create(ctx, owner, id) {
  const partition = session.fromPartition('flowx-page-' + randomUUID(), { cache: false })
  partition.setPermissionRequestHandler((_web, _permission, allow) => allow(false))
  partition.setPermissionCheckHandler(() => false)
  const view = new WebContentsView({ webPreferences: {
    session: partition, nodeIntegration: false, sandbox: true, contextIsolation: true,
    navigateOnDragDrop: false,
  } })
  const web = view.webContents
  installEditMenu(owner, web)
  web.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.meta || input.alt || input.control || input.isComposing) return
    const key = input.key.toLowerCase()
    if (!['l', 'f', 'p', 'r', 'w', '[', ']', '=', '+', '-', '0'].includes(key)) return
    event.preventDefault()
    if (key === 'l' || key === 'f') owner.webContents.focus()
    ctx.notify(owner, 'flowx-page-shortcut', { id, key })
  })
  web.setWindowOpenHandler(({ url }) => {
    if (pageURL(url)) web.loadURL(url).catch(() => {})
    return { action: 'deny' }
  })
  for (const event of ['will-navigate', 'will-redirect']) web.on(event, event => {
    if (event.isMainFrame && !pageURL(event.url)) event.preventDefault()
  })
  view.setVisible(false)
  owner.contentView.addChildView(view)
  return view
}

export function pages(ctx) {
  const tabs = new Map()
  const icon = readFileSync(join(ctx.root, 'src/resource-icon.js'), 'utf8')
  function close(win, id) {
    const group = tabs.get(win)
    const view = group?.get(id)
    if (!view) return
    group.delete(id)
    if (!group.size) tabs.delete(win)
    if (!win.isDestroyed()) win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }
  function clear(win) {
    for (const id of tabs.get(win)?.keys() || []) close(win, id)
  }
  ctx.events.on('reset', clear)
  ctx.events.on('shutdown', () => { for (const win of tabs.keys()) clear(win) })
  ctx.events.on('blocked', () => {
    for (const group of tabs.values()) for (const view of group.values()) view.setVisible(false)
  })
  ctx.command('resource_page', 'workbench', async ({ win }, { id, action }) => {
    if (!validId(id) || (ctx.blocked() && !['close', 'hide'].includes(action.type))) throw Error('无法访问此窗口')
    if (action.type === 'close') return close(win, id)
    let view = tabs.get(win)?.get(id)
    if (action.type === 'navigate') {
      if (!pageURL(action.url)) throw Error('请输入 HTTP 或 HTTPS 地址')
      if (!view) {
        view = create(ctx, win, id)
        if (!tabs.has(win)) tabs.set(win, new Map())
        tabs.get(win).set(id, view)
      }
      view.webContents.loadURL(action.url).catch(() => {})
    }
    if (!view) return null
    const web = view.webContents
    const history = web.navigationHistory
    switch (action.type) {
      case 'layout': layout(win, view, action); break
      case 'hide': view.setVisible(false); break
      case 'back': if (history.canGoBack()) history.goBack(); break
      case 'forward': if (history.canGoForward()) history.goForward(); break
      case 'reload': web.reload(); break
      case 'stop': web.stop(); break
      case 'favicon': {
        const result = await web.executeJavaScriptInIsolatedWorld(1234, [{ code: '(' + icon + ')()' }])
        return result ? JSON.parse(result) : null
      }
      case 'find': return find(web, action.query, action.backwards, !!action.initial)
      case 'preview':
      case 'screenshot': {
        const preview = action.type === 'preview'
        if (preview && Number.isFinite(action.zoom) && action.zoom > 0 && web.getZoomFactor() !== action.zoom) {
          web.setZoomFactor(action.zoom)
        }
        // Closing a tab or hiding the native view can invalidate an in-flight capture.
        const image = await web.capturePage(undefined, { stayHidden: preview }).catch(() => null)
        if (web.isDestroyed() || !image || image.isEmpty()) return false
        const scaleFactor = Math.max(...image.getScaleFactors())
        if (preview) return image.toDataURL({ scaleFactor })
        const png = new Blob([image.toPNG({ scaleFactor })], { type: 'image/png' })
        if (!view.getVisible()) return false
        return clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => true, () => false)
      }
      case 'print': return web.print({})
      case 'navigate': case 'state': break
      default: throw Error('Unsupported page command')
    }
    return { url: web.getURL(), title: web.getTitle(), back: history.canGoBack(), forward: history.canGoForward(), loading: web.isLoading() }
  })
}
