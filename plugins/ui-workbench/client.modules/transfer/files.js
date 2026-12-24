import { apiRequest } from '@flowx/client-modules/ui'

// The DataTransfer store is readable only during the drop event.
export function droppedFiles(transfer) {
  const entries = [...(transfer.items || [])].filter(item => item.kind === 'file').map(item =>
    item.webkitGetAsEntry?.() || item.getAsFile?.()).filter(Boolean)
  return entries.length ? entries : [...transfer.files]
}

async function readDirectory(directory, signal) {
  const files = []
  let total = 0
  async function visit(folder, prefix) {
    const reader = folder.createReader()
    for (;;) {
      signal.throwIfAborted()
      const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
      if (!entries.length) break
      for (const entry of entries) {
        signal.throwIfAborted()
        if (entry.name.startsWith('.')) continue
        const path = prefix + entry.name
        if (entry.isDirectory) {
          await visit(entry, path + '/')
          continue
        }
        const file = await readEntry(entry)
        total += file.size
        if (files.length >= 4000 || total > 16 * 1024 * 1024) throw new Error('单个插件限 4000 个文件、16 MiB')
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
        files.push({ path, contentBase64: btoa(binary) })
      }
    }
  }
  await visit(directory, '')
  if (!files.some(file => file.path === 'plugin.json')) throw new Error('请拖入根目录包含 plugin.json 的插件文件夹')
  return files
}

function readEntry(entry) {
  return entry.isFile ? new Promise((resolve, reject) => entry.file(resolve, reject)) : entry
}

export function post(path, body, signal) {
  return apiRequest(path, { method: 'POST', body, signal })
}

export async function checkCanvas(item, signal) {
  const { check } = await post('/workflows/preview', item.spec, signal)
  item.check = check
  if (item.saved) item.saved.check = check
}

export async function inspectFiles(entries, signal) {
  const items = []
  const fingerprints = new Map()
  async function plugin(data, source) {
    const item = { kind: 'plugin', name: source, source }
    try {
      if (!Array.isArray(data?.files)) throw new Error('插件包缺少文件列表')
      // Never forward a supplied path, URL, identity or approval token to the installer.
      const preview = await post('/plugins/preview/local', { files: data.files }, signal)
      if (!preview.fingerprint) throw new Error('未取得插件指纹')
      const existing = fingerprints.get(preview.fingerprint)
      if (existing) {
        existing.source += '、' + source
        return
      }
      fingerprints.set(preview.fingerprint, item)
      Object.assign(item, { name: preview.plugin.name, files: data.files, preview })
    } catch (error) {
      item.invalid = error.message
    }
    items.push(item)
  }
  for (const entry of entries) {
    signal.throwIfAborted()
    const source = entry.name
    try {
      if (entry.isDirectory) {
        await plugin({ files: await readDirectory(entry, signal) }, source)
        continue
      }
      const file = await readEntry(entry)
      const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
      if (data?.graph) {
        const { plugins = [], ...spec } = data
        if (!Array.isArray(plugins)) throw new Error('工作流附带的插件列表无效')
        const item = { kind: 'workflow', name: spec.title || spec.id, spec, source }
        await checkCanvas(item, signal)
        items.push(item)
        for (const pkg of plugins) {
          signal.throwIfAborted()
          await plugin(pkg, source)
        }
      } else if (Array.isArray(data?.files)) {
        await plugin(data, source)
      } else if (source === 'plugin.json') {
        throw new Error('清单不含插件源码，请拖入完整插件目录或导出的插件文件')
      } else {
        throw new Error('未识别到工作流或插件文件')
      }
    } catch (error) {
      const invalid = error instanceof SyntaxError ? '文件不是有效的 JSON'
        : error.code === 'INVALID_GRAPH' ? '请检查工作流文件格式和连线（' + error.message + '）' : error.message
      items.push({ kind: 'error', source, name: source, invalid })
    }
  }
  // Stable ordering preserves the service dependencies recorded by the exporter.
  return items.sort((a, b) => Number(b.kind === 'plugin') - Number(a.kind === 'plugin'))
}
