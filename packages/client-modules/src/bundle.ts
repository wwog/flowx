import { readFileSync } from 'node:fs'
import { posix, relative } from 'node:path'
import { sharedImports, type ClientSources } from './sources.ts'

// Use a virtual file system even for release builds. The compiler must never
// resolve a relative import into the host, another plugin or node_modules.
export async function bundleClient(source: ClientSources) {
  const { build } = await import('esbuild')
  const { files, entry } = source
  const result = await build({
    entryPoints: { [entry.slice(0, -3)]: entry },
    outdir: '.', write: false, bundle: true, splitting: true, format: 'esm', metafile: true,
    chunkNames: '_chunks/[name]-[hash]', platform: 'browser', target: 'safari17',
    minify: true, charset: 'utf8', logLevel: 'silent', treeShaking: false,
    plugins: [{
      name: 'client-snapshot',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path, kind, importer }) => {
          if (kind === 'entry-point') return { path: entry, namespace: 'client' }
          if (Object.hasOwn(sharedImports, path) || Object.values(sharedImports).includes(path)) {
            return { path, external: true }
          }
          if (path.startsWith('./') || path.startsWith('../')) {
            const key = posix.join(posix.dirname(importer), path)
            if (files.has(key)) return { path: key, namespace: 'client' }
          }
          throw Error('Unavailable client import: ' + path)
        })
        builder.onLoad({ filter: /.*/, namespace: 'client' }, ({ path }) => {
          const contents = files.get(path)!
          // A relocated module would observe a different URL. Preserve native
          // loading for plugins which compute paths or use non-literal imports.
          if (/\bimport\s*(?:\.\s*meta|\(\s*[^\s'"])/.test(contents)) throw Error('Requires native module URLs')
          return { contents, loader: 'js' }
        })
      },
    }],
  })
  if (result.warnings.length) throw Error(result.warnings[0]!.text)
  const output = Object.fromEntries(result.outputFiles.map(file => [relative('.', file.path).split('\\').join('/'), file.text]))
  const startup = result.metafile.outputs[entry]!.imports.filter(item => item.kind === 'import-statement')
  return { output, startup }
}

// A published snapshot is immutable. A change, rollback or uninstall cannot
// republish the result of an in-flight build for a different snapshot.
const staticImports = new WeakMap<ClientSources, string[]>()
export function bundledImports(source: ClientSources) {
  return staticImports.get(source) ?? []
}

const bundles = new WeakMap<ClientSources, Promise<Record<string, string>>>()

async function loadBundle(source: ClientSources): Promise<Record<string, string>> {
  try {
    const path = new URL('../bundles/' + source.rev + '.json', import.meta.url)
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // Development, external installations and locally edited system plugins.
    try {
      const { output, startup } = await bundleClient(source)
      staticImports.set(source, startup.filter(item => item.external).map(item => item.path))
      return output
    } catch { return {} } // Native ESM remains available when bundling is unsafe.
  }
}

export async function clientFile(source: ClientSources, file: string) {
  if (file !== source.entry && !file.startsWith('_chunks/')) return source.files.get(file)
  let pending = bundles.get(source)
  if (!pending) bundles.set(source, pending = loadBundle(source))
  const bundle = await pending
  return Object.hasOwn(bundle, file) ? bundle[file] : source.files.get(file)
}
