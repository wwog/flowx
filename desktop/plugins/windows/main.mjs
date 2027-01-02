import { installEditMenu } from './edit-menu.mjs'
import { app, BrowserWindow, Menu, screen, shell } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validId, validSize, reachable, externalLink } from '../../src/policy.ts'

function frames(ctx) {
  const path = join(ctx.directory, 'window-state.json')
  const cache = new Map()
  try {
    for (const [label, frame] of Object.entries(JSON.parse(readFileSync(path, 'utf8')))) {
      if (validId(label) && validSize(frame?.size?.width, frame?.size?.height)) cache.set(label, frame)
    }
  } catch {}
  let timer
  function flush() {
    clearTimeout(timer)
    timer = undefined
    try {
      writeFileSync(path + '.tmp', JSON.stringify(Object.fromEntries(cache)))
      renameSync(path + '.tmp', path)
    } catch (error) { console.warn('Window state', error.message) }
  }
  ctx.events.on('shutdown', flush)
  return {
    restore(label, width, height) {
      const frame = cache.get(label)
      const rect = { ...frame?.position, ...(frame?.size || { width, height }) }
      if (screen.getAllDisplays().some(display => reachable(rect, display.workArea))) return rect
      const area = screen.getPrimaryDisplay().workArea
      return { width: Math.min(rect.width, area.width), height: Math.min(rect.height, area.height), center: true }
    },
    watch(win, label) {
      const remember = () => {
        if (win.isDestroyed() || win.isMinimized() || win.isFullScreen() || win.isMaximized()) return
        const { x, y, width, height } = win.getBounds()
        if (!validSize(width, height)) return
        cache.set(label, { position: { x, y }, size: { width, height } })
        timer ??= setTimeout(flush, 80)
      }
      win.on('move', remember).on('resize', remember).on('close', () => { remember(); flush() })
    },
  }
}

export function windows(ctx) {
  const state = frames(ctx)
  const cn = app.getLocale().startsWith('zh')
  const menu = (role, label) => cn ? { role, label } : { role }
  const separator = { type: 'separator' }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Flowx', submenu: [
      menu('about', '关于 Flowx'), separator, menu('services', '服务'), separator,
      menu('hide', '隐藏 Flowx'), menu('hideOthers', '隐藏其他应用'), menu('unhide', '显示全部'),
      separator, menu('quit', '退出 Flowx'),
    ] },
    { label: cn ? '文件' : 'File', submenu: [menu('close', '关闭窗口')] },
    { label: cn ? '编辑' : 'Edit', submenu: [
      menu('undo', '撤销'), menu('redo', '重做'), separator,
      menu('cut', '剪切'), menu('copy', '复制'), menu('paste', '粘贴'), menu('pasteAndMatchStyle', '粘贴并匹配样式'),
      menu('delete', '删除'), menu('selectAll', '全选'), separator, menu('startSpeaking', '开始朗读'), menu('stopSpeaking', '停止朗读'),
    ] },
    { label: cn ? '显示' : 'View', submenu: [
      ...(ctx.dev ? [menu('reload', '重新加载'), menu('toggleDevTools', '切换开发者工具'), separator] : []),
      menu('togglefullscreen', '切换全屏'),
    ] },
    { role: 'windowMenu', label: cn ? '窗口' : 'Window', submenu: [
      menu('minimize', '最小化'), menu('zoom', '缩放'), separator, menu('front', '全部置于顶层'),
    ] },
  ]))
  const focus = win => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  ctx.restore = () => focus(ctx.windows.get('main'))
  function createWindow(label, width, height) {
    return new BrowserWindow({
      ...state.restore(label, width, height), minWidth: 360, minHeight: 300,
      title: 'Flowx', titleBarStyle: 'hidden', trafficLightPosition: { x: 13, y: 15 }, show: false,
      backgroundColor: '#04060d', webPreferences: {
        sandbox: true, nodeIntegration: false, contextIsolation: true,
        ...label !== 'main' && { session: ctx.extraWindowSession() },
        preload: join(ctx.root, 'desktop-preload.cjs'), backgroundThrottling: false,
        webviewTag: !!ctx.attachResourcePages,
      },
    })
  }
  let prepared
  ctx.prepareMain = (width, height) => { prepared = createWindow('main', width, height) }
  ctx.open = (label, page, width = 1040, height = 760) => {
    if (!validId(label) || (page != null && !validId(page, true)) || !validSize(width, height)) throw Error('Invalid window')
    if (ctx.windows.has(label)) return focus(ctx.windows.get(label))
    const url = new URL(ctx.origin)
    if (page) url.searchParams.set('page', page)
    const win = label === 'main' && prepared && !prepared.isDestroyed() ? prepared : createWindow(label, width, height)
    if (label === 'main') prepared = undefined
    ctx.windows.set(label, win)
    ctx.bind(win, 'workbench', '/', label)
    ctx.attachResourcePages?.(win)
    installEditMenu(win)
    state.watch(win, label)
    win.on('page-title-updated', e => e.preventDefault())
    win.on('close', e => {
      if (ctx.quitting) return
      if (ctx.blocked() || label === 'main') e.preventDefault()
      if (!ctx.blocked() && label === 'main') win.minimize()
    })
    win.on('closed', () => ctx.windows.delete(label))
    const fallback = setTimeout(() => {
      if (!win.isDestroyed() && !win.isVisible() && !win.isMinimized()) focus(win)
    }, 5000)
    win.once('show', () => clearTimeout(fallback))
    win.webContents.on('did-start-navigation', info => {
      if (info.isMainFrame && !info.isSameDocument) ctx.events.emit('reset', win)
    })
    win.on('closed', () => ctx.events.emit('reset', win))
    win.loadURL(url.href).catch(error => { if (!win.isDestroyed()) console.error(error.message) })
  }
  ctx.command('window_action', 'workbench', ({ win }, { action }) => {
    const { type, label, width, height } = action
    if (type === 'firstFrame') {
      if (!win.isVisible() && !win.isMinimized()) focus(win)
      return
    }
    if (ctx.blocked()) throw Error('Flowx is updating')
    if (type === 'open') return ctx.open(label, action.page, width, height)
    const target = label == null ? win : ctx.windows.get(label)
    if (!target) throw Error('Unknown window')
    switch (type) {
      case 'setDecoration': return ctx.decorate(win, action.view)
      case 'restart': return ctx.restart()
      case 'openExternal':
        if (!externalLink(ctx.origin, action.url)) throw Error('Unsupported link')
        return shell.openExternal(action.url)
      case 'resize':
        if (!validSize(width, height)) throw Error('Invalid window size')
        return target.setSize(width, height)
      case 'focus': return focus(target)
      case 'minimize': return target.minimize()
      case 'toggleMaximize': return target.isMaximized() ? target.unmaximize() : target.maximize()
      case 'close': return target.close()
      case 'startDragging': return ctx.mac.drag(win.getNativeWindowHandle())
      default: throw Error('Unsupported window command')
    }
  })
}
