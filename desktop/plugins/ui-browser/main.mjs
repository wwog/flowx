import { dialog } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { pageURL } from '../../src/policy.ts'
import { hostedPages } from './hosted.mjs'
import { inspectPage } from './dom.js'

const keys = new Set(['Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete', 'Home', 'End',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'])

// Only a workbench can address its own guests. Never expose a debugger transport,
// a script, a CDP method or a global webContents ID to the agent.
export function agentBrowser(ctx) {
  ctx.client('ui-browser')
  ctx.command('agent_browser', 'workbench', (owner, data) =>
    execute(ctx.resourceTab(owner.win, data.id), data.action, owner.win).catch(error => ({ error: error.message })))
  hostedPages(ctx, execute)
  async function execute(tab, action, win) {
    const id = tab?.id
    const web = tab?.web
    if (!web || web.isDestroyed()) throw Error('Browser tab closed')
    const cursor = point => {
      const position = { id, x: point.x / point.width, y: point.y / point.height }
      if (win) ctx.notify(win, 'flowx-browser-cursor', position)
      else tab.pointer(position)
    }
    if (action.type === 'cancel') return tab.operation?.abort()
    if (ctx.blocked() || !pageURL(web.getURL())) throw Error('Browser page unavailable')
    if (action.type === 'privacy') {
      tab.privateInput = !!action.paused
      tab.logs.length = 0
      tab.downloads.length = 0
      return
    }
    if (tab.privateInput) throw Error('User has taken control')
    if (action.type === 'logs') return tab.logs
    if (action.type === 'downloads') return tab.downloads
    if (action.type === 'capture' && !action.fullPage && !action.clip) {
      const viewport = action.preview ? undefined : await web.executeJavaScriptInIsolatedWorld(1235, [
        { code: '(' + inspectPage.toString() + ')({op:"viewport"})' },
      ])
      let image = await (tab.capture?.() ?? web.capturePage(undefined, { stayHidden: true }))
      if (action.region) {
        const { width, height } = image.getSize()
        const r = action.region
        image = image.crop({ x: Math.floor(r.x * width), y: Math.floor(r.y * height),
          width: Math.max(1, Math.floor(r.width * width)), height: Math.max(1, Math.floor(r.height * height)) })
      }
      if (image.isEmpty()) throw Error('No browser frame')
      const { width, height } = image.getSize()
      const limit = action.preview ? 720 : 1920
      const scale = Math.min(1, limit / Math.max(width, height), viewport ? viewport.width / width : 1)
      const frame = image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' })
      return { viewport, ratio: width / height, data: frame.toJPEG(action.preview ? 70 : 86).toString('base64') }
    }
    if (tab.operation) throw Error('Wait for the current browser action')
    const operation = tab.operation = new AbortController()
    const check = () => {
      if (ctx.blocked() || operation.signal.aborted || web.isDestroyed() || !pageURL(web.getURL())) throw Error('Browser action stopped')
    }
    let debugging = false
    const send = async (method, args) => {
      check()
      if (!debugging && !tab.transfers) {
        if (web.debugger.isAttached()) throw Error('Browser debugger busy')
        web.debugger.attach('1.3')
        debugging = true
      }
      return web.debugger.sendCommand(method, args)
    }
    const inspect = async op => {
      check()
      const params = JSON.stringify({ ...action, op })
      const code = '(' + inspectPage.toString() + ')(' + params + ')'
      const result = action.frame ? await inspectFrame(send, action.frame, code, op, web)
        : await web.executeJavaScriptInIsolatedWorld(1235, [{ code }])
      check()
      if (!result || result.error) throw Error(result?.error || 'Refresh the page snapshot')
      return result
    }
    try {
      const { type, key } = action
      if (type === 'frames') return await frameList(send)
      if (type === 'capture') {
        const { cssContentSize, cssLayoutViewport } = await send('Page.getLayoutMetrics')
        const rect = action.clip ?? { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height }
        if (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
            rect.x + rect.width > cssContentSize.width + 1 || rect.y + rect.height > cssContentSize.height + 1) {
          throw Error('Clip is outside the document')
        }
        const density = await web.executeJavaScriptInIsolatedWorld(1235, [{ code: 'devicePixelRatio' }])
        const scale = Math.min(1, 8192 / Math.max(rect.width, rect.height), Math.sqrt(12000000 / (rect.width * rect.height))) / density
        const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 84,
          captureBeyondViewport: true, clip: { ...rect, scale } })
        check()
        return { data, viewport: { width: cssLayoutViewport.clientWidth, height: cssLayoutViewport.clientHeight, clip: rect, scale } }
      }
      if (['snapshot', 'locate', 'wait', 'select', 'annotate'].includes(type)) return await inspect(type)
      if (type === 'press') {
        if (!keys.has(key)) throw Error('Unsupported key')
        await inspect('checkKey')
        const keyCode = key.replace(/^Arrow/, '')
        web.sendInputEvent({ type: 'keyDown', keyCode })
        if (key === 'Enter' || key === 'Space') web.sendInputEvent({ type: 'char', keyCode: key === 'Enter' ? '\r' : ' ' })
        web.sendInputEvent({ type: 'keyUp', keyCode })
      } else if (type === 'scroll') {
        const { x, y } = await inspect('scroll')
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: action.x, deltaY: action.y })
        await delay(100)
      } else if (['click', 'doubleClick', 'hover', 'fill', 'drag', 'upload', 'download'].includes(type)) {
        const point = await inspect(type)
        const mouse = async (event, pos, extra = {}) => {
          const { x, y } = pos
          if (event === 'mouseMoved') cursor(pos)
          await send('Input.dispatchMouseEvent', { type: event, x, y, ...extra })
        }
        if (type === 'fill') {
          cursor(point)
          return { ok: true }
        }
        if (type === 'upload') {
          // Use only files selected by the user. Pin both the document
          // and input so a redirect or layout change cannot receive the files.
          const hit = async p => (await send('DOM.getNodeForLocation', { x: Math.floor(p.x), y: Math.floor(p.y) })).backendNodeId
          const backendNodeId = await hit(point)
          const { node } = await send('DOM.describeNode', { backendNodeId })
          if (node.localName !== 'input') throw Error('File input unavailable')
          const origin = web.getURL()
          const multiple = node.attributes.some((name, i) => i % 2 === 0 && name === 'multiple')
          const filePaths = tab.transfers ? await tab.transfers.choose(multiple, operation.signal)
            : (await dialog.showOpenDialog(win, {
              message: 'Upload to ' + new URL(origin).origin,
              properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
            })).filePaths
          check()
          if (!filePaths.length) throw Error('File selection cancelled')
          if (web.getURL() !== origin || await hit(await inspect('upload')) !== backendNodeId) throw Error('File input changed')
          await send('DOM.setFileInputFiles', { backendNodeId, files: filePaths })
          return { selected: filePaths.length }
        }
        const lastDownload = tab.downloads.at(-1)
        let newTabUrl
        tab.onNewTab = url => { newTabUrl ??= url }
        await mouse('mouseMoved', point)
        if (type === 'hover') return { ok: true }
        const drag = type === 'drag'
        let end = point
        if (drag) {
          if (![action.x, action.y].every(Number.isFinite) || action.x < 0 || action.y < 0 ||
              action.x >= point.width || action.y >= point.height) throw Error('Invalid drag destination')
          end = { ...point, x: action.x, y: action.y }
        }
        for (let clickCount = 1; clickCount <= (type === 'doubleClick' ? 2 : 1); clickCount++) {
          await mouse('mousePressed', point, { button: 'left', clickCount, buttons: 1 })
          if (drag) for (let i = 1; i <= 10; i++) {
            await mouse('mouseMoved', { ...end, x: point.x + (end.x - point.x) * i / 10,
              y: point.y + (end.y - point.y) * i / 10 }, { button: 'left', buttons: 1 })
          }
          await mouse('mouseReleased', end, { button: 'left', clickCount })
        }
        await delay(90, undefined, { signal: operation.signal })
        if (type === 'download') {
          for (let i = 0; i < 50 && lastDownload === tab.downloads.at(-1); i++) {
            await delay(100, undefined, { signal: operation.signal })
            check()
          }
          if (lastDownload === tab.downloads.at(-1)) throw Error('No download started')
          const entry = tab.downloads.at(-1)
          for (let i = 0; i < 1500 && entry.status === 'pending'; i++) {
            await delay(100, undefined, { signal: operation.signal })
            check()
          }
          return entry
        }
        if (newTabUrl) return { newTabUrl }
      } else throw Error('Unsupported browser action')
      return { ok: true }
    } finally {
      tab.onNewTab = undefined
      tab.operation = undefined
      if (debugging && !web.isDestroyed() && web.debugger.isAttached()) web.debugger.detach()
    }
  }
}

