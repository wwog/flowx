import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'packages/app-tapd/src/Session.swift')

export function buildTapd(dest: string) {
  if (process.platform !== 'darwin') return
  const file = join(dest, 'plugins/flowx-app-tapd/native/tapd-session')
  const built = statSync(file, { throwIfNoEntry: false })
  if (built && built.mtimeMs > Math.max(statSync(source).mtimeMs, statSync(import.meta.filename).mtimeMs)) return
  mkdirSync(dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  execFileSync('/usr/bin/swiftc', ['-O', '-target', arch + '-apple-macosx14.0', source, '-o', tmp],
    { stdio: 'inherit' })
  renameSync(tmp, file)
}

if (import.meta.main) buildTapd(root)
