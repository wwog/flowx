import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { clipboard, ClipboardItem, Menu, nativeImage, WebContentsView } from 'electron'

// Exercise the native context-menu event without changing the system clipboard.
async function checkEditMenu(contents, read, selector, until) {
  const point = await read(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    input.focus()
    input.select()
    const b = input.getBoundingClientRect()
    return {x: Math.round(b.x + 8), y: Math.round(b.y + 10)}
  })()`)
  let items
  const popup = Menu.prototype.popup
  try {
    Menu.prototype.popup = function () { items = this.items }
    for (const type of ['mouseDown', 'mouseUp']) {
      contents.sendInputEvent({ ...point, type, button: 'right', clickCount: 1 })
    }
    await until(() => !!items, 'editable context menu for ' + selector)
    for (const label of ['撤销|Undo', '剪切|Cut', '复制|Copy', '粘贴|Paste', '全选|Select All']) {
      assert.ok(items.some(item => label.split('|').includes(item.label)), label)
    }
    assert.ok(items.find(item => ['复制', 'Copy'].includes(item.label)).enabled)
  } finally {
    Menu.prototype.popup = popup
  }
}

async function checkFullView(win, dom, click, until) {
  const editor = '.ag-box textarea'
  await until(() => dom('!!document.querySelector(".ag-box textarea")'), 'chat editor')
  const draft = 'Full-view draft'
  const layout = () => dom(`(() => {
    const rect = s => document.querySelector(s).getBoundingClientRect()
    const nav = rect('.fx-shell-nav'), panel = rect('.rb-panel'), input = rect('.ag-floating textarea')
    return [nav.right, panel.left, panel.right, innerWidth,
      document.elementFromPoint(input.left + 6, input.top + 6)?.tagName]
  })()`)
  const width = () => dom('document.querySelector(".rb-panel").getBoundingClientRect().width')
  const split = await width()
  await click('.rb-bar [aria-label="展开到完整视图"]')
  await until(() => dom('!!document.querySelector(".ag-floating .ag-compact")'), 'floating input')
  for (const w of [1140, 870, 1140]) {
    win.setSize(w, 730)
    await until(() => dom('innerWidth === ' + w), 'window resize')
    for (let i = 0; i < 3; i++) {
      await dom('new Promise(done => requestAnimationFrame(() => done(true)))')
      const [right, x, end, inner, hit] = await layout()
      assert.ok(right > 0 && x === right && end === inner, 'left sidebar stays uncovered')
      assert.equal(hit, 'TEXTAREA')
    }
  }
  await dom('document.querySelector(".ag-floating textarea").focus()')
  await win.webContents.insertText(draft)
  await checkEditMenu(win.webContents, dom, editor, until)
  await click('.rb-bar [aria-label="退出完整视图"]')
  await until(() => dom('!document.querySelector(".ag-floating")'), 'exit full view')
  assert.equal(await width(), split)
  assert.equal(await dom('document.querySelector(".ag-box textarea").value'), draft)
  console.log('Full view resize, native context menu and chat draft OK')
}

// A real guest and real workbench menu. Keep normal smoke runs off the system
// clipboard, but assert on the exact ClipboardItem passed to Electron.
export async function exercisePage(win, read, until) {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Flowx fixture</title><style>
      body{margin:0;background:#135ca7;color:white;height:2200px;font:16px system-ui}
      header{height:120px;background:#dd4422}</style>
      <header>Above the fold</header><p>needle one</p><p>needle two</p><p>needle three</p>
      <input value="Guest input">`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const dom = script => read(win, script)
  const click = selector => dom('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const options = () => click('.rb-navigation-bar > .rb-tool')
  const menu = name => click('.rb-popup [aria-label="' + name + '"]')
  const active = () => win.contentView.children.find(item => item instanceof WebContentsView && item.getVisible())
  const write = clipboard.write
  let copied
  try {
    await dom("document.querySelector('.fx-welcome[open] form button')?.click()")
    win.setSize(1140, 730)
    await click('.fx-panel-toggle.rb-tool')
    await checkFullView(win, dom, click, until)
    await dom(`(() => {
      const input = document.querySelector('.rb-launch input')
      input.value = '${origin}/fixture'
      input.dispatchEvent(new Event('input'))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    })()`)
    await until(() => active()?.webContents.getTitle() === 'Flowx fixture', 'resource panel loading')
    const view = active()
    const contents = view.webContents
    const guest = script => read(view, script)
    await guest('new Promise(done => { scrollTo(0, 140); requestAnimationFrame(() => requestAnimationFrame(() => done(true))) })')
    await until(() => guest('scrollY === 140'), 'guest scroll')
    await checkEditMenu(contents, guest, 'input', until)
    await guest('document.querySelector("input").setSelectionRange(0, 0)')
    const frame = () => dom('document.querySelector(".rb-web > img")?.naturalWidth || 0')
    const covered = () => until(async () => !view.getVisible() && await frame(), 'page frame behind menu')
    const restored = () => until(async () => view.getVisible() && !(await frame()), 'native view restored')
    const blue = image => {
      const {width, height} = image.getSize()
      assert.ok(width && height)
      const [b, g, r, a] = image.toBitmap().subarray(0, 4)
      assert.ok(b > g && g > r && b > 135 && a === 255, 'expected scrolled blue page, got ' + [r,g,b,a])
    }
    await options()
    await covered()
    const rect = view.getBounds()
    const underlay = await win.webContents.capturePage({ ...rect, width: 18, height: 18 })
    blue(underlay)
    const preview = nativeImage.createFromDataURL(await dom('document.querySelector(".rb-web > img").src'))
    blue(preview)
    await menu('历史记录')
    await menu('返回浏览器选项')
    assert.ok(!view.getVisible() && await frame())
    let writes = 0
    clipboard.write = async items => {
      writes++
      assert.ok(items[0] instanceof ClipboardItem)
      assert.deepEqual(items[0].types, ['image/png'])
      copied = Buffer.from(await (await items[0].getType('image/png')).arrayBuffer())
    }
    await menu('截取屏幕截图')
    await restored()
    const toast = () => dom('document.querySelector(".rb-page .rb-toast").textContent')
    await until(async () => (await toast()) === '截图已保存到剪贴板', 'screenshot success')
    assert.equal(writes, 1)
    assert.equal(copied.subarray(1, 4).toString(), 'PNG')
    const screenshot = nativeImage.createFromBuffer(copied)
    blue(screenshot)
    assert.deepEqual(screenshot.getSize(), preview.getSize())
    assert.equal(await guest('scrollY'), 140)
    clipboard.write = async () => { throw Error('fixture write failed') }
    await options()
    await covered()
    await menu('截取屏幕截图')
    await until(async () => (await toast()) === '无法截取或复制网页截图', 'clipboard failure without IPC details')
    await restored()
    clipboard.write = write
    await options()
    await covered()
    await menu('放大')
    await until(() => Math.abs(view.webContents.getZoomFactor() - 1.1) < .001, 'menu zoom')
    await menu('重置缩放比例')
    await menu('显示设备工具栏')
    await restored()
    assert.ok(await dom('!document.querySelector(".rb-devices").hidden'))
    await click('.rb-devices button')
    await until(() => view.getBounds().width > view.getBounds().height, 'device rotation')
    await click('.rb-devices button:last-child')
    await until(() => view.getBounds().height > view.getBounds().width, 'device mode exit')
    await options()
    await menu('在页面中查找')
    await restored()
    const match = () => new Promise(resolve => {
      const onResult = (_, result) => {
        if (!result.finalUpdate) return
        view.webContents.off('found-in-page', onResult)
        resolve([result.activeMatchOrdinal, result.matches])
      }
      view.webContents.on('found-in-page', onResult)
    })
    const first = match()
    await dom(`(() => {
      const field = document.querySelector('.rb-page .rb-find input')
      field.value = 'needle'
      field.dispatchEvent(new Event('input'))
    })()`)
    assert.deepEqual(await first, [1,3])
    const next = match()
    await click('.rb-find [aria-label="下一个结果"]')
    assert.deepEqual(await next, [2,3])
    await click('.rb-find [aria-label="关闭查找"]')
    await options()
    await click('.rb-bar > button:last-child')
    await until(() => !view.getVisible(), 'collapse with pending menu frame')
    await click('.fx-panel-toggle.rb-tool')
    await restored()
    await click('.rb-tab > button:last-child')
    await until(() => contents.isDestroyed(), 'guest tab closed')
    console.log('Browser menu, scrolled screenshot, clipboard error, zoom, devices, find and restore OK')
  } finally {
    clipboard.write = write
    server.close()
    server.closeAllConnections()
  }
}
