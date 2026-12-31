import { app, BrowserWindow, Menu, nativeImage, screen, Tray } from 'electron'
import { join } from 'node:path'

export function tray(ctx) {
  let panel, icon
  const hide = () => {
    if (!panel || panel.isDestroyed()) return
    ctx.notify(panel, 'flowx-panel-close', false)
    panel.hide()
  }
  const show = () => {
    if (panel.isVisible()) return hide()
    const rect = icon.getBounds()
    const { workArea } = screen.getDisplayMatching(rect)
    const left = Math.round(rect.x + rect.width / 2 - 166)
    panel.setPosition(Math.max(workArea.x + 6, Math.min(left, workArea.x + workArea.width - 338)),
      Math.round(Math.max(rect.y + rect.height, workArea.y) + 6))
    panel.show()
    panel.focus()
    ctx.notify(panel, 'flowx-panel-open', true)
  }
  ctx.command('status_action', 'status', (_, { action }) => {
    const { type, workflows, running, waiting, interrupted, height, id } = action
    switch (type) {
      case 'hide': return hide()
      case 'openDeviceLink':
      case 'openInterrupted':
        hide()
        ctx.restore()
        if (type === 'openInterrupted') ctx.notify(ctx.windows.get('main'), 'flowx-open-interrupted', true)
        else if (typeof id === 'string') ctx.notify(ctx.windows.get('main'), 'flowx-open-device-link', id)
        return
      case 'resize':
        if (Number.isInteger(height)) panel.setSize(332, Math.max(128, Math.min(316, height)))
        return
      case 'offline':
        icon.setTitle(' 离线')
        icon.setToolTip('Flowx · 暂时无法连接主机')
        return
      case 'status':
        if (![workflows, running, waiting, interrupted].every(n => Number.isSafeInteger(n) && n >= 0)) return
        icon.setTitle(running ? ' ' + running + ' 运行中' : '')
        icon.setToolTip(`Flowx · ${workflows} 条工作流 · ${running} 运行中 · ${waiting} 等待中 · ${interrupted} 已中断`)
    }
  })
  ctx.events.once('ready', () => {
    const bird = nativeImage.createFromPath(join(ctx.root, 'icons/trayTemplate.png')).resize({ width: 22, height: 22 })
    bird.setTemplateImage(true)
    icon = new Tray(bird)
    icon.setToolTip('Flowx')
    panel = new BrowserWindow({
      title: 'Flowx 状态', width: 332, height: 128, frame: false, transparent: true,
      show: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: true, acceptFirstMouse: true,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      vibrancy: 'popover', visualEffectState: 'active', backgroundColor: '#00000000',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
        preload: join(ctx.root, 'status-preload.cjs'), backgroundThrottling: false },
    })
    panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    ctx.mac.roundPanel(panel.getNativeWindowHandle())
    panel.on('blur', hide)
    panel.on('close', e => { if (!ctx.quitting) { e.preventDefault(); hide() } })
    ctx.bind(panel, 'status', '/flowx/status')
    panel.loadURL(ctx.origin + '/flowx/status').catch(error => console.warn(error.message))
    const menu = Menu.buildFromTemplate([
      { label: '打开 Flowx', click: ctx.restore },
      { label: '检查更新…', click() { ctx.restore(); ctx.notify(ctx.windows.get('main'), 'flowx-check-update') } },
      { type: 'separator' },
      { label: '退出 Flowx', click: () => app.quit() },
    ])
    ctx.tray = { icon, panel, menu }
    icon.setIgnoreDoubleClickEvents(true)
    icon.on('click', show)
    icon.on('right-click', () => { hide(); icon.popUpContextMenu(menu) })
    ctx.events.once('shutdown', () => icon.destroy())
  })
}
