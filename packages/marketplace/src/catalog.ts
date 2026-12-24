import { pluginNamePattern } from '@flowx/host'
import { HttpError } from '@flowx/server'

export interface Repository {
  id: string
  url: string
  ref: string
  dir: string
}

export const defaultRepository: Repository = {
  id: 'flowx',
  url: 'https://github.com/wwog/flowx.git',
  ref: 'main',
  dir: 'examples/external-plugins',
}

export interface Listing {
  name: string
  title?: string
  description: string
  types?: string[]
  banner?: string
  dir: string
  version?: string
  image?: string
}

function relativePath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !/[\x00-\x1f\\:]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}

function validUrl(value: string, local: boolean): boolean {
  if (!value.startsWith('https://') && !(local && value.startsWith('file:///'))) return false
  const url = URL.parse(value)
  return !!url && !url.username && !url.password && (!local || (!url.search && !url.hash && url.pathname !== '/'))
}

export function repositoryInput(body: Record<string, unknown>) {
  const { url, ref = '', dir = '' } = body
  if (typeof url !== 'string' || !validUrl(url, true) || /[\x00-\x20\\]/.test(url)) {
    throw new HttpError(400, 'BAD_REPOSITORY', '请填写不含凭据和查询参数的 HTTPS 或 file:// Git 仓库地址')
  }
  if (typeof ref !== 'string' || (ref && (!relativePath(ref) || ref.startsWith('-') || /[ ~^?*\[]/.test(ref)))) {
    throw new HttpError(400, 'BAD_REPOSITORY', '分支或标签格式无效')
  }
  if (dir !== '' && !relativePath(dir)) throw new HttpError(400, 'BAD_REPOSITORY', '市场目录须为仓库内的相对路径')
  return { url: new URL(url).href.replace(/\/$/, ''), ref, dir }
}

export function parseIndex(text: string): Listing[] {
  const entries = new Map<string, Listing>()
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue
    const invalid = (message: string) => new HttpError(400, 'INVALID_INDEX', `index.jsonl 第 ${i + 1} 行${message}`)
    let item
    try { item = JSON.parse(line) } catch { throw invalid('不是有效的 JSON') }
    const { name, title, version, description = '', types = [], banner, dir, image } = item ?? {}
    if (typeof name !== 'string' || !pluginNamePattern.test(name)) throw invalid('的插件名无效')
    if (entries.has(name)) throw invalid('的插件名重复：' + name)
    if (!relativePath(dir)) throw invalid('的插件目录无效')
    if (typeof description !== 'string' || [title, version].some(v => v !== undefined && (typeof v !== 'string' || !v.trim()))) {
      throw invalid('的标题、版本或简介无效')
    }
    if (image !== undefined && !relativePath(image) && !(typeof image === 'string' && validUrl(image, false))) {
      throw invalid('的图片地址无效')
    }
    if (!Array.isArray(types) || types.some(type => typeof type !== 'string')) throw invalid('的插件类型须为字符串数组')
    if (banner !== undefined && (typeof banner !== 'string' || !banner.trim())) throw invalid('的推荐文案无效')
    const labels = [...new Set(types.map(type => type.trim()).filter(Boolean))]
    entries.set(name, {
      name, description, dir, ...(title && { title }), ...(version && { version }), ...(image && { image }),
      ...(labels.length && { types: labels }), ...(banner && { banner: banner.trim() }),
    })
  }
  return [...entries.values()]
}
