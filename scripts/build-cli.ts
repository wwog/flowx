import {
  chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, parse, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { bundleClient } from '../packages/client-modules/src/bundle.ts'
import { readClientSources, sharedImports } from '../packages/client-modules/src/sources.ts'
import { skillFiles } from '../packages/discovery/src/skills.ts'
import { festivalArtwork } from '../packages/festivals/src/artwork.ts'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'dist/cli')
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

export async function assembleCli(dest: string, desktop = false) {
  const entries: Record<string, string> = {}
  const copy = (from: string, to = from) => {
    const path = join(dest, to)
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(from, path)
  }
  const json = (file: string, value: unknown) => {
    const path = join(dest, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
  }

  // Preserve one instance per workspace package across all dynamically loaded
  // plugins. Bundle third-party imports inside the package that owns them.
  for (const dir of readdirSync('packages')) {
    if (!existsSync(`packages/${dir}/package.json`)) continue
    const pkg = readJson(`packages/${dir}/package.json`)
    const folder = join('node_modules', pkg.name)
    const exports: Record<string, string> = {}
    for (const [key, file] of Object.entries(pkg.exports as Record<string, string>)) {
      exports[key] = file.replace(/\.ts$/, '.js')
      const input = join('packages', dir, file)
      if (file.endsWith('.ts')) entries[join(folder, file.slice(0, -3))] = input
      else copy(input, join(folder, file))
    }
    json(join(folder, 'package.json'), { name: pkg.name, version: pkg.version, type: 'module', exports })
  }
  for (const file of ['host/src/cli', 'host/src/probe-child', 'node-js/src/worker']) {
    entries['node_modules/@flowx/' + file] = 'packages/' + file + '.ts'
  }
  for (const file of [
    'client-modules/src/favicon.png', 'client-modules/vendor/react.js',
    'app-github/src/icon.svg', 'app-jira/src/icon.svg', 'app-tapd/src/icon.svg',
    'app-weixin/src/icon.png', 'agent-codex/src/icon.png', 'agent/src/mascot.webp',
    ...festivalArtwork.map(file => 'festivals/src/' + file),
  ]) {
    copy('packages/' + file, 'node_modules/@flowx/' + file)
  }

  for (const file of skillFiles) copy('packages/discovery/skills/' + file, 'node_modules/@flowx/discovery/skills/' + file)
  copy('packages/festivals/node_modules/lunar-typescript/LICENSE', 'node_modules/@flowx/festivals/LICENSE.lunar-typescript')

  const browser = { format: 'esm', minify: true, charset: 'utf8', target: 'safari17' } as const
  await build({
    ...browser, entryPoints: ['packages/client-kernel/src/kernel.js'],
    outfile: join(dest, 'node_modules/@flowx/client-kernel/src/kernel.js'),
  })
  const shared = Object.keys(sharedImports).filter(name => name.startsWith('@flowx/'))
  await build({
    ...browser, bundle: true,
    stdin: { contents: shared.map(name => `export * from '${name}'`).join('\n'), resolveDir: root },
    outfile: join(dest, 'node_modules/@flowx/client-modules/vendor/common.js'),
  })

  const preload: Record<string, string[]> = {}
  // Only publish declared entries, browser modules and explicit release assets.
  for (const dir of readdirSync('plugins')) {
    const folder = join('plugins', dir)
    const manifest = join(folder, 'plugin.json')
    if (!existsSync(manifest)) continue
    const plugin = readJson(manifest)
    if (plugin.entry) {
      const input = join(folder, plugin.entry)
      const { dir, name } = parse(input)
      entries[join(dir, name)] = input
      plugin.entry = plugin.entry.replace(/\.ts$/, '.js')
    }
    if (plugin.client) {
      const client = join(folder, plugin.client)
      copy(client)
      const modules = client.replace(/\.js$/, '.modules')
      if (existsSync(modules)) cpSync(modules, join(dest, modules), {
        recursive: true,
        filter(path) {
          if (path.split('/').some(part => part.startsWith('.') || part === 'node_modules')) return false
          const stat = lstatSync(path)
          return stat.isDirectory() || (stat.isFile() && path.endsWith('.js'))
        },
      })
      const snapshot = readClientSources(join(dest, client))
      if (!snapshot) throw Error('Missing browser assets for ' + plugin.name)
      if (snapshot.multi) {
        const { output, startup } = await bundleClient(snapshot)
        if (startup.some(item => !item.external)) throw Error('Unexpected initial client chunk for ' + plugin.name)
        preload[snapshot.rev] = startup.map(item => item.path)
        json('node_modules/@flowx/client-modules/bundles/' + snapshot.rev + '.json', output)
      }
    }
    json(manifest, plugin)
  }
  json('node_modules/@flowx/client-modules/bundles/preload.json', preload)
  json('package.json', { private: true, type: 'module' })
  await build({
    entryPoints: entries, outdir: dest, bundle: true, format: 'esm',
    platform: 'node', target: desktop ? 'node24' : 'node26', external: ['@flowx/*', 'node-pty', 'esbuild'],
  })
  // Only hot edits and newly installed multi-file plugins need the compiler.
  for (const file of ['package.json', 'LICENSE.md', 'lib/main.js']) copy('node_modules/esbuild/' + file)
  const binary = process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'
  const compiler = `@esbuild/${process.platform}-${process.arch}/${binary}`
  copy(createRequire(import.meta.resolve('esbuild')).resolve(compiler), 'node_modules/' + compiler)
  chmodSync(join(dest, 'node_modules', compiler), 0o755)
  const node = process.env.FLOWX_NODE_BINARY || process.execPath
  // node-pty resolves its native module and spawn helper relative to its CommonJS entry.
  const pty = 'packages/resource-browser/node_modules/node-pty/'
  const target = 'node_modules/node-pty/'
  for (const file of ['package.json', 'LICENSE']) copy(pty + file, target + file)
  cpSync(pty + 'lib', join(dest, target, 'lib'), {
    recursive: true, filter: path => !path.endsWith('.map') && !path.endsWith('.test.js'),
  })
  if (process.platform === 'darwin') {
    if (process.arch !== 'arm64' || (!desktop && execFileSync('lipo', ['-archs', node], { encoding: 'utf8' }).trim() !== 'arm64')) {
      throw new Error('Flowx macOS builds require Apple Silicon')
    }
    const dir = 'prebuilds/darwin-arm64/'
    for (const file of ['pty.node', 'spawn-helper']) copy(pty + dir + file, target + dir + file)
    chmodSync(join(dest, target, dir, 'spawn-helper'), 0o755)
  } else {
    const dir = process.platform === 'win32' ? 'prebuilds/win32-' + process.arch : 'build/Release'
    cpSync(pty + dir, join(dest, target, dir), { recursive: true })
  }
  if (!desktop) {
    copy(node, 'bin/node')
    copy(resolve(node, '../../LICENSE'), 'bin/LICENSE')
  }
  copy('flowx.config.json')
  copy(desktop ? 'desktop/flowx' : 'scripts/flowx', 'flowx')
  chmodSync(join(dest, 'flowx'), 0o755)
}

if (import.meta.main) {
  process.chdir(root)
  mkdirSync('dist', { recursive: true })
  const staging = mkdtempSync(join(root, 'dist/.cli-'))
  try {
    await assembleCli(staging)
    if (existsSync(join(output, 'data'))) throw new Error('Move runtime data out of ' + output + ' before rebuilding')
    rmSync(output, { recursive: true, force: true })
    renameSync(staging, output)
    console.log('Built ' + join(output, 'flowx'))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
