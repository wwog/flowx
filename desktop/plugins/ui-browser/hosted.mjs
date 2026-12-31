import { BrowserWindow } from 'electron'
import { createInterface } from 'node:readline'
import { sendReply } from '../../../packages/resource-browser/src/browser-wire.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { configure, isolatedTab, pageState } from '../resource-page/main.mjs'
import { pageURL, validId } from '../../src/policy.ts'
import { browserSession } from './session.js'
import { transfers } from './transfers.mjs'
import { userInput } from './input.mjs'
import { mediaSession } from './media.mjs'
import { videoSettings } from './quality.mjs'

// The pipe is inherited by the managed host. Workbench requests cannot choose
// the workspace, protocol or operation id used on this side of the boundary.
export function hostedPages(ctx, execute) {
  ctx.channels.set('FLOWX_DESKTOP_BROWSER_FD', pipe => {
    const rooms = new Map()
    const lines = createInterface({ input: pipe })
    const stop = () => {
      for (const room of rooms.values()) room.dispose()
      rooms.clear()
      lines.close()
    }
    ctx.events.once('shutdown', stop)
    pipe.once('close', stop)
    pipe.on('error', () => pipe.destroy())
    lines.on('error', stop)
    lines.on('line', line => {
      let message
      try { message = JSON.parse(line) } catch { return stop() }
      const { workspace, kind, id, data } = message
      let room = rooms.get(workspace)
      if (kind === 'dispose') {
        room?.dispose()
        rooms.delete(workspace)
        return
      }
      if (kind === 'cancel') return room?.cancel(id)
      if (kind === 'user' && data.op === 'connect' && !room) {
        room = workspaceBrowser(ctx, execute)
        rooms.set(workspace, room)
      }
      function reply(result, error) {
        if (pipe.writable) sendReply(pipe, { id, result, error })
      }
      if (!room || ctx.blocked()) return reply(null, '浏览器已断开')
      room.handle(kind, id, data).then(result => reply(result), error => reply(null, error.message))
    })
  })
}

function changes() {
  const listeners = new Set()
  let version = 0
  return {
    get version() { return version },
    emit() {
      version++
      for (const done of listeners) done()
    },
    async wait(since, signal) {
      if (since !== version || signal.aborted) return
      await new Promise(resolve => {
        const timer = setTimeout(done, 10000)
        function done() {
          clearTimeout(timer)
          listeners.delete(done)
          signal.removeEventListener('abort', done)
          resolve()
        }
        signal.addEventListener('abort', done)
        listeners.add(done)
      })
    },
  }
}

