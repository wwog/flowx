// Runs in a real Electron main process. This entry is never bundled in Flowx.app.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { join } from 'node:path'
import { screen } from 'electron'
import { placement } from '../../desktop/plugins/decorations/placement.ts'
import { exercisePage } from './resource-page.mjs'
import { ready } from '../../desktop/main.mjs'

async function until(fn, message) {
  for (let tries = 0; tries < 120; tries++) {
    if (await fn()) return
    await sleep(80)
  }
  throw Error(message)
}
async function exercise(ctx) {
  const db = new DatabaseSync(':memory:')
  assert.equal(db.prepare('SELECT 42 AS value').get().value, 42)
  console.log('Runtime', process.versions.electron, process.versions.node, db.prepare('SELECT sqlite_version() AS v').get().v)
  db.close()
  const win = ctx.windows.get('main')
  const { icon, panel, menu } = ctx.tray
  const read = (win, source) => win.webContents.executeJavaScript(source)
  const call = (name, data) => read(win, 'window.__FLOWX_NATIVE__.invoke(' + JSON.stringify(name) + ',' + JSON.stringify(data) + ')')
  await until(() => win.isVisible() && !win.webContents.isLoading(), 'First frame')
  const names = await read(win, '__FLOWX_DESKTOP__.plugins.map(p => p.name)')
  assert.deepEqual(names, ['ui-update', 'ui-open-with', 'ui-welcome', 'ui-browser'])
  assert.equal(await read(win, 'typeof window.require'), 'undefined')
  assert.equal(await read(win, 'typeof window.process'), 'undefined')
  await assert.rejects(call('status_action', { action: { type: 'hide' } }))
  await read(win, '__FLOWX_DESKTOP__.pairedDevices()')
  const catalog = await (await fetch(ctx.origin + '/api/apps')).json()
  const tapd = catalog.find(entry => entry.id === 'tapd')
  assert.ok(tapd?.qr && tapd.token, 'Managed desktop must offer the private TAPD channel')
  assert.equal((await call('update_action', { action: 'status' })).manual, true)
  // Exercise real macOS voices without playing test phrases through the speakers.
  const muted = win.webContents.audioMuted
  win.webContents.audioMuted = true
  try {
    assert.deepEqual(await read(win, `(async () => {
      const controller = new AbortController()
      const events = []
      const speak = __FLOWX_DESKTOP__.speak
      events.push(await speak('你好', 'zh-CN', controller.signal, () => events.push('start')))
      events.push(await speak('Stop reading this response.', 'en-US', controller.signal, () => {
        events.push('cancel')
        controller.abort()
      }))
      return events
    })()`), ['start', true, 'cancel', false])
  } finally { win.webContents.audioMuted = muted }
  console.log('Local speech start, completion and cancellation OK')
  const saved = ctx.mac.writeCookies(JSON.stringify([{name:'test', value:'fixture', domain:'.tapd.cn', path:'/', secure:true, httpOnly:true, sameSite:'lax'}]))
  const [cookie] = JSON.parse(ctx.mac.readCookies(saved))
  assert.ok(cookie.secure && cookie.httpOnly && cookie.name === 'test' && cookie.value === 'fixture')
  console.log('Origin restrictions, device request, TAPD property list OK')

  const action = action => call('window_action', { action })
  // Reserve space for the ornament on smaller displays before previewing it.
  win.setSize(760, 520)
  win.center()
  await action({ type: 'open', label: 'extra', page: 'settings', width: 640, height: 480 })
  const extra = ctx.windows.get('extra')
  await until(() => extra.isVisible() && !extra.webContents.isLoadingMainFrame(), 'second window')
  assert.equal(await read(extra, '__FLOWX_DESKTOP__.page'), 'settings')
  assert.deepEqual(await read(extra, '__FLOWX_DESKTOP__.plugins.map(p => p.name)'), ['ui-update','ui-open-with','ui-browser'])
  await until(() => read(extra, '!!document.querySelector(".fx-settings .fx-pref-row strong")'), 'appearance settings')
  assert.deepEqual(await read(extra, `['.fx-settings h1', '.fx-settings h2', '.fx-pref-row strong', '.fx-settings p']
    .map(selector => getComputedStyle(document.querySelector(selector)).fontWeight)`), ['500', '500', '500', '400'])
  extra.focus()
  extra.webContents.focus()
  await until(() => read(extra, 'document.hasFocus()'), 'foreground settings window')
  await read(extra, 'document.querySelector("[data-section=debug]").click()')
  await until(() => read(extra, 'document.querySelector(".fx-debug .fx-mono")?.textContent === location.origin'), 'debug URL')
  await until(() => read(extra, '!!document.querySelector("[data-nav=device-link]")'), 'device link navigation')
  assert.ok(await read(extra, `(() => {
    const label = document.querySelector('[data-nav=device-link] .fx-nav-item-label')
    return label.clientWidth > 0 && label.scrollWidth <= label.clientWidth
  })()`), 'pairing tab fits the navigation')
  await read(extra, 'document.querySelector("[data-nav=device-link]").click()')
  await until(() => read(extra, '!!document.querySelector(".fx-link .fx-dropdown:enabled")'), 'pairing lifetime')
  assert.ok(await read(extra, `(async () => {
    const page = document.querySelector('.fx-link')
    if (page.textContent.includes(location.origin)) return false
    const duration = page.querySelector('.fx-dropdown')
    page.scrollTop = 48
    const scroll = page.scrollTop
    const top = duration.getBoundingClientRect().top
    duration.click()
    document.querySelectorAll('.fx-dropdown-list [role=option]')[1].click()
    for (let i = 0; i < 16; i++) {
      await new Promise(requestAnimationFrame)
      if (!duration.isConnected || page.scrollTop !== scroll || duration.getBoundingClientRect().top !== top) return false
    }
    return scroll > 0 && duration.value === '24' && (await __FLOWX_DESKTOP__.deviceLink()).durationHours === 24
  })()`), 'pairing settings retain scroll and layout while saving')
  console.log('Debug URL and pairing settings layout OK')
  // Simulate two prompt groups merging without submitting work to a provider.
  const positions = await read(extra, `(async () => {
    const fetchOriginal = window.fetch
    const kernel = window.__FLOWX_CLIENT__
    const source = kernel.EventSource
    const events = new EventTarget()
    events.close = () => {}
    kernel.EventSource = class {
      constructor(url) {
        return url === '/api/agent/events' ? events : new (source ?? EventSource)(url)
      }
    }
    let changed = false
    window.fetch = (path, init) => {
      if (path === '/api/agent/tasks/center') return Promise.resolve(Response.json({ goals: [], chats: [], dispatches: [] }))
      if (path !== '/api/agent/tasks/workflows') return fetchOriginal(path, init)
      const tasks = Array.from({ length: 20 }, (_, i) => ({
        turn: String(i), chat: String(i), project: '', title: 'Workflow ' + i, created: 1, runId: 'test', callIndex: 2,
        status: i < 2 ? 'running' : 'completed', waiting: i === 0 && !changed ? 'approval' : i < 2 ? 'input' : null,
      }))
      return Promise.resolve(Response.json({ tasks, projects: [] }))
    }
    try {
      const frame = () => new Promise(requestAnimationFrame)
      document.querySelector('[data-nav=tasks]').click()
      const selector = '.ag-center-pages button:last-child'
      for (let i = 0; i < 60 && !document.querySelector(selector); i++) await frame()
      const tab = document.querySelector(selector)
      tab.click()
      for (let i = 0; i < 60 && !document.querySelector('.ag-workflow-tasks .ag-task'); i++) await frame()
      const pane = document.querySelector('.ag-workflow-tasks')
      const row = pane.querySelectorAll('.ag-task')[6]
      pane.scrollTop = row.getBoundingClientRect().top - pane.getBoundingClientRect().top - 4
      const sample = () => [row.getBoundingClientRect().top, pane.clientWidth, pane.scrollWidth, row.isConnected]
      const samples = [sample()]
      tab.click()
      changed = true
      events.dispatchEvent(new MessageEvent('refresh', { data: '{}' }))
      for (let i = 0; i < 12; i++) {
        await frame()
        samples.push(sample())
        if (i >= 3 && !pane.querySelector('.approval')) break
      }
      return { samples, refreshed: !pane.querySelector('.approval'), scroll: pane.scrollTop }
    } finally { window.fetch = fetchOriginal; kernel.EventSource = source }
  })()`)
  assert.ok(positions.refreshed && positions.scroll > 0)
  for (const [top, width, content, connected] of positions.samples) {
    assert.ok(connected && Math.abs(top - positions.samples[0][0]) < 1 && content <= width)
  }
  console.log('Workflow dispatch stays anchored during prompt updates OK')
  // Chromium requests permission before consuming the data. Cancel at that
  // point so the test never replaces the user's clipboard.
  const canCopy = await extra.webContents.executeJavaScript(`(() => {
    const cancel = new Error('cancel test copy')
    const data = Promise.reject(cancel)
    data.catch(() => {})
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': data })])
      .then(() => false, error => error === cancel)
  })()`, true)
  assert.equal(canCopy, true, 'workbench clipboard write permission')
  await action({ type: 'resize', label: 'extra', width: 700, height: 500 })
  assert.deepEqual(extra.getSize(), [700,500])
  await action({ type: 'close', label: 'extra' })
  await until(() => extra.isDestroyed(), 'close second window')
  console.log('Independent windows and startup plugin injection OK')

  // Hold the reported pointer still during the delayed hover check, even
  // if someone is using the mouse on this Mac. Do not move the system cursor.
  const cursor = screen.getCursorScreenPoint
  try {
    await exerciseDecoration(win, read, ctx)
  } finally {
    screen.getCursorScreenPoint = cursor
  }

  await exercisePage(win, read, until)
  const path = join(ctx.workspace, 'package.json')
  const targets = await call('file_action', { action: { type: 'targets' }, path })
  const icons = new Map(targets.map(item => [item.id, item.icon]))
  for (const target of targets) {
    assert.equal(target.app, undefined)
    assert.match(target.icon, /^data:image\/png;base64,iVBOR/)
    assert.ok(target.icon.length < 64 * 1024)
  }
  const terminal = icons.get('com.apple.Terminal')
  assert.ok(terminal && icons.get('systemDefault'))
  assert.notEqual(terminal, icons.get('systemDefault'))
  if (icons.has('com.microsoft.VSCode')) assert.notEqual(icons.get('com.microsoft.VSCode'), terminal)
  await read(win, `__FLOWX_CLIENT__.get('resourceBrowser').open({path:${JSON.stringify(path)}}, ${JSON.stringify(ctx.workspace)})`)
  await until(() => read(win, `!!document.querySelector('.rb-open img')?.naturalWidth`), 'primary icon')
  await read(win, `document.querySelector('.rb-open button:last-child').click()`)
  const images = await read(win, `(async () => {
    const images = [...document.querySelectorAll('.rb-apps img')]
    await Promise.all(images.map(image => image.decode()))
    return images.map(image => image.src)
  })()`)
  assert.deepEqual(images, targets.map(target => target.icon))
  console.log('Open-with application icons OK')

  await until(async () => (await read(panel, 'document.body?.innerText || ""')).includes('主机在线'), 'tray SSE')
  assert.equal(await read(panel, 'typeof window.__FLOWX_DESKTOP__'), 'undefined')
  icon.emit('click')
  await until(() => panel.isVisible() && read(panel, 'window.__flowxPanelOpen'), 'tray open')
  assert.equal(await read(panel, 'getComputedStyle(document.querySelector(".glass")).borderRadius'), '18px')
  assert.equal(await read(panel, 'getComputedStyle(document.body).backgroundColor'), 'rgba(0, 0, 0, 0)')
  assert.equal(panel.getSize()[0], 332)
  await until(() => read(panel, 'document.getAnimations().every(a => a.playState !== "running")'), 'tray animation')
  const image = await panel.webContents.capturePage()
  const pixels = image.toBitmap()
  const { width, height } = image.getSize()
  assert.ok(width && height)
  assert.equal(pixels[3], 0, 'panel corner must remain transparent')
  assert.ok(pixels[4 * (Math.floor(height / 2) * width + Math.floor(width / 2)) + 3] > 0)
  let rightMenu
  icon.popUpContextMenu = candidate => { rightMenu = candidate }
  icon.emit('right-click')
  assert.equal(rightMenu, menu)
  assert.deepEqual(menu.items.filter(item => item.type !== 'separator').map(item => item.label), ['打开 Flowx', '检查更新…', '退出 Flowx'])
  assert.ok(!panel.isVisible())
  await action({ type:'close' })
  await until(() => win.isMinimized(), 'main window close minimizes')
  menu.items[0].click()
  await until(() => !win.isMinimized() && win.isVisible(), 'restore via tray')
  console.log('Status stream, glass, tray handlers, minimize and restore OK')
}
async function exerciseDecoration(win, read, ctx) {
  // Move a real decoration under the stationary pointer. The main window
  // stays key and neither entering nor leaving requires a button press.
  win.focus()
  await until(() => win.isFocused(), 'main window focus')
  const preview = await fetch(ctx.origin + '/api/festivals/preview', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'new-year' }),
  })
  assert.ok(preview.ok)
  await until(() => read(win, 'document.documentElement.dataset.festival === "new-year"'), 'festival preview')
  const child = () => win.getChildWindows().find(w => w.webContents.getURL().endsWith('/decoration/new-year'))
  await until(() => child() && !child().webContents.isLoadingMainFrame(), 'decoration document')
  const ornament = child()
  // During New Year the preview can reuse an already visible window whose
  // placement is still scheduled for the next frame.
  await until(() => {
    const rect = win.getBounds()
    const expected = placement('new-year', rect, screen.getDisplayMatching(rect).workArea)
    const bounds = ornament.getBounds()
    return ornament.isVisible() && expected && Object.keys(expected).every(k => bounds[k] === expected[k])
  }, 'initial decoration layout')
  const hover = () => read(ornament, 'document.documentElement.dataset.hover')
  const buttonStyle = () => read(ornament, 'getComputedStyle(document.querySelector("button")).pointerEvents')
  const { workArea } = screen.getDisplayMatching(win.getBounds())
  const point = { x: workArea.x + 180, y: workArea.y + 120 }
  screen.getCursorScreenPoint = () => point
  const away = point.x < workArea.x + workArea.width / 2 ? workArea.x + workArea.width - 150 : workArea.x + 10
  const y = Math.max(workArea.y, point.y - 32)
  const position = x => ornament.setBounds({ x, y, width: 128, height: 68 })
  position(away)
  ornament.showInactive()
  await until(async () => await hover() === 'false', 'idle decoration')
  assert.equal(await buttonStyle(), 'none')
  position(point.x - 70)
  await until(async () => await hover() === 'true', 'hover without activation')
  assert.equal(await buttonStyle(), 'auto')
  assert.ok(win.isFocused() && !ornament.isFocused())
  await sleep(240)
  assert.equal(await hover(), 'true', JSON.stringify({ point, cursor: screen.getCursorScreenPoint(), bounds: ornament.getBounds() }))
  assert.ok(win.isFocused() && !ornament.isFocused())
  assert.equal(await read(ornament, 'getComputedStyle(document.querySelector("button"), "::after").opacity'), '1')
  position(away)
  await until(async () => await hover() === 'false', 'leave without activation')
  assert.equal(await buttonStyle(), 'none')
  // Exercise the actual close target in the non-key child, including the
  // isolated preload, parent notification and persisted festival preference.
  position(point.x - 70)
  await until(async () => await hover() === 'true', 'second hover')
  const center = await read(ornament, `(() => {
    const b = document.querySelector('button').getBoundingClientRect()
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
  })()`)
  for (const type of ['mouseDown', 'mouseUp']) {
    ornament.webContents.sendInputEvent({ ...center, type, button: 'left', clickCount: 1 })
  }
  await until(() => ornament.isDestroyed(), 'first click should dismiss decoration')
  assert.ok(win.isFocused())
  assert.equal(await read(win, 'document.documentElement.dataset.festival'), 'new-year')
  const preference = ctx.origin + '/flowx/storage/flowx-festivals?key=hiddenDecoration.new-year'
  assert.ok((await (await fetch(preference)).json()).value)
  assert.ok((await fetch(preference, { method: 'DELETE' })).ok)
  await until(() => child()?.isVisible(), 'restore decoration')
  assert.ok(win.isFocused() && !child().isFocused())
  console.log('Decoration hover, hint, leave, single click, persistence, restore and focus OK')
}

ready.then(async ctx => {
  if (!ctx) return
  const timeout = setTimeout(() => { console.error('Smoke timeout'); ctx.exit(1) }, 45000)
  try {
    await exercise(ctx)
    ctx.exit()
  } catch (error) {
    console.error(error)
    ctx.exit(1)
  } finally { clearTimeout(timeout) }
})
