import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises'
import { hash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, matchesGlob, relative } from 'node:path'
import { directoryRead, HttpError } from '@flowx/server'

export function pathOf(value: unknown = homedir()) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0') || value.length > 4096) {
    throw new HttpError(400, 'RESOURCE_PATH', '请输入主机上的绝对路径')
  }
  return value
}

const images: Record<string, string> = {
  '.png': 'png', '.gif': 'gif', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.avif': 'avif',
  '.bmp': 'bmp', '.ico': 'x-icon', '.tif': 'tiff', '.tiff': 'tiff', '.apng': 'apng',
}
const media: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.pdf': 'application/pdf', '.zip': 'application/zip',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/ogg', '.weba': 'audio/webm',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.ogv': 'video/ogg', '.m4v': 'video/mp4',
}
const textLimit = 2 * 1024 * 1024
const saving = new Set<string>()
const conflict = () => new HttpError(409, 'FILE_CHANGED', '文件已更改。请先复制你的修改，再重新加载文件。')

async function replaceText(path: string, info: BigIntStats, updated: Buffer) {
  // Stage beside the resolved file so a symlink stays a symlink and failed writes leave the old bytes intact.
  if (info.nlink !== 1n) throw new HttpError(409, 'FILE_LINKED', '文件有多个硬链接，请另存为副本')
  const target = await realpath(path)
  const temp = join(dirname(target), '.flowx-' + randomUUID())
  const copy = await open(temp, 'wx', 0o600)
  try {
    try {
      await copy.writeFile(updated)
      const created = await copy.stat({ bigint: true })
      if (created.uid !== info.uid || created.gid !== info.gid) await copy.chown(Number(info.uid), Number(info.gid))
      await copy.chmod(Number(info.mode & 0o777n))
      await copy.sync()
    } finally {
      await copy.close()
    }
    if (await realpath(path).catch(() => null) !== target) throw conflict()
    const current = await lstat(target, { bigint: true }).catch(() => null)
    if (!current || current.dev !== info.dev || current.ino !== info.ino || current.ctimeNs !== info.ctimeNs ||
        current.mtimeNs !== info.mtimeNs || current.size !== info.size) throw conflict()
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

export async function file(body: Record<string, unknown>, save: boolean) {
  if (typeof body.path !== 'string') throw new HttpError(400, 'RESOURCE_PATH', '请选择文件')
  const path = pathOf(body.path)
  const ext = extname(path).toLowerCase()
  const image = images[ext]
  const imageOnly = !save && body.imageOnly === true
  if (imageOnly && !image && ext !== '.svg') throw new HttpError(415, 'FILE_TYPE', '不支持的图片格式')
  const mime = media[ext]
  const limit = mime ? 24 * 1024 * 1024 : image ? 12 * 1024 * 1024 : textLimit
  const tooBig = () => new HttpError(413, 'FILE_SIZE', '文件过大，预览上限为 ' + limit / 1024 / 1024 + ' MiB')
  if (save && (image || mime || typeof body.content !== 'string' || typeof body.version !== 'string')) {
    throw new HttpError(400, 'FILE_CONTENT', '只能保存已打开的文本文件')
  }
  if (save && Buffer.byteLength(body.content as string) > limit) throw tooBig()
  const handle = await open(path, (save ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NONBLOCK |
    (imageOnly ? constants.O_NOFOLLOW : 0))
    .catch(() => { throw new HttpError(404, 'FILE_MISSING', '无法打开文件，请检查路径和权限') })
  let lock: string | undefined
  try {
    const info = await handle.stat({ bigint: true })
    if (!save && info.isDirectory()) return { directory: true }
    if (!info.isFile()) throw new HttpError(400, 'FILE_TYPE', '请选择普通文件')
    if (info.size > limit) throw tooBig()
    if (save) {
      const key = info.dev + ':' + info.ino
      if (saving.has(key)) throw conflict()
      saving.add(key)
      lock = key
    }
    const buffer = Buffer.alloc(Number(info.size))
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) throw conflict()
      offset += bytesRead
    }
    if (image || imageOnly) return { image: 'data:image/' + (image || 'svg+xml') + ';base64,' + buffer.toString('base64') }
    if (mime) return { mime, base64: buffer.toString('base64') }
    const version = hash('sha256', buffer)
    const content = buffer.toString('utf8')
    if (content.includes('\0') || !buffer.equals(Buffer.from(content))) {
      throw new HttpError(415, 'FILE_ENCODING', '无法预览二进制文件或非 UTF-8 文本')
    }
    if (save) {
      if (version !== body.version) throw conflict()
      const updated = Buffer.from(body.content as string)
      await replaceText(path, info, updated)
      return { version: hash('sha256', updated) }
    }
    return { content, version }
  } finally {
    if (lock) saving.delete(lock)
    await handle.close()
  }
}

export async function search(body: Record<string, unknown>, signal: AbortSignal) {
  const root = await realpath(pathOf(body.cwd)).catch(() => { throw new HttpError(404, 'DIRECTORY_MISSING', '找不到文件夹') })
  if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 512) {
    throw new HttpError(400, 'SEARCH_QUERY', '请输入文件名')
  }
  const contents = body.contents === true
  const mask = body.mask
  if (contents && (body.query.length > 256 || /[\n\r]/.test(body.query))) {
    throw new HttpError(400, 'SEARCH_QUERY', '请输入不超过 256 个字符的单行内容')
  }
  if (mask != null && (typeof mask !== 'string' || mask.length > 80 || !/^[\w*?.-]*$/.test(mask))) {
    throw new HttpError(400, 'SEARCH_MASK', '请输入文件类型，如 *.ts')
  }
  const needle = (contents ? body.query : body.query.trim().normalize()).toLowerCase()
  let remaining = 32 * 1024 * 1024
  const limit = contents ? 100 : 60
  const directories = [root]
  const entries = []
  let budget = 15000
  for (let i = 0; i < directories.length; i++) {
    signal.throwIfAborted()
    const dir = await directoryRead(() => opendir(directories[i]), signal).catch(error => {
      if (signal.aborted || error instanceof HttpError) throw error
      return null
    })
    if (!dir) continue
    for await (const entry of dir) {
      signal.throwIfAborted()
      if (--budget < 0 || entries.length >= limit) return { entries, truncated: true }
      const skip = entry.name === 'node_modules' || entry.name === '.git'
      if ((contents || body.hidden !== true) && (skip || entry.name.startsWith('.'))) continue
      const path = join(directories[i], entry.name)
      const name = relative(root, path)
      if (entry.isDirectory() && !skip) directories.push(path)
      if (contents) {
        if (!entry.isFile() || mask && !matchesGlob(entry.name, mask)) continue
        // Recheck the opened descriptor. Never follow links, block on FIFOs or read unbounded data.
        const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => null)
        if (!handle) continue
        try {
          const info = await handle.stat()
          if (!info.isFile() || info.size > textLimit) continue
          if ((remaining -= info.size) < 0) return { entries, truncated: true }
          const bytes = Buffer.alloc(info.size)
          const { bytesRead } = await handle.read(bytes)
          if (bytesRead !== info.size || bytes.includes(0)) continue
          const text = bytes.toString('utf8')
          if (!text.toLowerCase().includes(needle)) continue
          let line = 0
          for (const value of text.split('\n')) {
            line++
            const column = value.toLowerCase().indexOf(needle)
            if (column < 0) continue
            if (entries.length >= limit) return { entries, truncated: true }
            const excerpt = value.slice(Math.max(0, column - 45), column + needle.length + 100).trim()
            entries.push({ path, name, line, column, length: needle.length, excerpt })
          }
        } catch {
          // An unreadable or disappearing file must not discard the other results.
        } finally {
          await handle.close()
        }
      } else if ((entry.isDirectory() || entry.isFile()) && name.normalize().toLowerCase().includes(needle)) {
        entries.push({ name, path, directory: entry.isDirectory() })
      }
    }
  }
  return { entries, truncated: false }
}
