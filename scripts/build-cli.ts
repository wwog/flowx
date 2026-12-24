import {
  chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, parse, resolve } from 'node:path'
import { build } from 'esbuild'
import { festivalArtwork } from '../packages/festivals/src/artwork.ts'
import { buildTmm, nativeDir, nativeFile } from './build-tmm.ts'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'dist/cli')
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

export async function assembleCli(dest: string) {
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
    'client-kernel/src/kernel.js', 'client-modules/src/favicon.png', 'client-modules/vendor/react.js',
    'app-jira/src/icon.svg', 'app-tapd/src/icon.svg', 'app-tmm/src/icon.png',
    'app-weixin/src/icon.png', 'agent-codex/src/icon.png',
    ...festivalArtwork.map(file => 'festivals/src/' + file),
  ]) {
    copy('packages/' + file, 'node_modules/@flowx/' + file)
  }

  copy('packages/festivals/node_modules/lunar-typescript/LICENSE', 'node_modules/@flowx/festivals/LICENSE.lunar-typescript')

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
    }
    json(manifest, plugin)
  }
  copy(join(nativeDir, nativeFile))
  copy(join(nativeDir, 'LICENSE'))
  json('package.json', { private: true, type: 'module' })
  await build({
    entryPoints: entries, outdir: dest, bundle: true, format: 'esm',
    platform: 'node', target: 'node26', external: ['@flowx/*'],
  })
  copy(process.execPath, 'bin/node')
  copy(resolve(process.execPath, '../../LICENSE'), 'bin/LICENSE')
  copy('flowx.config.json')
  copy('examples/external-plugins/index.jsonl')
  copy('examples/external-plugins/flowx-city-weather/icon.svg')
  copy('examples/external-plugins/flowx-rss/icon.svg')
  copy('examples/external-plugins/flowx-github/icon.svg')
  copy('examples/external-plugins/flowx-astra/icon.svg')
  copy('examples/external-plugins/flowx-telegram/icon.svg')
  copy('scripts/flowx', 'flowx')
  chmodSync(join(dest, 'flowx'), 0o755)
}

if (import.meta.main) {
  process.chdir(root)
  if (!existsSync(join(nativeDir, nativeFile))) buildTmm()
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
