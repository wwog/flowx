import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { validatePluginDirectory } from '@flowx/host'
import { HttpError } from '@flowx/server'

export const MAX_UPLOAD_FILES = 4000
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024

export function packPlugin(name: string, dir: string) {
  const files: { path: string; contentBase64: string }[] = []
  let size = 0
  function collect(folder: string) {
    for (const file of readdirSync(folder).sort()) {
      if (file.startsWith('.')) continue
      const source = join(folder, file)
      const path = relative(dir, source).split(sep).join('/')
      const stat = lstatSync(source)
      if (stat.isDirectory()) {
        collect(source)
        continue
      }
      if (!stat.isFile() || path.includes('\\')) throw new Error('不支持链接或特殊文件 ' + path)
      if (files.length >= MAX_UPLOAD_FILES || (size += stat.size) > MAX_UPLOAD_BYTES) {
        throw new Error('单个插件限 4000 个文件、16 MiB')
      }
      files.push({ path, contentBase64: readFileSync(source).toString('base64') })
    }
  }
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error('需要普通插件目录')
    collect(dir)
    const manifest = validatePluginDirectory(dir)
    if (manifest.name !== name) throw new Error('插件名称已变化')
    for (const entry of [manifest.entry, manifest.client]) {
      if (entry && !files.some(file => file.path === relative(dir, entry).split(sep).join('/'))) {
        throw new Error('入口文件不在导出范围内')
      }
    }
    return { name, version: manifest.version, files }
  } catch (error) {
    throw new HttpError(400, 'PLUGIN_EXPORT_FAILED', '无法导出插件 ' + name + '：' + (error as Error).message)
  }
}
