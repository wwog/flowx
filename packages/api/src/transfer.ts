import { realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { GraphWorkflowSpec } from '@flowx/sdk'
import { HttpError } from '@flowx/server'

// Plugin packages travel with a canvas, but are never part of its revision.
// Only the separate, reviewed plugin installer may publish them.
export function canvasOnly(body: unknown): GraphWorkflowSpec {
  if (body && typeof body === 'object' && !Array.isArray(body) && 'plugins' in body) {
    const { plugins, ...canvas } = body
    if (!Array.isArray(plugins)) throw new HttpError(400, 'INVALID_GRAPH', '工作流附带的插件列表无效')
    return canvas as GraphWorkflowSpec
  }
  return body as GraphWorkflowSpec
}

export async function saveExport(directory: unknown, sourcePath: string, spec: GraphWorkflowSpec) {
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0')) {
    throw new HttpError(400, 'INVALID_DIRECTORY', '请选择现有的文件夹')
  }
  const title = (spec.title || spec.id).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 64)
  const contents = JSON.stringify(spec, null, 2) + '\n'
  try {
    const dest = await realpath(directory)
    if (dest === await realpath(dirname(sourcePath))) {
      throw new HttpError(400, 'INVALID_DIRECTORY', '请在工作流数据目录之外保存导出文件')
    }
    for (let n = 1; n <= 1000; n++) {
      const path = join(dest, title + (n === 1 ? '' : ' (' + n + ')') + '.flowx.json')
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
