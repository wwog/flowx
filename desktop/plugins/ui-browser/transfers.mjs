import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const limit = 128 * 1024 * 1024

// Use the input's own frame, including for embedded forms. The isolated
// context expires on navigation, even if the frame loads the same URL.
export async function uploadTarget(send, { frameId, backendNodeId }) {
  if (!frameId || !backendNodeId) throw Error('File input unavailable')
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'flowx-upload' })
  async function inspect() {
    const { object } = await send('DOM.resolveNode', { backendNodeId, executionContextId })
    const { objectId } = object
    if (!objectId) throw Error('File input unavailable')
    try {
      const { result } = await send('Runtime.callFunctionOn', {
        objectId, returnByValue: true,
        functionDeclaration: `function () {
          if (this.ownerDocument === document && this.isConnected && this.matches('input[type=file]:enabled')) {
            return { origin: window.origin, multiple: this.multiple }
          }
        }`,
      })
      if (!/^https?:\/\//.test(result.value?.origin)) throw Error('File input unavailable')
      return result.value
    } finally { await send('Runtime.releaseObject', { objectId }).catch(() => {}) }
  }
  const { origin, multiple } = await inspect()
  return { frameId, origin, multiple, async commit(files) {
    const current = await inspect()
    if (current.origin !== origin || current.multiple !== multiple || (!multiple && files.length > 1)) {
      throw Error('File input changed')
    }
    await send('DOM.setFileInputFiles', { backendNodeId, files })
  } }
}

// No client, page or model supplies a Mac path. Keep the staged files in
// a private temporary directory until the tab closes (File objects are lazy).
export function transfers(tab, notify, signal) {
  const { web } = tab
  const downloads = new Map()
  let staging, picker, total = 0
  const directory = () => staging ??= mkdtemp(join(tmpdir(), 'flowx-browser-'))
  function cancel() { picker?.finish([]) }
  signal.addEventListener('abort', () => {
    cancel()
    for (const file of downloads.values()) file.item?.cancel()
    staging?.then(path => rm(path, { recursive: true, force: true })).catch(() => {})
  }, { once: true })
  web.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) cancel()
  })

  function choose({ frameId, origin, multiple }, abort) {
    if (signal.aborted || picker || abort?.aborted) throw Error('File selection unavailable')
    return new Promise(resolve => {
      const timer = setTimeout(cancel, 180000)
      picker = { id: randomUUID(), frameId, origin, multiple, files: [], finish(paths) {
        clearTimeout(timer)
        abort?.removeEventListener('abort', cancel)
        picker = undefined
        notify()
        resolve(paths)
      } }
      abort?.addEventListener('abort', cancel, { once: true })
      notify()
    })
  }
  // Offscreen pages do not have a visible system picker. Intercept the
  // Chromium request and pin its exact input until the user responds.
  const debug = web.debugger
  debug.attach('1.3')
  const ready = web.loadURL('about:blank').then(() => debug.sendCommand('Page.enable')).then(() => debug.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true }))
  debug.on('message', async (_, method, event) => {
    if (picker && ((method === 'Page.frameNavigated' && event.frame.id === picker.frameId) ||
        (method === 'Page.frameDetached' && event.frameId === picker.frameId))) cancel()
    if (method !== 'Page.fileChooserOpened' || !event.backendNodeId || picker) return
    const document = tab.document
    try {
      const target = await uploadTarget((method, args) => debug.sendCommand(method, args), event)
      if (document !== tab.document || target.multiple !== (event.mode === 'selectMultiple')) return
      const files = await choose(target)
      if (!signal.aborted && document === tab.document && files.length) {
        await target.commit(files)
      }
    } catch { /* closed or navigated while choosing */ }
  })

  async function upload({ key, index, name, offset, data, complete, dismiss }) {
    const target = picker
    if (!target || target.id !== key) throw Error('File selection expired')
    if (dismiss) return cancel()
    if (target.busy) throw Error('File selection busy')
    if (complete) {
      target.finish(target.files.map(file => file.path))
      return
    }
    if (!Number.isInteger(index) || index < 0 || index > target.files.length || index >= (target.multiple ? 16 : 1) ||
        typeof name !== 'string' || !name || /[/\\\0]/.test(name) || name === '.' || name === '..' || Buffer.byteLength(name) > 255 ||
        typeof data !== 'string' || data.length > 240000) throw Error('Invalid upload')
    const bytes = Buffer.from(data, 'base64')
    if (total + bytes.length > limit) throw Error('128 MiB limit')
    target.busy = true
    try {
      let file = target.files[index]
      if (!file) {
        const folder = join(await directory(), randomUUID())
        await mkdir(folder)
        file = { path: join(folder, name), offset: 0 }
        target.files.push(file)
      }
      if (picker !== target || file.offset !== offset) throw Error('File selection expired')
      await appendFile(file.path, bytes, { mode: 0o600 })
      total += bytes.length
      file.offset += bytes.length
    } finally { target.busy = false }
  }
  function download(item) {
    if (signal.aborted || item.getTotalBytes() > limit || downloads.size >= 10 || !folder) {
      item.cancel()
      return
    }
    const key = randomUUID()
    const path = join(folder, key)
    item.setSavePath(path)
    const file = { item, path }
    downloads.set(key, file)
    item.on('updated', () => { if (item.getReceivedBytes() > limit) item.cancel() })
    item.once('done', (_, status) => {
      file.item = undefined
      if (status === 'completed') file.info = { key, name: item.getFilename(), size: item.getReceivedBytes() }
      else downloads.delete(key)
      notify()
    })
  }
  let folder
  async function read({ key, offset, dismiss }) {
    const entry = downloads.get(key)
    if (!entry?.info) throw Error('Download expired')
    if (dismiss) {
      downloads.delete(key)
      notify()
      await rm(entry.path, { force: true })
      return
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.info.size) throw Error('Invalid offset')
    const fd = await open(entry.path, 'r')
    try {
      const { buffer, bytesRead } = await fd.read({ length: Math.min(512 * 1024, entry.info.size - offset), position: offset,
        buffer: Buffer.alloc(512 * 1024) })
      return { data: buffer.subarray(0, bytesRead).toString('base64') }
    } finally { await fd.close() }
  }
  return {
    ready: Promise.all([ready, directory().then(path => { folder = path })]),
    choose, download, upload, read,
    info: () => ({
      picker: picker && { key: picker.id, multiple: picker.multiple, origin: picker.origin },
      download: [...downloads.values()].find(file => file.info)?.info,
    }),
  }
}
