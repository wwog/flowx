import { fileBase64 } from '@flowx/client-modules/ui'
import { h } from './ui.js'
import { t } from './locale.js'

export function download(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

export function transfers(node, send, fail, signal) {
  const picker = h('input', { type: 'file', hidden: true })
  const text = h('span')
  const action = h('button', { type: 'button' })
  const dismiss = h('button', { type: 'button', text: t('取消') })
  const bar = h('div', { class: 'rb-transfer', hidden: true }, text, picker, action, dismiss)
  node.firstElementChild.after(bar)
  let key
  return ({ picker: request, download: file }) => {
    const next = request?.key || file?.key
    if (key === next) return
    key = next
    bar.hidden = !key
    if (!key) return
    const op = request ? 'upload' : 'download'
    const cancel = () => send({ op, key: next, dismiss: true, complete: true }).catch(e => fail(e.message))
    action.disabled = false
    dismiss.onclick = cancel
    async function run(fn) {
      action.disabled = true
      try { await fn() }
      catch (e) {
        if (key === next && !signal.aborted) {
          fail(e.message)
          if (request) await cancel()
          else action.disabled = false
        }
      }
    }
    if (request) {
      text.textContent = t('上传到 ') + request.origin
      picker.multiple = request.multiple
      picker.value = ''
      picker.oncancel = cancel
      action.textContent = t('选择文件')
      action.onclick = () => picker.click()
      picker.onchange = () => run(async () => {
        const files = Array.from(picker.files)
        if (files.length > 16 || files.reduce((n, f) => n + f.size, 0) > 128 * 1024 * 1024) throw Error(t('最多 16 个文件，合计 128 MiB'))
        for (const [index, file] of files.entries()) {
          const step = 168 * 1024
          for (let offset = 0; offset < Math.max(1, file.size); offset += step) {
            if (signal.aborted || key !== next) return
            const data = await fileBase64(file.slice(offset, offset + step))
            await send({ op, key, index, name: file.name, offset, data })
            action.textContent = Math.min(100, Math.round((offset + step) * 100 / Math.max(1, file.size))) + '%'
          }
        }
        if (key === next) await send({ op, key, complete: true })
      })
    } else {
      action.textContent = t('下载')
      text.textContent = file.name
      action.onclick = () => run(async () => {
        const chunks = []
        for (let offset = 0; offset < file.size;) {
          if (signal.aborted || key !== next) return
          const { data } = await send({ op, key, offset })
          const chunk = Uint8Array.from(atob(data), char => char.charCodeAt(0))
          if (!chunk.length) throw Error(t('下载中断'))
          chunks.push(chunk)
          offset += chunk.length
          action.textContent = Math.round(offset * 100 / file.size) + '%'
        }
        if (key === next) {
          download(new Blob(chunks), file.name)
          await cancel()
        }
      })
    }
  }
}
