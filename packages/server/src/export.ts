import { realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { HttpError, type FlowxRequest } from '@flowx/server'

export function exportDirectory(request: FlowxRequest) {
  if (request.headers['x-flowx-export'] !== '1') throw new HttpError(403, 'EXPORT_HEADER', '请从导出窗口保存文件')
  const { body } = request
  const directory = body && typeof body === 'object' && 'directory' in body ? body.directory : undefined
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0')) {
    throw new HttpError(400, 'INVALID_DIRECTORY', '请选择现有的文件夹')
  }
  return directory
}

export async function saveJsonExport(directory: string, options: {
  name: string
  extension: string
  data: unknown
  validateDestination: (dest: string) => Promise<void>
}) {
  const title = options.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
  const contents = JSON.stringify(options.data, null, 2) + '\n'
  try {
    const dest = await realpath(directory)
    await options.validateDestination(dest)
    for (let n = 1; n <= 1000; n++) {
      const path = join(dest, title + (n === 1 ? '' : ' (' + n + ')') + options.extension)
      try {
        await writeFile(path, contents, { flag: 'wx', mode: 0o600 })
        return { path }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    throw new HttpError(409, 'FILE_EXISTS', '同名文件过多，请选择其他文件夹')
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'EXPORT_FAILED', '无法写入文件，请检查目录、权限和可用空间')
  }
}
