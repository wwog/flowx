import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { fileURLToPath } from 'node:url'

export const sharedImports = {
  '@flowx/client-modules/dropdown': '/flowx/vendor/dropdown.js',
  '@flowx/client-modules/modal': '/flowx/vendor/modal.js',
  react: '/flowx/vendor/react.js',
  'react-dom': '/flowx/vendor/react.js',
  'react-dom/client': '/flowx/vendor/react.js',
  'react/jsx-runtime': '/flowx/vendor/react.js',
  'react/jsx-dev-runtime': '/flowx/vendor/react.js',
}

export const vendorFiles = new Map([
  ['dropdown.js', fileURLToPath(new URL('./dropdown.js', import.meta.url))],
  ['modal.js', fileURLToPath(new URL('./modal.js', import.meta.url))],
  ['react.js', fileURLToPath(new URL('../vendor/react.js', import.meta.url))],
])

export interface ClientSources {
  rev: string
  tree?: {
    entry: string
    files: ReadonlyMap<string, string>
  }
}

// Only the entry and its dedicated sibling directory are browser assets.
// Requests look up the snapshot by key and never select a filesystem path.
export function readClientSources(path: string): ClientSources {
  try {
    const entry = readFileSync(path)
    const { dir, name, base } = parse(path)
    const folder = name + '.modules'
    const hash = createHash('sha256')
    if (!lstatSync(join(dir, folder), { throwIfNoEntry: false })?.isDirectory()) {
      return { rev: hash.update(entry).digest('hex').slice(0, 16) }
    }

    const files = new Map([[base, entry.toString('utf8')]])
    function collect(relative: string): void {
      const directory = join(dir, relative)
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        if (item.name.startsWith('.') || item.name === 'node_modules') continue
        const key = relative + '/' + item.name
        if (item.isDirectory()) collect(key)
        else if (item.isFile() && item.name.endsWith('.js')) {
          files.set(key, readFileSync(join(dir, key), 'utf8'))
        }
      }
    }
    collect(folder)
    for (const key of [...files.keys()].sort()) {
      hash.update(JSON.stringify([key, files.get(key)]))
    }
    return { rev: hash.digest('hex').slice(0, 16), tree: { entry: base, files } }
  } catch {
    return { rev: '' }
  }
}
