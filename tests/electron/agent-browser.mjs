import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, dialog, webContents } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ready } from '../../desktop/main.mjs'

async function until(fn, label) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return
    await delay(50)
  }
  throw Error(label)
}

async function exercise(ctx, url) {
  const win = ctx.windows.get('main')
  const dom = script => win.webContents.executeJavaScript(script, true)
  const click = selector => dom('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const api = async (path, body) => {
    const response = await fetch(ctx.origin + '/api/agent' + path, !body ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-flowx-agent': '1' }, body: JSON.stringify(body),
    })
    const data = await response.json()
    assert.ok(response.ok, data.error?.message)
    return data
  }
  await until(() => win.isVisible() && !win.webContents.isLoadingMainFrame(), 'workbench')
  await until(() => dom('!!window.__FLOWX_CLIENT__?.get("agent.browser")'), 'bridge')
  await dom('document.querySelector(".fx-welcome[open] form button")?.click()')
  win.setSize(1240, 780)
  const browserClient = await dom('__FLOWX_CLIENT__.get("agent.browser").id')
  const turn = (text, chat) => api('/turns', { provider: 'browser-test', browserClient, text, chat })
  const { chat } = await turn(url)
  const history = () => api('/chats/' + chat)
  await dom('__FLOWX_CLIENT__.get("shell").navigate("agent", {chat:"' + chat + '"});true')
  const healthy = async () => {
    const last = (await history()).turns.at(-1)
    assert.notEqual(last.status, 'failed', last.error)
    return last
  }
  await until(async () => {
    await healthy()
    return dom('document.querySelector(".ag-browser-viewport img")?.naturalWidth > 0')
  }, 'inline preview')
  assert.equal(await dom('document.querySelector(".rb-panel").hidden'), true)
  assert.equal(await dom('document.querySelector(".ag-browser-viewport img").naturalWidth > 0'), true)
  // In an inactive workbench, Chromium can move DOM focus to a guest
  // without a focusout event on the composer.
  const otherWindow = new BrowserWindow({ width: 420, height: 340 })
  otherWindow.focus()
  await until(() => !win.isFocused(), 'switch to the other window')
  await dom(`(() => {
    const input = document.querySelector('.ag-box textarea')
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'work in progress')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.setSelectionRange(2, 5)
  })()`)
  await until(async () => {
    await healthy()
    return dom('!!document.querySelector(".ag-browser[data-mode=handoff] .ag-browser-control")')
  }, 'takeover offered')
  assert.equal(await dom('document.querySelector(".rb-panel").hidden'), true)
  assert.equal(await dom('document.querySelector(".rb-tabs [role=tab]").textContent'), 'Agent fixture')
  await until(() => dom('document.querySelector(".rb-tabs [role=tab] .rb-favicon")?.naturalWidth > 0'), 'background site icon')
  assert.match(await dom('document.querySelector(".ag-browser-copy").textContent'), /需要你操作|Needs your input/)
  assert.match(await dom('document.querySelector(".ag-browser-control").textContent'), /完成验证|Complete verification/)
  assert.equal(await dom('document.activeElement.matches(".ag-box textarea")'), true, 'background actions retain composer focus')
  assert.deepEqual(await dom('[document.activeElement.value,document.activeElement.selectionStart,document.activeElement.selectionEnd]'),
    ['work in progress', 2, 5])
  otherWindow.destroy()
  win.focus()
  await click('.ag-browser-control')
  await until(() => dom('!!document.querySelector(".rb-panel:not([hidden]) .rb-agent-paused")'), 'takeover')
  assert.equal(await dom('document.querySelector(".ag-browser-viewport img")'), null)
  const guest = webContents.getAllWebContents().find(web => web.getType() === 'webview' && web.hostWebContents === win.webContents)
  assert.equal(await guest.executeJavaScript('typeof window.__FLOWX_NATIVE__'), 'undefined')
  assert.equal(await guest.executeJavaScript('document.querySelector("input").value'), 'Flowx')
  assert.deepEqual(await guest.executeJavaScript('window.fieldEvents'), ['input:true', 'change:true'])
  assert.equal(await dom('document.querySelectorAll(".ag-browser").length'), 1)
  const point = await guest.executeJavaScript(`(() => {
    const button = document.querySelector('#confirm')
    button.scrollIntoView()
    const r = button.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })()`)
  for (const type of ['mouseDown', 'mouseUp']) guest.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
  await until(() => guest.executeJavaScript('document.querySelector("output").textContent === "user returned"'), 'manual action')
  assert.equal(await guest.executeJavaScript('document.activeElement.id'), 'confirm')
  assert.equal(await dom('!!document.querySelector(".ag-browser-viewport img")'), false)
  await click('.rb-bar > button:last-child')
  await until(() => dom('!!document.querySelector(".ag-browser-placeholder") && document.querySelector(".rb-panel").hidden'), 'collapsed')
  assert.match(await dom('document.querySelector(".ag-browser-placeholder").textContent'), /暂停预览|Preview paused/)
  assert.equal(await dom('!!document.querySelector(".ag-browser-frame img")'), false)
  await click('.ag-browser-control')
  await until(() => dom('!!document.querySelector(".rb-panel:not([hidden]) .rb-agent-paused")'), 'still under user control')
  await until(async () => (await healthy()).status === 'completed', 'handoff ended the first turn')
  await click('.rb-agent-bar button')
  await until(() => dom('!document.querySelector(".rb-agent-paused")'), 'returned control')
  await turn('resume', chat)
  await until(async () => (await healthy()).status === 'completed', 'finish')
  const speechButton = '.ag-reply-actions.latest [aria-pressed]'
  const priorMute = win.webContents.audioMuted
  win.webContents.audioMuted = true
  try {
    await until(() => dom(`!!document.querySelector('${speechButton}')`), 'read-aloud action')
    await click(speechButton)
    await until(() => dom(`document.querySelector('${speechButton}').matches('[aria-pressed=true][aria-busy=false]')`), 'native voice started')
    await until(() => dom(`document.querySelector('${speechButton}').matches('[aria-pressed=false]')`), 'native voice finished')
    assert.equal(await dom('!!document.querySelector(".ag-error")'), false)
    console.log('Actual reply button, local speech start and finish OK')
  } finally { win.webContents.audioMuted = priorMute }
  await until(() => dom('!!document.querySelector(".ag-browser[data-mode=summary] img")'), 'summary')
  assert.equal(await guest.executeJavaScript('document.querySelector("[type=password]").value'), '')
  const frames = await dom(`(async () => {
    const card = [...document.querySelectorAll('.ag-browser')].at(-1)
    await Promise.allSettled(card.getAnimations().map(a => a.finished))
    const sample = () => [card.getBoundingClientRect().width, document.querySelector('.rb-panel').getBoundingClientRect().left]
    const frames = [sample()]
    card.querySelector('.ag-browser-steps').click()
    for(let i=0;i<18;i++) { await new Promise(requestAnimationFrame); frames.push(sample()) }
    return frames
  })()`)
  for (const frame of frames) assert.deepEqual(frame, frames[0])
  assert.ok(await dom('document.querySelectorAll(".ag-browser .ag-activity-row").length > 10'))
  assert.ok(await dom('document.querySelector(".ag-browser-preview").naturalHeight > document.querySelector(".ag-browser-preview").naturalWidth'), 'uncropped portrait preview')
  assert.doesNotMatch(JSON.stringify((await healthy()).items), /user returned|trusted input|image\/jpeg/)
  const { id: project } = await api('/projects', { cwd: join(ctx.workspace, 'tests') })
  const other = await api('/turns', { provider: 'browser-test', browserClient, text: 'attach', project })
  const pending = async () => (await api('/chats/' + other.chat)).requests[0]
  await until(pending, 'request current tab permission')
  await api('/chats/' + other.chat + '/reply', { request: (await pending()).id, accept: false })
  await until(async () => (await api('/chats/' + other.chat)).turns[0].status === 'completed', 'declined')
  // Permission is bound to the original guest, even if the visible URL is identical.
  await dom(`window.extra = __FLOWX_CLIENT__.get('resourceBrowser').createPage('${url}'); extra.show(); extra.view.ready`)
  await until(() => dom("extra.view.invoke({ type: 'state' }).then(s => !s.loading && s.title === 'Agent fixture')"), 'manual page')
  const switched = await turn('attach')
  const request = async () => (await api('/chats/' + switched.chat)).requests[0]
  await until(request, 'second request')
  assert.ok((await request()).detail.includes(new URL(url).origin))
  await dom(`__FLOWX_CLIENT__.get('resourceBrowser').createPage('${url}').show()`)
  await api('/chats/' + switched.chat + '/reply', { request: (await request()).id, accept: true })
  await until(async () => (await api('/chats/' + switched.chat)).turns[0].status === 'completed', 'changed tab')
  await dom('extra.show()')
  const chosen = await turn('allowed')
  const consent = async () => (await api('/chats/' + chosen.chat)).requests[0]
  await until(consent, 'approval for chosen tab')
  await api('/chats/' + chosen.chat + '/reply', { request: (await consent()).id, accept: true })
  await until(async () => (await api('/chats/' + chosen.chat)).turns[0].status === 'completed', 'allowed tab')
  const choosePage = await dom(`(async () => {
    const page = __FLOWX_CLIENT__.get('resourceBrowser').createPage('${url}')
    page.show()
    await page.view.ready
    window.transferTab = page
    return page.view.guestId
  })()`)
  await until(() => dom('transferTab.view.invoke({type:"state"}).then(s=>!s.loading && s.title==="Agent fixture")'), 'transfer tab')
  const transfer = ctx.resourceTab(win, choosePage).web
  const temp = process.env.FLOWX_APP_DATA_DIR
  assert.ok(temp)
  const uploadPath = join(temp, 'upload.txt')
  const downloadPath = join(temp, 'download.txt')
  writeFileSync(uploadPath, 'Test upload')
  const picker = dialog.showOpenDialog
  dialog.showOpenDialog = async (_win, options) => {
    assert.ok(options.message.includes(new URL(url).origin))
    return { canceled: false, filePaths: [uploadPath] }
  }
  transfer.session.once('will-download', (_, item) => item.setSavePath(downloadPath))
  const enter = value => dom(`(() => {
    const input = document.querySelector('.ag-box textarea')
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await enter('')
  const menuFrames = await dom(`(async () => {
    const input = document.querySelector('.ag-box textarea')
    const sample = () => [input.getBoundingClientRect().top, input.getBoundingClientRect().width,
      document.querySelector('.rb-panel').getBoundingClientRect().left]
    const samples = [sample()]
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '@')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    for (let i = 0; i < 16; i++) { await new Promise(requestAnimationFrame); samples.push(sample()) }
    return samples
  })()`)
  for (const frame of menuFrames) assert.deepEqual(frame, menuFrames[0])
  await until(() => dom('document.querySelectorAll(".ag-mentions button").length >= 2'), 'mention choices')
  assert.ok(await dom('document.querySelector(".ag-mentions").getBoundingClientRect().top >= 0'))
  assert.ok(await dom('Math.abs(document.querySelector(".ag-mentions").offsetWidth - document.querySelector(".ag-box").offsetWidth) < 4'))
  assert.equal(await dom('document.querySelector(".ag-mentions button:first-child span").textContent'), 'Browser')
  await click('.ag-mentions button:first-child')
  await until(() => dom('!!document.querySelector(".ag-entry .ag-browser-mention")'), 'styled browser reference')
  assert.ok(await dom('(()=>{ const label=document.querySelector(".ag-entry .ag-browser-mention span"); return label.scrollWidth <= label.clientWidth })()'))
  assert.equal(await dom('document.querySelector(".ag-entry .ag-browser-mention").textContent'), 'Browser')
  assert.equal(await dom('document.querySelector(".ag-box textarea").value'), '@Browser ')
  await enter('@')
  await click('.ag-mentions button:has(small):not(:first-child)')
  await until(() => dom('document.querySelector(".ag-box textarea").value.startsWith("@Browser[")'), 'selected mention')
  const mention = await dom('document.querySelector(".ag-box textarea").value')
  const stale = await dom(`(async () => {
    const desk = __FLOWX_CLIENT__.get('agent.browser')
    const browser = __FLOWX_CLIENT__.get('resourceBrowser')
    const active = browser.visiblePage().view
    const panel = document.querySelector('.rb-panel')
    const left = panel.getBoundingClientRect().left
    const page = browser.createPage('${url}next')
    const tab = document.querySelector('.rb-tab:last-child [role=tab]')
    await page.view.ready
    for (let i = 0; i < 180; i++) {
      await new Promise(requestAnimationFrame)
      if (browser.visiblePage()?.view !== active || panel.getBoundingClientRect().left !== left) throw Error('Foreground changed')
      if (tab.textContent === 'about:blank') throw Error('Bootstrap title leaked')
      if (tab.textContent === 'New tab' && tab.querySelector('img')?.naturalWidth && !page.view.node.querySelector('.rb-busy')) break
    }
    if (tab.textContent !== 'New tab' || !tab.querySelector('img')?.naturalWidth) throw Error('Stale background tab')
    const tag = await desk.choices('${chat}').at(-1).mention()
    await page.close()
    try { await desk.context('${chat}', tag); return false } catch { return true }
  })()`)
  assert.ok(stale)
  await dom('extra.show()')
  await enter(mention + 'Test referenced tab')
  await until(() => dom('!!document.querySelector(".ag-entry .ag-browser-mention")'), 'styled page reference')
  assert.equal(await dom('document.querySelector(".ag-entry .ag-browser-mention").textContent'), 'Agent fixture')
  await until(() => dom('!document.querySelector(".ag-send").disabled'), 'send available')
  await click('.ag-send')
  const authorization = async () => (await history()).requests[0]
  await until(authorization, 'approval from composer mention')
  await api('/chats/' + chat + '/reply', { request: (await authorization()).id, accept: true })
  await until(async () => (await healthy()).status === 'completed', 'referenced tab file operations')
  await until(() => dom('document.querySelector(".ag-user .ag-browser-mention")?.textContent === "Agent fixture"'), 'sent mention')
  assert.ok(!await dom('document.querySelector(".ag-user:has(.ag-browser-mention)").textContent.includes("@Browser[")'))
  dialog.showOpenDialog = picker
  assert.equal(readFileSync(downloadPath, 'utf8'), 'Test download')
  assert.ok(!JSON.stringify((await healthy()).items).includes(uploadPath))
  await dom('transferTab.show()')
  await until(() => dom('!!document.querySelector(".ag-bottom .ag-menu > button")'), 'attachment menu')
  const annotate = async (drag = false) => {
    await click('.ag-bottom .ag-menu > button')
    await click('.ag-bottom .ag-popup button:nth-child(2)')
    await until(() => dom('!!document.querySelector(".rb-annotate")'), 'annotation overlay')
    const bounds = await dom('document.querySelector(".rb-annotate").getBoundingClientRect().toJSON()')
    const x = Math.floor(bounds.x + 22), y = Math.floor(bounds.y + 20)
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x: drag ? x + 95 : x, y: drag ? y + 62 : y, button: 'left', clickCount: 1 })
    await until(() => dom('!document.querySelector(".rb-annotate")'), 'annotation completed')
  }
  await annotate()
  await until(() => dom('document.querySelector(".ag-box textarea").value.includes("element")'), 'element in draft')
  await annotate(true)
  await until(() => dom('!!document.querySelector(".ag-box .ag-images img")'), 'region in draft')
  await transfer.executeJavaScript(`(() => {
    const note = document.createElement('span')
    note.style.cssText = 'position:fixed;inset:0 auto auto 0;width:120px;height:50px'
    note.textContent = 'Selected sample'
    document.body.append(note)
    getSelection().selectAllChildren(note)
  })()`)
  await annotate()
  await until(() => dom('document.querySelector(".ag-box textarea").value.includes("Selected sample") && document.querySelector(".ag-box textarea").value.includes(\'"kind":"text"\')'), 'selected text in draft')
  const before = await dom('__FLOWX_CLIENT__.get("resourceBrowser").pages().length')
  const auto = await turn('auto ' + url)
  await until(async () => {
    const current = (await api('/chats/' + auto.chat)).turns[0]
    assert.notEqual(current.status, 'failed', current.error)
    if (current.status !== 'completed') return false
    assert.deepEqual(current.items.filter(item => item.tool?.browser).map(item => item.tool.browser.action), ['open', 'screenshot', 'finish'])
    return true
  }, 'frontend verification')
  await until(() => dom('__FLOWX_CLIENT__.get("resourceBrowser").pages().length === ' + before), 'temporary tab cleaned')
  const stop = await turn('stop', chat)
  await until(() => dom('!!document.querySelector(".rb-agent-live")'), 'pending wait')
  await api('/chats/' + chat + '/interrupt', { turn: stop.turn })
  await until(() => dom('!document.querySelector(".rb-agent-live")'), 'cancel')
  assert.equal(guest.debugger.isAttached(), false)
  console.log('Browser mentions, annotations, frames, viewport, captures, logs, file transfers, handoff, verification and cleanup OK')

  const group = '.ag-group:has(.ag-label[aria-label^="tests，"])'
  const header = group + ' > .ag-row .ag-label'
  const samples = await dom(`(async () => {
    const header = document.querySelector('${header}')
    const messages = document.querySelector('.ag-messages')
    const tree = document.querySelector('.ag-tree')
    const sample = () => [tree.scrollTop, header.getBoundingClientRect().top,
      messages.isConnected, !!document.querySelector('.ag-group > .selected')]
    const samples = [sample()]
    header.click()
    for (let i = 0; i < 20; i++) { await new Promise(requestAnimationFrame); samples.push(sample()) }
    return samples
  })()`)
  for (const frame of samples) assert.deepEqual(frame, samples[0])
  await click(group + ' .ag-nested .ag-label')
  await until(() => dom(`!!document.querySelector('${group} .ag-nested .selected')`), 'project chat selected')
  await click('.ag-recent-toggle')
  await until(async () => {
    const { value } = await (await fetch(ctx.origin + '/flowx/storage/flowx-agent?key=view')).json()
    return value?.chat === other.chat && value.openProjects[project] && !value.recentOpen
  }, 'saved Agent view')
  const loaded = once(win.webContents, 'did-finish-load')
  win.reload()
  await loaded
  // A fresh main window opens Personal Agent. Return to the project tab
  // without supplying a chat ID, so restore must use the saved selection.
  await until(() => dom('!!document.querySelector("[data-nav=personal][aria-current=page]")'), 'personal home after reload')
  await click('[data-nav=agent]')
  await until(() => dom(`!!document.querySelector('${group} .ag-nested .selected') &&
    !!document.querySelector('.ag-recent-toggle[aria-expanded=false]') &&
    document.querySelector('.ag-user')?.textContent === 'attach'`), 'restored project chat and folds')
  console.log('Agent sidebar layout and restored project chat OK')

  ctx.open('restore', 'agent')
  const restored = ctx.windows.get('restore')
  try {
    // macOS can report a visible window without delivering a show event.
    // Time from the last hidden sample to include the polling interval.
    let shown = performance.now()
    await until(() => {
      if (restored.isVisible()) return true
      shown = performance.now()
    }, 'restored window visible')
    await restored.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 120; i++) {
        await new Promise(requestAnimationFrame)
        const prompt = document.querySelector('.ag-user')
        if (prompt?.textContent !== 'attach') continue
        const rect = prompt.getBoundingClientRect()
        if (!prompt.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) continue
        await new Promise(requestAnimationFrame)
        return
      }
      const prompt = document.querySelector('.ag-user')
      const rect = prompt?.getBoundingClientRect()
      const hit = rect && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      throw Error('No visible prompt in restored chat ' + JSON.stringify({
        active: document.querySelector('[data-nav][aria-current=page]')?.dataset.nav,
        expected: prompt?.textContent === 'attach', rect, hit: hit?.className,
        viewport: [innerWidth, innerHeight], opening: document.documentElement.hasAttribute('data-flowx-opening'),
      }))
    })()`)
    const elapsed = Math.round(performance.now() - shown)
    console.log('Window show to restored message:', elapsed, 'ms')
    assert.ok(elapsed <= 500, 'restored message took ' + elapsed + ' ms')
    // Keep both existing chats subscribed while opening a third window.
    ctx.open('third', 'agent')
    const third = ctx.windows.get('third')
    try {
      const windows = [win, restored, third]
      assert.equal(new Set(windows.map(w => w.webContents.session)).size, 3)
      await until(() => third.isVisible() && !third.webContents.isLoadingMainFrame(), 'third workbench window')
      await until(() => third.webContents.executeJavaScript(
        'document.querySelector(".ag-user")?.textContent === "attach"'), 'third chat restored')
      await third.webContents.executeJavaScript('__FLOWX_DESKTOP__.pairedDevices().then(() => true)')
      const nameKey = ctx.origin + '/flowx/storage/flowx-agent?key=personalName'
      const saved = await fetch(nameKey, { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value: '小满' }) })
      assert.ok(saved.ok)
      await until(async () => (await Promise.all(windows.map(w => w.webContents.executeJavaScript(
        'document.querySelector("[data-nav=personal] .fx-nav-item-label")?.textContent')))).every(name => name === '小满'),
        'shared personal name across three workbench windows')
      console.log('Three active Agent windows restore chat and sync the assistant name OK')
    } finally { third.destroy() }
  } finally { restored.destroy() }
}

