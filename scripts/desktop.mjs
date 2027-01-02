// Build the desktop host independently of the CLI distribution.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { packager } from '@electron/packager'
import { assembleCli } from './build-cli.ts'
import manifest from '../package.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const [mode, target] = process.argv.slice(2)
if (!['dev', 'test', 'build', 'release'].includes(mode) || process.arch !== 'arm64' || process.platform !== 'darwin') {
  throw Error('Expected dev, test, build or release on macOS arm64')
}
const coldStart = mode === 'test' && target === 'perf'
const dir = join(root, '.tmp/desktop-' + (coldStart ? 'perf' : mode))
const browserTest = mode === 'test' && target === 'browser'
const dev = mode === 'dev' || mode === 'test'
const require = createRequire(import.meta.url)
const electronVersion = require('electron/package.json').version
mkdirSync(dir, { recursive: true })
const write = (name, text) => writeFileSync(join(dir, name), text)
const read = path => readFileSync('desktop/src/' + path, 'utf8')
write('package.json', JSON.stringify({ name: 'flowx', productName: 'Flowx', version: manifest.version, main: 'main.cjs' }))
const options = { bundle: true, format: 'cjs', platform: 'node', target: 'node24', external: ['electron'] }
const entry = coldStart ? 'tests/electron/performance.mjs' : browserTest ? 'tests/electron/agent-browser.mjs' : mode === 'test' ? 'tests/electron/smoke.mjs' : 'desktop/main.mjs'
await build({ ...options, entryPoints: [entry], outfile: join(dir, 'main.cjs') })
// Keep renderer code as functions so contextBridge can install it in the page
// before the first client module runs. Never evaluate code supplied by a frame.
for (const [name, args] of [['desktop', 'origin,label,clients'], ['status', 'origin,version']]) {
  const script = read(name + '.js')
    .replace("'__FLOWX_ORIGIN__'", 'origin').replace("'__FLOWX_LABEL__'", 'label')
    .replace('__FLOWX_PLUGINS__', 'clients').replace('__FLOWX_SERVER_KEY__', 'managed')
    .replace('__FLOWX_VERSION__', '${version}')
  write(name + '-preload.cjs', read('preload.cjs') + '\ninstall(function(' + args + '){\n' + script + '\n})\n')
}
write('decoration.cjs', read('decoration.cjs'))
for (const file of ['icons/icon.png', 'icons/trayTemplate.png', 'src/resource-icon.js', 'plugins/ui-browser/media.cjs', 'plugins/ui-browser/media.html', 'src/tapd/login.js', 'src/tapd/request.js']) {
  cpSync('desktop/' + file, join(dir, file))
}
for (const name of ['ui-update', 'ui-open-with', 'ui-welcome', 'ui-browser']) {
  for (const file of ['plugin.json', 'client.js']) {
    const path = 'plugins/' + name + '/' + file
    if (name === 'ui-browser' && file === 'client.js') {
      await build({ entryPoints: ['desktop/' + path], bundle: true, format: 'esm', outfile: join(dir, path) })
    } else cpSync('desktop/' + path, join(dir, path))
  }
}
cpSync('releases/force-marker.txt', join(dir, 'force-marker.txt'))
cpSync('docs/media/flowx.mp4', join(dir, 'flowx.mp4'))
const addon = join(root, '.tmp/flowx-mac.node')
execFileSync('xcrun', ['clang++', '-std=c++17', '-arch', 'arm64', '-mmacosx-version-min=14.0',
  '-bundle', '-fobjc-arc', '-undefined', 'dynamic_lookup', '-framework', 'Cocoa',
  '-framework', 'UniformTypeIdentifiers', '-framework', 'AVFAudio',
  '-I', resolve(dirname(process.execPath), '../include/node'), 'desktop/mac.mm', '-o', addon], { stdio: 'inherit' })
if (coldStart) {
  const { measureColdStart } = await import('./performance-desktop.mjs')
  console.log(JSON.stringify(await measureColdStart(require('electron'), dir, root)))
} else if (dev) {
  const env = { ...process.env, FLOWX_WORKSPACE: root }
  if (mode === 'test') {
    const temp = mkdtempSync(join(tmpdir(), 'flowx-electron-test-'))
    env.FLOWX_APP_DATA_DIR = temp
    if (browserTest) {
      const folder = join(temp, 'data/plugins/test-browser')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ name: 'test-browser', version: '0.1.0', entry: './index.mjs' }))
      cpSync('tests/electron/browser-provider.mjs', join(folder, 'index.mjs'))
    }
    process.once('exit', () => rmSync(temp, { recursive: true, force: true }))
  }
  const child = spawn(require('electron'), [dir], { cwd: root, stdio: 'inherit', env })
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
  child.once('exit', code => { process.exitCode = code ?? 1 })
} else {
  const out = resolve(target || 'dist/macos')
  const dest = join(out, 'Flowx.app')
  if (mode === 'release') {
    if (!target || existsSync(dest)) throw Error('Expected a fresh release staging directory')
    write('signed-updates', 'enabled')
  }
  const [folder] = await packager({
    name: 'Flowx', executableName: 'flowx', appBundleId: 'app.flowx.desktop',
    dir, out: join(root, '.tmp/pack-' + mode), overwrite: true, electronVersion,
    platform: 'darwin', arch: 'arm64', appVersion: manifest.version, buildVersion: manifest.version,
    icon: join(root, 'desktop/icons/icon.icns'), extendInfo: { LSMinimumSystemVersion: '14.0' },
    asar: true, prune: false, osxSign: false, quiet: true,
  })
  const app = join(folder, 'Flowx.app')
  const resources = join(app, 'Contents/Resources')
  cpSync(addon, join(resources, 'flowx-mac.node'))
  await assembleCli(join(resources, 'cli'), true)
  if (mode === 'release') {
    writeFileSync(join(resources, 'app-update.yml'), JSON.stringify({
      provider: 'generic', url: 'https://github.com/wwog/flowx/releases/latest/download/',
      updaterCacheDirName: 'flowx-desktop-updates',
    }))
  } else {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  }
  mkdirSync(out, { recursive: true })
  if (mode === 'build') rmSync(dest, { recursive: true, force: true })
  execFileSync('ditto', [app, dest])
  console.log('Flowx arm64 · ' + dest)
}
