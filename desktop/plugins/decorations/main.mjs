import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { pieces, placement } from './placement.ts'

function trackHover(ctx, win) {
  let last
  function sync() {
    if (win.isDestroyed()) return
    const point = screen.getCursorScreenPoint()
    const { x, y, width, height } = win.getBounds()
    const inside = win.isVisible() && point.x >= x && point.x < x + width &&
      point.y >= y && point.y < y + height
    if (last === inside || win.webContents.isLoadingMainFrame()) return
    last = inside
    win.webContents.send('flowx:decoration-hover', inside)
  }
  ctx.mac.trackDecoration(win.getNativeWindowHandle(), sync)
  win.on('show', sync).on('hide', sync).on('move', sync).on('resize', sync)
  win.webContents.on('did-finish-load', () => { last = undefined; sync() })
}

export function decorations(ctx) {
  const active = new Map()
  ctx.command('dismiss', 'decoration', ({ win }) => {
    const owner = win.getParentWindow()
    const state = active.get(owner)
    if (state?.children.some(item => item.win === win)) ctx.notify(owner, 'flowx-decoration-close', state.name)
  })
  function clear(owner) {
    const state = active.get(owner)
    if (!state) return
    active.delete(owner)
    for (const event of state.events) owner.off(event, state.schedule)
    clearTimeout(state.timer)
    for (const { win } of state.children) if (!win.isDestroyed()) win.destroy()
  }
  ctx.events.on('reset', clear)
  ctx.events.on('shutdown', () => { for (const owner of active.keys()) clear(owner) })
  ctx.decorate = (owner, name) => {
    if (active.get(owner)?.name === name) return
    clear(owner)
    if (!name) return
    const parts = pieces(name)
    const state = { name, children: [], events: ['move', 'resize', 'show', 'hide', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen'] }
    active.set(owner, state)
    function layout() {
      state.timer = null
      if (!active.has(owner) || owner.isDestroyed()) return
      const rect = owner.getBounds()
      const area = screen.getDisplayMatching(rect).workArea
      const visible = owner.isVisible() && !owner.isFullScreen() && !owner.isMinimized()
      for (const { win, piece, ready } of state.children) {
        if (!ready || win.isDestroyed()) continue
        const bounds = visible && placement(piece, rect, area)
        if (!bounds) {
          if (win.isVisible()) win.hide()
          continue
        }
        const old = win.getBounds()
        if (Object.keys(bounds).some(key => old[key] !== bounds[key])) win.setBounds(bounds)
        if (!win.isVisible()) win.showInactive()
      }
    }
    // AppKit keeps child windows attached while dragging. Recompute the layout
    // at most once per frame when the owner crosses a display edge.
    state.schedule = () => { state.timer ??= setTimeout(layout, 16) }
    for (const event of state.events) owner.on(event, state.schedule)
    for (const piece of parts) {
      const path = '/api/festivals/decoration/' + piece
      const win = new BrowserWindow({
        parent: owner, width: 96, height: 96, show: false, focusable: false, acceptFirstMouse: true,
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
        frame: false, hasShadow: false, transparent: true, backgroundColor: '#00000000',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
          preload: join(ctx.root, 'decoration.cjs') },
      })
      const item = { win, piece, ready: false }
      state.children.push(item)
      ctx.bind(win, 'decoration', path)
      trackHover(ctx, win)
      win.once('ready-to-show', () => { item.ready = true; state.schedule() })
      win.loadURL(ctx.origin + path).catch(() => { if (!win.isDestroyed()) win.destroy() })
    }
  }
}