async function hosted(ctx, url, entry) {
  const win = new BrowserWindow({ width: entry === 'lan' ? 420 : 1160, height: 780, webPreferences: { partition: 'fixture-' + entry } })
  const web = win.webContents
  const dom = script => web.executeJavaScript(script, true)
  web.on('console-message', event => { if (event.level === 'error') console.error(entry, event.message.slice(0, 200)) })
  const address = entry === 'local' ? ctx.origin : (await (await fetch(ctx.origin + '/test-invite?' + entry)).json()).url
  try {
    if (entry !== 'local') {
      // Close the pairing window. Only the browser's persistent device cookie
      // should be needed by a new window opening the same, now consumed link.
      const first = new BrowserWindow({ show: false, webPreferences: { session: web.session } })
      try {
        await first.loadURL(address)
        await until(() => first.webContents.executeJavaScript('!!window.__FLOWX_CLIENT__').catch(() => false), entry + ' paired')
        const [cookie] = await web.session.cookies.get({ url: address })
        assert.ok(cookie?.httpOnly && cookie.hostOnly && !cookie.session && cookie.expirationDate > Date.now() / 1000)
        assert.equal(cookie.secure, entry === 'remote')
        assert.equal(await first.webContents.executeJavaScript('document.cookie.includes("flowx-")'), false)
      } finally { first.destroy() }
    }
    await web.loadURL(address)
    const connected = async () => until(() => dom('!!window.__FLOWX_CLIENT__?.get("agent.browser")').catch(() => false), entry + ' browser')
    await connected()
    if (entry !== 'local') {
      assert.equal(web.getURL(), new URL(address).origin + '/')
      await web.loadURL(new URL('/pair', address).href)
      await connected()
      await web.loadURL(new URL(address).origin)
      await connected()
      console.log(entry, 'reopened from a used link, /pair and the bare address')
    }
    assert.equal(await dom('typeof window.__FLOWX_NATIVE__'), 'undefined')
    const browser = '__FLOWX_CLIENT__.get("resourceBrowser")'
    const agent = '__FLOWX_CLIENT__.get("agent.browser")'
    assert.equal(await dom(browser + '.pages().length'), 0)
    await dom(browser + '.open({url:' + JSON.stringify(url) + '})')
    const painted = async () => until(() => dom('document.querySelector(".rb-remote-image")?.naturalWidth > 10 || ' +
      '!!document.querySelector(".rb-remote-video")'), entry + ' first frame')
    await painted().catch(async error => {
      console.error(await dom('document.querySelector(".rb-panel").innerText.slice(-400)'))
      throw error
    })

    await until(() => dom(browser + '.visiblePage()?.view.info().title === "Agent fixture"'), entry + ' title')
    assert.equal(await dom(browser + '.pages().length'), 1)
    const guest = webContents.getAllWebContents().find(w => w.isOffscreen() && w.getURL() === url)
    assert.ok(guest)
    assert.equal(await guest.executeJavaScript('typeof window.__FLOWX_NATIVE__'), 'undefined')
    const click = async selector => {
      const bounds = await dom('document.querySelector(".rb-remote").getBoundingClientRect().toJSON()')
      const point = await guest.executeJavaScript('(() => {const r=document.querySelector(' + JSON.stringify(selector) +
        ').getBoundingClientRect();return [(r.x+8)/innerWidth,(r.y+8)/innerHeight]})()')
      for (const type of ['mouseDown', 'mouseUp']) web.sendInputEvent({ type, x: Math.round(bounds.left + point[0] * bounds.width),
        y: Math.round(bounds.top + point[1] * bounds.height), button: 'left', clickCount: 1 })
    }
    await until(async () => {
      const width = await dom('document.querySelector(".rb-remote").clientWidth')
      return Math.abs(await guest.executeJavaScript('innerWidth') - width) < 2
    }, entry + ' viewport')
    const mode = () => dom('document.querySelector(".rb-remote")?.dataset.transport')
    const video = (target = 'webrtc') => until(async () => (await mode()) === target &&
      !guest.isPainting(), entry + ' video')
    await video()
    const bounds = await dom(`(() => {
      const v = document.querySelector('.rb-remote-video')
      return [v.videoWidth || v.width, v.videoHeight || v.height, v.clientWidth, v.clientHeight]
    })()`)
    assert.ok(bounds[0] >= bounds[2] && bounds[1] >= bounds[3])
    assert.ok(Math.abs(bounds[0] / bounds[1] - bounds[2] / bounds[3]) < .01)
    const sender = () => webContents.getAllWebContents().find(w => w.getURL().endsWith('/ui-browser/media.html'))
    assert.ok(sender())
    const footer = 'document.querySelector(".rb-stream-status")'
    await until(() => dom(footer + '.querySelector(".rb-latency").textContent.endsWith(" ms")'), entry + ' measured latency')
    assert.equal(await dom(footer + '.querySelector(".rb-route").textContent'), '直连')
    const setting = key => footer + '.querySelector("[data-setting=' + key + ']")'
    const choose = async (key, value) => {
      await dom(setting(key) + '.click()')
      await dom(`document.querySelector('.rb-popup [data-value="${value}"]').click()`)
    }
    if (entry === 'local') {
      const first = sender()
      const height = await guest.executeJavaScript('innerHeight')
      assert.equal(await dom(setting('quality') + '.textContent'), '智能')
      assert.equal(await dom(setting('fps') + '.textContent'), '60 FPS')
      await choose('fps', 24)
      await until(() => guest.getFrameRate() === 24, 'lower frame target applied live')
      await choose('quality', 'sd')
      assert.equal(await dom(setting('fps') + '.textContent'), '24 FPS')
      assert.equal(await dom(setting('quality') + '.textContent'), '标清')
      await until(() => dom('document.querySelector(".rb-remote-video").width < ' + bounds[0]), 'SD output shrinks')
      await choose('fps', 60)
      assert.equal(await dom(setting('quality') + '.textContent'), '标清')
      await choose('quality', 'auto')
      await until(() => guest.getFrameRate() === 60, 'restore frame target')
      assert.equal(sender(), first)
      assert.equal(await guest.executeJavaScript('innerHeight'), height)
    }
    // Validate changing pixels in the actual decoder surface, not only
    // the guest DOM or a static image from before the transport switch.
    for (const color of ['red', 'blue', 'red', 'blue']) {
      await guest.executeJavaScript(`(() => {
        const marker = document.getElementById("marker") || document.body.appendChild(document.createElement("div"))
        marker.id = 'marker'
        marker.style.cssText = 'position:fixed;bottom:0;left:0;width:100%;height:90px;background:${color}'
      })()`)
      await until(() => dom(`(() => {
        const v = document.querySelector('.rb-remote-video')
        if (!v) return false
        const c = new OffscreenCanvas(1,1).getContext('2d')
        c.drawImage(v, (v.videoWidth || v.width) / 2, (v.videoHeight || v.height) - 45, 2, 2, 0, 0, 1, 1)
        const pixel = c.getImageData(0, 0, 1, 1).data
        return pixel[${color === 'red' ? 0 : 2}] > 220 && pixel[1] < 30
      })()`), entry + ' video ' + color)
    }
    console.log(entry, await mode(), bounds[0] + 'x' + bounds[1], 'decoded frames OK')
    if (entry === 'remote') {
      const first = sender()
      first.close()
      await video('avc1.42E02A')
      assert.notEqual(sender(), first, 'lost direct connection falls back to the paired tunnel')
      assert.equal(await dom(footer + '.querySelector(".rb-route").textContent'), '隧道')
      await until(() => dom(footer + '.querySelector(".rb-latency").textContent.endsWith(" ms")'), 'tunnel RTT')
      await choose('quality', 'hd')
      await choose('fps', 30)
      await until(() => guest.getFrameRate() === 30, 'tunnel config')
      await choose('quality', 'auto')
      await choose('fps', 60)
      await until(() => guest.getFrameRate() === 60, 'tunnel target 60')
      // No viable ICE candidates on a new network. Only the transport
      // should change, without losing the open document or pairing.
      const previous = sender()
      await dom(`(() => {
        const Peer = window.RTCPeerConnection
        window.RTCPeerConnection = class extends Peer {
          constructor() {
            super({ iceTransportPolicy: 'relay', iceServers: [] })
            window.RTCPeerConnection = Peer
          }
        }
        window.dispatchEvent(new Event('online'))
      })()`)
      await until(() => previous.isDestroyed(), 'retry direct after network change')
      await video('avc1.42E02A')
      assert.equal(await dom(footer + '.querySelector(".rb-route").textContent'), '隧道')
      assert.equal(await guest.executeJavaScript('!!document.getElementById("marker")'), true)
    }
    if (entry === 'local') {
      const first = sender()
      win.setSize(1160, 820)
      await until(() => first.isDestroyed(), 'old stream released on resize')
      await video()
      await until(() => dom(`(() => {
        const v = document.querySelector('.rb-remote-video')
        return !!v && Math.abs((v.videoWidth || v.width) / (v.videoHeight || v.height)
          - v.clientWidth / v.clientHeight) < .01
      })()`), 'new video preserves aspect ratio')
    }
    await click('input')
    await until(() => guest.executeJavaScript('document.activeElement.localName === "input"'), entry + ' click')
    await dom('document.execCommand("insertText", false, "互联")')
    const value = () => guest.executeJavaScript('document.querySelector("input").value')
    await until(async () => await value() === '互联', entry + ' input')
    if (entry === 'local') {
      // A subframe can have a different origin from the page in the address bar.
      const form = createServer((_, res) => {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<body style="margin:0"><input type="file" multiple>')
      })
      form.listen(0, '127.0.0.1')
      await once(form, 'listening')
      try {
        const origin = 'http://127.0.0.1:' + form.address().port
        await guest.executeJavaScript(`new Promise(resolve => {
          const frame = document.querySelector('iframe')
          frame.onload = () => resolve(true)
          frame.removeAttribute('srcdoc')
          frame.src = '${origin}/'
        })`)
        await click('iframe')
        await until(() => dom('!!document.querySelector(".rb-transfer input[multiple]")'), 'embedded file request')
        assert.ok(await dom('document.querySelector(".rb-transfer span").textContent.endsWith("' + origin + '")'))
        await dom('window.previousPicker = document.querySelector(".rb-transfer input"); true')
        await guest.executeJavaScript('document.querySelector("iframe").remove()')
        await until(() => dom('document.querySelector(".rb-transfer").hidden'), 'frame removal cancels upload')
      } finally { form.close() }
      await click('input[type=file]')
      await until(() => dom('!!document.querySelector(".rb-transfer:not([hidden])")'), 'remote picker')
      assert.equal(await dom('previousPicker === document.querySelector(".rb-transfer input")'), false)
      await dom(`(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File(['Expired selection'], 'old.txt'))
        previousPicker.files = transfer.files
        previousPicker.dispatchEvent(new Event('change'))
        delete window.previousPicker
      })()`)
      await dom(`(() => {
        const field = document.querySelector('.rb-transfer input')
        const transfer = new DataTransfer()
        transfer.items.add(new File(['Test upload'], 'upload.txt'))
        field.files = transfer.files
        field.dispatchEvent(new Event('change'))
      })()`)
      await until(() => guest.executeJavaScript('document.querySelector("output").textContent === "uploaded"'), 'uploaded remotely')
      await until(() => dom('document.querySelector(".rb-transfer").hidden'), 'picker closed')
      await click('a[download]')
      await until(() => dom('document.querySelector(".rb-transfer span").textContent === "sample.txt"'), 'remote download')
      const downloadPath = join(ctx.directory, 'linked-download.txt')
      web.session.once('will-download', (_, item) => item.setSavePath(downloadPath))
      await dom('document.querySelector(".rb-transfer button").click()')
      await until(() => { try { return readFileSync(downloadPath, 'utf8') === 'Test download' } catch { return false } }, 'downloaded to client')
    }
    if (entry === 'lan') {
      await dom(`(() => {
        const target = document.querySelector('.rb-remote')
        const area = target.getBoundingClientRect()
        target.dispatchEvent(new WheelEvent('wheel', { clientX: area.left + 40, clientY: area.top + 100, deltaY: 180 }))
      })()`)
      await until(() => guest.executeJavaScript('scrollY > 0'), 'mobile scroll')
    }
    const client = await dom(agent + '.id')
    const mention = await dom(agent + '.choices()[0].mention()')
    assert.match(mention, /^@Browser\[[a-f0-9]{12}\]$/)
    const api = (path, body) => dom('(async () => { const response = await fetch("/api/agent" + ' + JSON.stringify(path) +
      ', ' + JSON.stringify(body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-flowx-agent': '1' },
        body: JSON.stringify(body) } : {}) + '); const data = await response.json(); if (!response.ok) throw Error(data.error.message); return data })()')
    const turn = async text => api('/turns', { text, browserClient: client, provider: 'browser-mcp',
      browserContext: await dom(agent + '.context(undefined, ' + JSON.stringify(text) + ')') })
    const { chat } = await turn(mention + ' test')
    const history = async id => {
      const state = await api('/chats/' + id)
      assert.notEqual(state.turns.at(-1).status, 'failed', state.turns.at(-1).error)
      return state
    }
    await until(async () => (await history(chat)).requests.length, entry + ' attach approval')
    await api('/chats/' + chat + '/reply', { request: (await history(chat)).requests[0].id, accept: true })
    await until(async () => (await history(chat)).turns.at(-1).status === 'completed', entry + ' attached')
    assert.equal(await value(), 'MCP')
    await until(() => dom('!!document.querySelector(".rb-agent-paused")'), entry + ' handoff')
    web.reload()
    await once(web, 'did-finish-load')
    await connected()
    await painted()
    await video()
    assert.equal(await dom(agent + '.id'), client)
    assert.equal(await value(), 'MCP')
    await dom('document.querySelector(".rb-agent-paused button").click()')
    await until(() => dom('!document.querySelector(".rb-agent-paused")'), entry + ' resume')
    const next = await turn('@Browser ' + (entry === 'local' ? 'show now ' : '') + url)
    if (entry === 'remote') {
      // The native tab and MCP job must survive losing the entire workbench renderer.
      web.reload()
      await once(web, 'did-finish-load')
      await connected()
    }
    await until(async () => (await history(next.chat)).turns[0].status === 'completed', entry + ' MCP open')
    await until(() => dom(browser + '.pages().length === 2'), entry + ' new tab')
    const selected = await dom(browser + '.visiblePage()?.view.guestId')
    assert.equal(selected === await dom(browser + '.pages()[1].view.guestId'), entry === 'local', 'explicit visible vs background open')
    const stale = await dom(agent + '.choices(' + JSON.stringify(next.chat) + ').at(-1).mention()')
    const current = webContents.getAllWebContents().find(w => w.isOffscreen() && w.getURL() === url && w !== guest)
    current.reload()
    await once(current, 'did-finish-load')
    assert.ok(await dom(agent + '.context(' + JSON.stringify(next.chat) + ', ' + JSON.stringify(stale) +
      ').then(() => false, () => true)'), 'reload of an identical URL invalidates the reference')
    await dom('Promise.all(' + browser + '.pages().map(page => page.close()))')
    await until(() => guest.isDestroyed() && !sender(), entry + ' closed')
    if (entry === 'local') {
      const full = await api('/turns', { text: url, browserClient: client, provider: 'browser-test' })
      await until(async () => (await history(full.chat)).turns[0].status === 'completed', 'hosted automation')
      await until(() => dom(browser + '.pages().length === 1'), 'handoff survived')
      await dom(browser + '.pages()[0].close()')
    }
    console.log(entry, 'hosted Chromium, input, tab reference, MCP, handoff, refresh and close OK')
  } finally { win.destroy() }
}

