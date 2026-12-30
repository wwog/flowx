import { execFile } from 'node:child_process'
import { dirname } from 'node:path'
import { hidden, safeText } from '@flowx/discovery/privacy'
import { HttpError } from '@flowx/server'
import type { FileChange } from './provider.ts'

// Admit only complete unified hunks. A malformed count must not let another
// patch header in the body introduce a file missing from the review.
function validHunks(hunks: string, file: FileChange) {
  let before = 0, after = 0, added = 0, removed = 0
  if (!hunks.endsWith('\n') || hunks.includes('\0')) return false
  for (const line of hunks.slice(0, -1).split('\n')) {
    if (line === '\\ No newline at end of file') continue
    if (!before && !after) {
      const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
      if (!match) return false
      before = Number(match[1] ?? 1)
      after = Number(match[2] ?? 1)
    } else {
      if (line[0] === '+') { after--; added++ }
      else if (line[0] === '-') { before--; removed++ }
      else if (line[0] === ' ') { before--; after-- }
      else return false
      if (before < 0 || after < 0) return false
    }
  }
  return !before && !after && added + removed > 0 && added === file.added && removed === file.removed
}

export function filePatch(files: FileChange[]) {
  let diff = ''
  const paths = new Set<string>()
  for (const file of files) {
    const { path, patch } = file
    if (!patch || !path || /[\x00-\x1f\x7f"\\]/.test(path) || path.trim() !== path ||
        path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) return
    const key = path.normalize().toLowerCase()
    if (paths.has(key)) return
    paths.add(key)
    const { kind, hunks, executable } = patch
    if (kind === 'add' && file.removed || kind === 'delete' && file.added) return
    if (diff.length + hunks.length > 512 * 1024 || !validHunks(hunks, file)) return
    const left = 'a/' + path, right = 'b/' + path
    diff += 'diff --git ' + left + ' ' + right + '\n'
    if (kind !== 'update') diff += (kind === 'add' ? 'new' : 'deleted') + ' file mode ' + (executable ? '100755' : '100644') + '\n'
    diff += '--- ' + (kind === 'add' ? '/dev/null' : left) + '\n+++ ' + (kind === 'delete' ? '/dev/null' : right) + '\n' + hunks
  }
  if (diff && Buffer.byteLength(diff) <= 512 * 1024 && !diff.includes(hidden) && safeText(diff) === diff) return diff
}

// Apply the entire turn in one invocation. Git checks all hunks before
// writing, disallows symlink traversal and leaves the index untouched.
export function applyFilePatch(cwd: string, diff: string, reverse: boolean) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  // The project itself may be a subdirectory of a larger checkout.
  env.GIT_CEILING_DIRECTORIES = dirname(cwd)
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = '/dev/null'
  return new Promise<void>((resolve, reject) => {
    const args = ['-c', 'core.fsmonitor=false', '-c', 'apply.ignoreWhitespace=false', 'apply', '--whitespace=nowarn']
    if (reverse) args.push('--reverse')
    const git = execFile('git', args, { cwd, env, timeout: 15000, maxBuffer: 512 * 1024 }, error => {
      if (!error) return resolve()
      reject(new HttpError(409, 'PATCH_CONFLICT', error.code === 'ENOENT' ? '找不到 Git，请检查本机安装和工作目录'
        : '无法' + (reverse ? '撤销' : '重新应用') + '本轮更改，请检查文件内容和写入权限'))
    })
    git.stdin!.on('error', () => {}) // Early Git exit is reported by execFile.
    git.stdin!.end(diff)
  })
}
