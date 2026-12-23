import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

export const nativeFile = `im-ffi-node.${process.platform}-${process.arch}.node`
export const nativeDir = 'plugins/flowx-app-tmm/native'

export function buildTmm() {
  const sdk = resolve('../imsdk-v3/rust/crates/im-ffi-node')
  const output = resolve('.tmp/tmm-release')
  mkdirSync(output, { recursive: true })
  execFileSync(join(sdk, 'node_modules/.bin/napi'), [
    'build', '--cwd', sdk, '--release', '--platform', '--strip',
    '--target-dir', resolve('.tmp/tmm-target'), '--output-dir', output,
  ], { stdio: 'inherit' })
  const binary = join(output, nativeFile)
  if (typeof createRequire(import.meta.url)(binary).JsImSdk?.create !== 'function') {
    throw new Error('Missing JsImSdk.create in ' + binary)
  }
  mkdirSync(nativeDir, { recursive: true })
  copyFileSync(binary, join(nativeDir, nativeFile))
  copyFileSync(join(sdk, 'LICENSE'), join(nativeDir, 'LICENSE'))
}

if (import.meta.main) buildTmm()
