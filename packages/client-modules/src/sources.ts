import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { fileURLToPath } from 'node:url'

export const sharedImports = {
  '@flowx/client-modules/catalog': '/flowx/vendor/catalog.js',
  '@flowx/client-modules/i18n': '/flowx/vendor/i18n.js',
  '@flowx/client-modules/ui': '/flowx/vendor/ui.js',
  '@flowx/client-modules/dropdown': '/flowx/vendor/dropdown.js',
  '@flowx/client-modules/modal': '/flowx/vendor/modal.js',
  react: '/flowx/vendor/react.js',
  'react-dom': '/flowx/vendor/react.js',
  'react-dom/client': '/flowx/vendor/react.js',
  'react/jsx-runtime': '/flowx/vendor/react.js',
  'react/jsx-dev-runtime': '/flowx/vendor/react.js',
}

export const vendorFiles = new Map([
  ['catalog.js', fileURLToPath(new URL('./catalog.js', import.meta.url))],
  ['i18n.js', fileURLToPath(new URL('./i18n.js', import.meta.url))],
  ['ui.js', fileURLToPath(new URL('./ui.js', import.meta.url))],
  ['dropdown.js', fileURLToPath(new URL('./dropdown.js', import.meta.url))],
  ['modal.js', fileURLToPath(new URL('./modal.js', import.meta.url))],
  ['react.js', fileURLToPath(new URL('../vendor/react.js', import.meta.url))],
])

export interface ClientSources {
  rev: string
  entry: string
  files: ReadonlyMap<string, string>
  multi: boolean
}

// Only the entry and its dedicated sibling directory are browser assets.
// Requests look up the snapshot by key and never select a filesystem path.
export function readClientSources(path: string, previous?: ClientSources): ClientSources | undefined {
  try {
    const entry = readFileSync(path)
    const { dir, name, base } = parse(path)
    const folder = name + '.modules'
    const files = new Map([[base, entry.toString('utf8')]])
    const multi = !!lstatSync(join(dir, folder), { throwIfNoEntry: false })?.isDirectory()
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
    if (multi) collect(folder)
    // Keep checking the actual bytes, including same-size edits. Avoid
    // serializing and hashing every module again on the idle refresh path.
    if (previous?.entry === base && previous.multi === multi && previous.files.size === files.size &&
        [...files].every(([key, value]) => previous.files.get(key) === value)) return previous
    const hash = createHash('sha256')
    if (multi) {
      for (const key of [...files.keys()].sort()) hash.update(JSON.stringify([key, files.get(key)]))
    } else {
      hash.update(entry)
    }
    return { rev: hash.digest('hex').slice(0, 16), entry: base, files, multi }
  } catch {
    return undefined
  }
}
