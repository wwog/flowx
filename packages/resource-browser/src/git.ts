import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { HttpError } from '@flowx/server'
import { pathOf } from './files.ts'

const execute = promisify(execFile)
async function git(cwd: string, args: string[], signal: AbortSignal) {
  const { stdout } = await execute('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
    '-c', 'color.ui=false', ...args], { cwd, signal, timeout: 5000, maxBuffer: 2 * 1024 * 1024 })
  return stdout
}

export async function changes(directory: unknown, signal: AbortSignal) {
  const cwd = await realpath(pathOf(directory))
  try {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'], signal)).replace(/\n$/, '')
    const status = await git(cwd, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
      '--ignore-submodules=all', '--', '.'], signal)
    // Porcelain v1 uses repository-relative paths, including when cwd is a subfolder.
    const entries = []
    for (const item of status.split('\0')) {
      if (!item) continue
      const path = resolve(root, item.slice(3))
      const name = relative(cwd, path)
      if (name === '..' || name.startsWith('..' + sep)) continue
      const code = item.slice(0, 2).trim()
      entries.push({ name, path, status: code === '??' ? 'A' : code.at(-1) })
      if (entries.length === 1000) return { entries, truncated: true }
    }
    return { entries, truncated: false }
  } catch (error) {
    signal.throwIfAborted()
    if ((error as { code?: number }).code === 128) return { entries: [], repository: false }
    throw new HttpError(400, 'GIT_STATUS', '无法加载更改，请检查 Git 和工作目录')
  }
}

export async function history(file: unknown, action: 'blame' | 'patch', signal: AbortSignal) {
  const path = pathOf(file)
  const args = action === 'blame' ? ['blame', '--date=short'] :
    ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', 'HEAD']
  try {
    const content = await git(dirname(path), [...args, '--', basename(path)], signal)
    return { content }
  } catch {
    signal.throwIfAborted()
    throw new HttpError(400, 'GIT_HISTORY', '无法读取 Git 历史，请确认文件已提交且结果未超出限制')
  }
}