function workspaceBrowser(ctx, execute) {
  const lifetime = new AbortController()
  const pending = new Map()
  const pages = new Map()
  const updates = changes()
  let current, focus = 0, english = false
  const browser = {
    pages: () => [...pages.values()].filter(page => pageURL(page.view.info().url)),
    visiblePage: () => current,
    createPage: url => create(randomUUID(), url),
  }
  const controller = browserSession({
    browser, native: (tab, action) => execute(tab.page.native, action), signal: lifetime.signal,
    t: (zh, en) => english ? en : zh, frame: () => delay(32), previews: false,
  })
  controller.state.subscribe(updates.emit)

  function select(page) {
    if (current === page) return
    const previous = current
    current = page
    previous?.media.stop()
    previous?.visibility?.(false)
    page?.visibility?.(true)
    updates.emit()
  }
  function create(id, url) {
    if (!validId(id) || pages.has(id) || (url && !pageURL(url))) throw Error('无效的网页标签')
    if (pages.size >= 24) throw Error('浏览器标签过多，请关闭部分网页')
    const tab = isolatedTab(id)
    const win = new BrowserWindow({ show: false, width: 1280, height: 720, useContentSize: true, frame: false,
      webPreferences: {
        session: tab.session, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, navigateOnDragDrop: false, disableDialogs: true, backgroundThrottling: false,
      } })
    const web = tab.web = win.webContents
    tab.pointer = controller.pointer
    const frames = changes()
    const abort = new AbortController()
    const signal = abort.signal
    let size = { width: 1280, height: 720, zoom: 1 }, override
    function resize() {
      if (signal.aborted) return
      const { width, height, zoom = 1 } = override || size
      if (web.getZoomFactor() !== zoom) web.setZoomFactor(zoom)
      const [w, h] = win.getContentSize()
      if (w !== width || h !== height) win.setContentSize(width, height)
    }
    const view = {
      guestId: id, signal,
      info: () => pageState(tab),
      invoke: action => ctx.pageAction(tab, action),
      onVisibility(listener) {
        page.visibility = listener
        listener(current === page)
        return () => { page.visibility = null }
      },
      layout() {},
      viewport(value) { override = value; resize(); updates.emit() },
    }
    let reduceRate, streaming = false
    const page = {
      view, native: tab, frames, target: url,
      media: mediaSession(ctx, web, (events, cancel) => input(page, events, cancel), (enabled, fps) => {
        streaming = !enabled
        clearTimeout(reduceRate)
        reduceRate = undefined
        if (enabled) {
          web.startPainting()
          web.invalidate()
          page.painting()
        } else {
          web.setFrameRate(fps)
          web.stopPainting()
          page.image = undefined
        }
      }),
      painting(fps = 24) {
        if (streaming) return
        if (web.getFrameRate() !== fps) web.setFrameRate(fps)
        clearTimeout(reduceRate)
        reduceRate = setTimeout(() => {
          reduceRate = undefined
          if (!signal.aborted) web.setFrameRate(2)
        }, 2000)
      },
      get override() { return override },
      resize(next) { size = next; resize() },
      show() { focus++; select(page); updates.emit() },
      close() {
        if (signal.aborted) return
        pages.delete(id)
        page.media.stop()
        clearTimeout(reduceRate)
        abort.abort()
        if (current === page) select()
        frames.emit()
        if (!win.isDestroyed()) win.destroy()
        updates.emit()
      },
    }
    // Offscreen Chromium can reject capturePage while its bitmap sink is
    // paused. Request a fresh full-resolution paint only for explicit captures.
    tab.capture = async () => {
      if (!streaming) page.painting()
      const next = frames.wait(frames.version, AbortSignal.timeout(1500))
      web.startPainting()
      web.invalidate()
      await next
      const image = page.image
      if (streaming && !signal.aborted) {
        web.stopPainting()
        page.image = undefined
      }
      if (!image) throw Error('No browser frame')
      return image
    }
    pages.set(id, page)
    configure(ctx, null, tab)
    tab.transfers = transfers(tab, updates.emit, signal)
    web.once('destroyed', page.close)
    web.once('render-process-gone', page.close)
    page.painting()
    web.on('paint', (_event, _rect, image) => {
      if (image.isEmpty()) return
      page.image = image
      frames.emit()
    })
    web.on('cursor-changed', (_event, value) => {
      if (page.cursor !== value) { page.cursor = value; updates.emit() }
    })
    for (const event of ['did-start-loading', 'did-stop-loading', 'did-navigate-in-page', 'page-title-updated']) {
      web.on(event, updates.emit)
    }
    web.on('did-navigate', (_, url) => {
      if (pageURL(url)) page.target = undefined
      resize()
      updates.emit()
    })
    web.on('did-fail-load', (_e, code, error, target, main) => {
      if (main && code !== -3 && pageURL(target)) { page.failure = error; updates.emit() }
    })
    web.on('did-start-loading', () => { page.failure = undefined })
    view.ready = tab.transfers.ready.then(() => {
      if (url && !signal.aborted) return view.invoke({ type: 'navigate', url })
    })
    view.ready.catch(() => page.close())
    updates.emit()
    return page
  }

  function snapshot() {
    return { version: updates.version, current: current?.view.guestId, focus, pages: [...pages.values()].map(page => {
      const tab = controller.owner(page)
      const info = page.view.info()
      // The automation controller can request focus before the first commit.
      // Publish the destination immediately, without exposing the blank guest.
      if (page.target && !pageURL(info.url)) {
        Object.assign(info, { url: page.target, title: new URL(page.target).host, loading: true })
      }
      return { ...info, ...page.native.transfers.info(), id: page.view.guestId, failure: page.failure, cursor: page.cursor, override: page.override,
        agent: tab && { ...tab.display, title: tab.title, chat: tab.chat } }
    }) }
  }

  function input(page, events, signal) {
    const { web, document } = page.native
    return userInput(web, events, () => {
      const owner = controller.owner(page)
      if (signal.aborted || ctx.blocked() || page !== current || !pageURL(web.getURL()) || page.native.document !== document ||
          (owner?.session && !owner.paused)) throw Error('请先接管浏览器')
    })
  }

  async function user(data, signal) {
    const { op, id, action, chat } = data
    if (op === 'connect') { english = data.english === true; return snapshot() }
    if (op === 'watch') { await updates.wait(data.version, signal); return snapshot() }
    if (op === 'create') {
      const page = create(id)
      if (data.visible) select(page)
      await page.view.ready
      return {}
    }
    const page = pages.get(id)
    if (op === 'visible' && !id) { select(); return {} }
    if (op === 'context') {
      if (typeof data.text !== 'string') throw Error('Invalid reference')
      return controller.state.context(chat, data.text)
    }
    if (!page && op === 'close') return
    if (!page) throw Error('网页标签已关闭')
    const tab = controller.owner(page)
    const { web } = page.native
    switch (op) {
      case 'close': return page.close()
      case 'visible': return select(page)
      case 'toggle':
        if (tab?.session && tab.session === data.session && tab.paused === data.paused) controller.state.toggle(tab.id)
        return
      case 'mention': {
        const mention = await controller.state.mention(page, chat)
        return { mention, title: controller.state.titles[mention.slice(9, -1)] }
      }
      case 'annotate': {
        if (current !== page || tab && (tab.chat !== chat || tab.userOwned)) throw Error('网页已变化')
        const region = data.region
        if (region) {
          const { x, y, width, height } = region
          if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
            x + width > 1.00001 || y + height > 1.00001) throw Error('Invalid region')
          return execute(page.native, { type: 'capture', region: { x, y, width, height } })
        }
        const { x, y } = data.target
        if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw Error('Invalid position')
        return execute(page.native, { type: 'annotate', target: { x, y } })
      }
      case 'resize': {
        const { width, height, zoom } = data
        if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
          !Number.isFinite(zoom) || zoom < .1 || zoom > 5) throw Error('Invalid viewport')
        page.resize({ width, height, zoom })
        return
      }
      case 'input': return input(page, data.events, signal)
      case 'video':
        if (data.action === 'stop' && current !== page) return
        if (current !== page || !pageURL(web.getURL())) throw Error('Video unavailable')
        return page.media.handle(data, signal)
      case 'page':
        if (!['navigate', 'back', 'forward', 'reload', 'stop', 'state', 'favicon', 'find'].includes(action?.type)) break
        if (tab?.session && !tab.paused && !['state', 'favicon', 'find'].includes(action.type)) throw Error('请先接管浏览器')
        return page.view.invoke(action)
      case 'upload': return page.native.transfers.upload(data)
      case 'download': return page.native.transfers.read(data)
      case 'print':
        return { pdf: (await web.printToPDF({ printBackground: true })).toString('base64') }
      case 'screenshot': {
        const image = page.image ?? await page.native.capture()
        if (image.isEmpty()) throw Error('网页尚未加载')
        return { png: image.toPNG().toString('base64') }
      }
      case 'frame': {
        const { quality, fps } = videoSettings(data)
        page.painting(data.preview ? 4 : data.connecting ? 6 : Math.min(fps, 24))
        await page.frames.wait(page.image ? data.since : page.frames.version, signal)
        const frame = page.frames.version
        if (!page.image || frame === data.since || signal.aborted || page.view.signal.aborted) return { frame }
        if (data.preview && (!tab || tab.paused || tab.session !== data.session)) return { frame }
        let image = page.image
        const { width, height } = image.getSize()
        const limit = data.preview ? 720 : data.connecting ? 1280 : quality === 'sd' ? 960 : quality === 'hd' ? 1440 : 2048
        const factor = Math.min(1, limit / Math.max(width, height))
        if (factor < 1 || image.getScaleFactors().some(n => n > 1)) {
          image = image.resize({ width: Math.max(1, Math.round(width * factor)), quality: 'good' })
        }
        return { frame, jpeg: image.toJPEG(data.preview ? 68 : data.connecting ? 76 : quality === 'ultra' ? 92 : quality === 'sd' ? 74 : 86) }
      }
    }
    throw Error('Unsupported browser command')
  }

  return {
    async handle(kind, id, data) {
      const request = new AbortController()
      pending.set(id, request)
      try {
        if (kind === 'user') return await user(data, request.signal)
        if (kind !== 'agent') throw Error('Unknown caller')
        if (data.command.action === 'end') return controller.finishTurn(data)
        request.signal.addEventListener('abort', () => {
          controller.cancel(data.id)
          if (!controller.sessions.get(data.session)?.paused) controller.end(data.session)
        }, { once: true })
        const result = await controller.execute(data)
        if (result?.error) throw Error(result.error)
        return result
      } finally { pending.delete(id) }
    },
    cancel(id) { pending.get(id)?.abort() },
    dispose() {
      lifetime.abort()
      for (const request of pending.values()) request.abort()
      controller.dispose()
      for (const page of pages.values()) page.close()
    },
  }
}