// Scope every child operation to a frame in this guest. Only fixed inspection
// code runs in the child, isolated from the site's script context.
async function frameList(send) {
  const { frameTree } = await send('Page.getFrameTree')
  const frames = []
  function visit(parent) {
    for (const child of parent.childFrames || []) {
      if (frames.length >= 80) break
      const { id, name, url } = child.frame
      if (!pageURL(url) && !['about:srcdoc', 'about:blank'].includes(url)) continue
      frames.push({ id, name: name?.slice(0, 120), url: url.slice(0, 1000) })
      visit(child)
    }
  }
  visit(frameTree)
  return frames
}

async function inspectFrame(send, frameId, expression, op, web) {
  if (!(await frameList(send)).some(f => f.id === frameId)) throw Error('Frame unavailable. List frames again.')
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'flowx-guest' })
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true })
  if (exceptionDetails) throw Error('Frame navigation interrupted the action')
  const point = result.value
  if (op === 'checkKey') {
    const focused = await send('Runtime.evaluate', { expression: 'document.hasFocus()', contextId: executionContextId, returnByValue: true })
    if (!focused.result.value) throw Error('Focus the frame before using the keyboard')
  }
  if (!Number.isFinite(point?.x) || !Number.isFinite(point.y)) return point
  const { backendNodeId } = await send('DOM.getFrameOwner', { frameId })
  const { model } = await send('DOM.getBoxModel', { backendNodeId })
  const x = point.x + model.content[0], y = point.y + model.content[1]
  const viewport = await web.executeJavaScriptInIsolatedWorld(1235, [{ code: '({width: innerWidth, height: innerHeight})' }])
  if (x < 0 || x >= viewport.width || y < 0 || y >= viewport.height) throw Error('Scroll frame into view')
  return { ...viewport, x, y }
}