ready.then(async ctx => {
  const server = createServer((req, res) => {
    if (req.url === '/site.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16"/></svg>')
    }
    if (req.url === '/file') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="sample.txt"' })
      return res.end('Test download')
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(req.url === '/next' ? '<title>New tab</title>' : `<!doctype html><title>Agent fixture</title><link rel="icon" href="/site.svg">
      <style>body{height:2300px;background:#d5e7ff}</style>
      <input aria-label="Search"><input type="password"><select aria-label="Color">
      <option>red</option><option>blue</option></select>
      <button>Test</button><a href="/next" target="_blank">Next</a><output>loading</output><button id="confirm">Confirm</button>
      <div><iframe srcdoc="<button onclick='this.textContent=&quot;Clicked&quot;'>Child</button>"></iframe></div>
      <button data-testid="late" disabled>Late</button>
      <input type="file" data-testid="file" onchange="this.files[0].text().then(t=>{if(t==='Test upload') document.querySelector('output').textContent='uploaded'})">
      <a href="/file" download>Download</a>
      <script>
        console.log('Fixture console')
        setTimeout(() => document.querySelector('[data-testid=late]').disabled = false, 550)
        const output = document.querySelector('output')
        setTimeout(() => { if (output.textContent === 'loading') output.textContent = 'ready' }, 450)
        window.fieldEvents = []
        for (const name of ['click', 'input', 'change']) {
          document.querySelector('input').addEventListener(name, e => fieldEvents.push(name + ':' + e.isTrusted))
        }
        document.querySelector('#confirm').onclick = e => { if (e.isTrusted) output.textContent = 'user returned' }
        let pressed = false
        document.onkeydown = e => pressed = e.isTrusted && e.key === 'Enter'
        document.ondblclick = e => { if (e.isTrusted) output.textContent = 'double clicked' }
        document.onmousemove = e => { if (e.isTrusted && e.buttons === 1) output.textContent = 'dragged' }
        document.querySelector('button').onclick = e => {
          if (pressed && e.isTrusted && document.querySelector('input').value === 'Flowx' &&
              document.querySelector('select').value === 'blue') output.textContent = 'trusted input'
        }
      </script>`)
  })
  const timeout = setTimeout(() => ctx.exit(1), 95000)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    for (const entry of ['local', 'lan', 'remote']) await hosted(ctx, url, entry)
    await exercise(ctx, url)
    ctx.exit()
  } catch (error) {
    console.error(error)
    ctx.exit(1)
  } finally {
    clearTimeout(timeout)
    server.close()
  }
})
