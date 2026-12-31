import { WebContentsView } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const unavailable = () => Error('Video unavailable')

// One foreground capture per workspace. The sender owns no website, preload
// bridge or system capture permission. Closing it releases every media track.
export function mediaSession(ctx, web, input, painting) {
  let active
  function stop() { active?.close() }

  function start(data, signal) {
    const { offer, codecs, token } = data
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token) || (offer !== undefined
      ? typeof offer !== 'string' || !offer || offer.length > 65536 || !offer.includes('m=video ')
      : !Array.isArray(codecs) || !codecs.some(c => c === 'avc1.42E02A' || c === 'vp8'))) throw unavailable()
    stop()
    const root = join(ctx.root, 'plugins/ui-browser')
    const sender = new WebContentsView({ webPreferences: {
      partition: 'flowx-media-' + randomUUID(), preload: join(root, 'media.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    } })
    const media = sender.webContents
    media.setWindowOpenHandler(() => ({ action: 'deny' }))
    media.on('will-navigate', event => event.preventDefault())
    const lifetime = new AbortController()
    const ready = Promise.withResolvers()
    const reads = new Map()
    let timer, index = 0, queued = 0, running = false
    let inputs = Promise.resolve()
    // Retain the view itself until teardown, including during renderer GC.
    const session = active = { sender, token, close, keep, read, live() {
      if (running && !session.displayed) {
        session.displayed = true
        painting(false)
      }
    } }
    function keep() {
      clearTimeout(timer)
      timer = setTimeout(close, 18000)
    }
    function close() {
      if (active !== session) return
      active = undefined
      clearTimeout(timer)
      if (!web.isDestroyed()) web.session.setPermissionRequestHandler((_, _type, callback) => callback(false))
      lifetime.abort()
      ready.reject(unavailable())
      for (const read of reads.values()) read.reject(unavailable())
      reads.clear()
      if (!media.isDestroyed()) media.close({ waitForBeforeUnload: false })
      if (session.displayed && !web.isDestroyed()) painting(true)
    }
    // HTTP/2 can reorder requests. Hand out batches strictly in decode
    // order, with at most three outstanding credits and no unbounded queue.
    async function read({ sequence, slow }, cancel) {
      if (offer || !running || !Number.isSafeInteger(sequence) || reads.has(sequence) ||
          sequence < index || sequence >= index + 3) throw unavailable()
      const pending = { ...Promise.withResolvers(), slow: slow === true }
      reads.set(sequence, pending)
      cancel.addEventListener('abort', close, { once: true })
      try {
        if (sequence === index) media.send('read', pending.slow)
        const packets = await pending.promise
        return { video: Buffer.concat(packets).toString('base64') }
      } finally {
        cancel.removeEventListener('abort', close)
      }
    }
    timer = setTimeout(close, 5000)
    signal.addEventListener('abort', close, { once: true })
    media.once('render-process-gone', close)
    media.once('destroyed', close)
    media.ipc.once('failed', close)
    media.ipc.once('ready', (_, info) => {
      if (active !== session) return
      keep()
      ready.resolve(info)
    })
    media.ipc.on('frames', (_, packets) => {
      if (!reads.has(index)) return
      reads.get(index).resolve(packets)
      reads.delete(index++)
      if (reads.has(index)) media.send('read', reads.get(index).slow)
    })
    media.ipc.on('input', (_, text) => {
      if (!offer || active !== session) return
      if (++queued > 100) return close()
      inputs = inputs.then(() => input(JSON.parse(text), lifetime.signal)).catch(error => {
        if (active === session) media.send('rejected', error.message)
      }).finally(() => { queued-- })
    })
    media.loadFile(join(root, 'media.html')).then(() => {
      if (active !== session) return
      const [w, h] = web.getOwnerBrowserWindow().getContentSize()
      // Keep Retina detail, preserve aspect ratio and respect the AVC level
      // and the even chroma plane dimensions required by VideoToolbox.
      const scale = Math.min(2, 2560 / Math.max(w, h), Math.sqrt(2000000 / (w * h)))
      const pixels = n => 2 * Math.max(1, Math.round(n * scale / 2))
      // Electron asks the captured tab's session for display-capture. A
      // website cannot request as the packaged file origin. Consume the
      // grant once and keep denying all permissions to the actual page.
      web.session.setPermissionRequestHandler((target, permission, reply, details) => {
        const grant = active === session && target === web && permission === 'display-capture' &&
          details.isMainFrame && details.securityOrigin === 'file:///' &&
          details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video'
        if (grant) web.session.setPermissionRequestHandler((_, _type, callback) => callback(false))
        reply(grant)
      })
      media.send('capture', { source: web.getMediaSourceId(media),
        width: pixels(w), height: pixels(h), offer, codecs })
    }).catch(close)
    return ready.promise.then(info => {
      running = true
      return info
    }).finally(() => signal.removeEventListener('abort', close))
  }

  return {
    stop,
    handle(data, signal) {
      if (data.action === 'start') return start(data, signal)
      if (data.action === 'stop') {
        if (active?.token === data.token) stop()
        return
      }
      if (!active || active.token !== data.token) throw unavailable()
      active.keep()
      if (data.action === 'live') return active.live()
      if (data.action === 'read') return active.read(data, signal)
      if (data.action !== 'keep') throw unavailable()
    },
  }
}
