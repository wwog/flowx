import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, parse, sep } from 'node:path'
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
  splash: boolean
}

// Re-enumerate directories to catch new, removed and renamed chunks. The change
// timestamp also catches same-size rewrites with restored modification times.
type SourceFile = { data: Buffer | string; stamp?: string }
const snapshots = new WeakMap<ClientSources, Map<string, SourceFile>>()

// Only the entry and its dedicated sibling directory are browser assets.
// Requests look up the snapshot by key and never select a filesystem path.
export function readClientSources(path: string, previous?: ClientSources): ClientSources | undefined {
  try {
    const { dir, name, base } = parse(path)
    const folder = name + '.modules'
    const known = previous && snapshots.get(previous)
    const files = new Map<string, SourceFile>()
    function read(key: string, file: string) {
      // Establish metadata at the first poll. Only fresh bytes are needed at startup.
      let stamp
      if (known) {
        const stat = statSync(file, { bigint: true })
        if (stat.ctimeNs % 1_000_000n !== 0n) {
          stamp = [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
          const existing = known.get(key)
          if (existing?.stamp === stamp) {
            files.set(key, existing)
            return
          }
        }
      }
      const data = readFileSync(file)
      const old = known?.get(key)
      if (old && (typeof old.data === 'string' ? old.data === data.toString('utf8') : old.data.equals(data))) {
        old.stamp = stamp
        files.set(key, old)
      } else files.set(key, { data, stamp })
    }
    read(base, path)
    const multi = !!lstatSync(join(dir, folder), { throwIfNoEntry: false })?.isDirectory()
    function collect(relative: string): void {
      const directory = join(dir, relative)
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        if (item.name.startsWith('.') || item.name === 'node_modules') continue
        const key = relative + '/' + item.name
        if (item.isDirectory()) collect(key)
        else if (item.isFile() && item.name.endsWith('.js')) {
          read(key, directory + sep + item.name)
        }
      }
    }
    if (multi) collect(folder)
    if (previous?.entry === base && previous.multi === multi && known?.size === files.size &&
        [...files].every(([key, value]) => known.get(key) === value)) {
      return previous
    }
    const hash = createHash('sha256')
    if (multi) {
      // Frame each path and byte length unambiguously without JSON-escaping
      // the entire module tree or converting fresh UTF-8 bytes a second time.
      for (const key of [...files.keys()].sort()) {
        const raw = files.get(key)!.data
        const data = typeof raw === 'string' ? Buffer.from(raw) : isUtf8(raw) ? raw : Buffer.from(raw.toString('utf8'))
        hash.update(JSON.stringify([key, data.length])).update(data)
      }
    } else {
      hash.update(files.get(base)!.data)
    }
    // Release bundles and manifest reads need only the revision. Decode the
    // captured bytes once on source access, never by reopening a mutable path.
    let decoded: Map<string, string> | undefined
    const snapshot: ClientSources = {
      rev: hash.digest('hex').slice(0, 16), entry: base, multi, splash: files.has('client.modules/splash.js'),
      get files() {
        if (!decoded) {
          decoded = new Map()
          for (const [key, source] of files) {
            if (typeof source.data !== 'string') source.data = source.data.toString('utf8')
            decoded.set(key, source.data)
          }
        }
        return decoded
      },
    }
    snapshots.set(snapshot, files)
    return snapshot
  } catch {
    return undefined
  }
}
