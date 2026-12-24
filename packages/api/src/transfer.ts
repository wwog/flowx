import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { GraphWorkflowSpec } from '@flowx/sdk'
import { HttpError } from '@flowx/server'
import { saveJsonExport } from '@flowx/server/export'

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

export function saveExport(directory: string, sourcePath: string, spec: GraphWorkflowSpec) {
  return saveJsonExport(directory, {
    name: (spec.title || spec.id).slice(0, 64), extension: '.flowx.json', data: spec,
    async validateDestination(dest) {
      if (dest === await realpath(dirname(sourcePath))) {
        throw new HttpError(400, 'INVALID_DIRECTORY', '请在工作流数据目录之外保存导出文件')
      }
    },
  })
}
