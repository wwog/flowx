import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { Context } from '@flowx/kernel'
import { directoryRead, HttpError } from '@flowx/server'

export const inject = ['server']

const pageSize = 200
const names = new Intl.Collator('zh-CN', { numeric: true })

export function apply(ctx: Context) {
  ctx.server.route('POST', '/api/file-picker/list', async req => {
    if (req.headers['x-flowx-file-picker'] !== '1') {
      throw new HttpError(403, 'PICKER_HEADER', '请从文件选择器浏览目录')
    }
    const { path = homedir(), mode, hidden = false, offset = 0 } = (req.body ?? {}) as Record<string, unknown>
    if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 || path.includes('\0') ||
        (mode !== 'file' && mode !== 'directory') || typeof hidden !== 'boolean' ||
        typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
      throw new HttpError(400, 'INVALID_PICKER_INPUT', '请检查目录绝对路径和选择参数')
    }

    try {
      const cwd = await realpath(path)
      const entries: { name: string; directory: boolean }[] = []
      for (const item of await directoryRead(() => readdir(cwd, { withFileTypes: true }), req.signal)) {
        if (!hidden && item.name.startsWith('.')) continue
        req.signal.throwIfAborted()
        const info = item.isSymbolicLink() ? await stat(join(cwd, item.name)).catch(() => null) : item
        if (info?.isDirectory() || (mode === 'file' && info?.isFile())) {
          entries.push({ name: item.name, directory: info.isDirectory() })
        }
      }
      entries.sort((a, b) => Number(b.directory) - Number(a.directory) || names.compare(a.name, b.name))
      return {
        cwd, parent: dirname(cwd) === cwd ? null : dirname(cwd), total: entries.length,
        entries: entries.slice(offset, offset + pageSize).map(item => ({ ...item, path: join(cwd, item.name) })),
      }
    } catch (error) {
      if (error instanceof HttpError) throw error
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') throw new HttpError(403, 'DIRECTORY_DENIED', '没有权限访问这个文件夹')
      if (code === 'ENOTDIR' || code === 'ENOENT') throw new HttpError(404, 'DIRECTORY_MISSING', '找不到这个文件夹')
      throw new HttpError(400, 'DIRECTORY_UNAVAILABLE', '无法打开这个文件夹')
    }
  })
}
