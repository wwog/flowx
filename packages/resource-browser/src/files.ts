import { constants } from 'node:fs'
import { open, opendir, realpath } from 'node:fs/promises'
import { hash } from 'node:crypto'
import { homedir } from 'node:os'
import { extname, isAbsolute, join, relative } from 'node:path'
import { HttpError } from '@flowx/server'

export function pathOf(value: unknown = homedir()) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0') || value.length > 4096) {
    throw new HttpError(400, 'RESOURCE_PATH', '请输入主机上的绝对路径')
  }
  return value
}

const images: Record<string, string> = {
  '.png': 'png', '.gif': 'gif', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.avif': 'avif',
}
const textLimit = 2 * 1024 * 1024
const saving = new Set<string>()

export async function file(body: Record<string, unknown>, save: boolean) {
  if (typeof body.path !== 'string') throw new HttpError(400, 'RESOURCE_PATH', '请选择文件')
  const path = pathOf(body.path)
  const conflict = () => new HttpError(409, 'FILE_CHANGED', '文件已更改。请先复制你的修改，再重新加载文件。')
  const image = images[extname(path).toLowerCase()]
  const limit = image ? 12 * 1024 * 1024 : textLimit
  const tooBig = () => new HttpError(413, 'FILE_SIZE', '文件过大，预览上限为 ' + limit / 1024 / 1024 + ' MiB')
  if (save && (image || typeof body.content !== 'string' || typeof body.version !== 'string')) {
    throw new HttpError(400, 'FILE_CONTENT', '只能保存已打开的文本文件')
  }
  if (save && Buffer.byteLength(body.content as string) > limit) throw tooBig()
  const handle = await open(path, (save ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NONBLOCK)
    .catch(() => { throw new HttpError(404, 'FILE_MISSING', '无法打开文件，请检查路径和权限') })
  let lock: string | undefined
  try {
    const info = await handle.stat()
    if (!save && info.isDirectory()) return { directory: true }
    if (!info.isFile()) throw new HttpError(400, 'FILE_TYPE', '请选择普通文件')
    if (info.size > limit) throw tooBig()
    if (save) {
      const key = info.dev + ':' + info.ino
      if (saving.has(key)) throw conflict()
      saving.add(key)
      lock = key
    }
    const buffer = Buffer.alloc(info.size)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) throw conflict()
      offset += bytesRead
    }
    if (image) return { image: 'data:image/' + image + ';base64,' + buffer.toString('base64') }
    const version = hash('sha256', buffer)
    const content = buffer.toString('utf8')
    if (content.includes('\0') || !buffer.equals(Buffer.from(content))) {
      throw new HttpError(415, 'FILE_ENCODING', '无法预览二进制文件或非 UTF-8 文本')
    }
    if (save) {
      if (version !== body.version || (await handle.stat()).size !== buffer.length) throw conflict()
      const updated = Buffer.from(body.content as string)
      await handle.writeFile(updated)
      await handle.truncate(updated.length)
      return { version: hash('sha256', updated) }
    }
    return { content, version }
  } finally {
    if (lock) saving.delete(lock)
    await handle.close()
  }
}

// Bound a name search even when the selected folder is the entire home directory.
export async function search(body: Record<string, unknown>, signal: AbortSignal) {
  const root = await realpath(pathOf(body.cwd)).catch(() => { throw new HttpError(404, 'DIRECTORY_MISSING', '找不到文件夹') })
  if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 512) {
    throw new HttpError(400, 'SEARCH_QUERY', '请输入文件名')
  }
  const needle = body.query.trim().normalize().toLowerCase()
  const directories = [root]
  const entries = []
  let budget = 15000
  for (let i = 0; i < directories.length; i++) {
    signal.throwIfAborted()
    const dir = await opendir(directories[i]).catch(() => null)
    if (!dir) continue
    for await (const entry of dir) {
      signal.throwIfAborted()
      if (--budget < 0 || entries.length >= 60) return { entries, truncated: true }
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = join(directories[i], entry.name)
      const name = relative(root, path)
      if (entry.isDirectory()) directories.push(path)
      if ((entry.isDirectory() || entry.isFile()) && name.normalize().toLowerCase().includes(needle)) {
        entries.push({ name, path, directory: entry.isDirectory() })
      }
    }
  }
  return { entries, truncated: false }
}
