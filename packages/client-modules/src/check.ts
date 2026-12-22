import { readFileSync } from 'node:fs'
import { basename, posix } from 'node:path'
import { SourceTextModule } from 'node:vm'
import { readClientSources, sharedImports, vendorFiles } from './sources.ts'

// Run only in the disposable checker. Link the actual published files, without
// calling evaluate(), so top-level browser code and plugin effects never run.
function check(path: string) {
  const snapshot = readClientSources(path)
  if (!snapshot.rev) throw new Error('Cannot read client sources')
  const entry = basename(path)
  const files = snapshot.tree?.files ?? new Map([[entry, readFileSync(path, 'utf8')]])
  const imports = new Map(Object.entries(sharedImports))
  const modules = new Map<string, SourceTextModule>()
  function parse(key: string, source: string) {
    try {
      modules.set(key, new SourceTextModule(source, { identifier: key }))
    } catch (error) {
      throw new Error(key + ': ' + String(error))
    }
  }
  for (const [key, source] of files) parse(key, source)
  for (const [key, mod] of modules) {
    mod.linkRequests(mod.moduleRequests.map(({ specifier }) => {
      const vendor = imports.get(specifier) ?? (specifier.startsWith('/flowx/vendor/') ? specifier : undefined)
      if (vendor && !modules.has(vendor)) {
        const path = vendorFiles.get(vendor.slice('/flowx/vendor/'.length))
        if (path) parse(vendor, readFileSync(path, 'utf8'))
      }
      const local = specifier.startsWith('./') || specifier.startsWith('../')
      const target = vendor ?? (local ? posix.join(posix.dirname(key), specifier) : '')
      const dependency = modules.get(target)
      if (!dependency) throw new Error(key + ': unavailable client import ' + specifier)
      return dependency
    }))
  }
  for (const mod of modules.values()) {
    if (mod.status === 'unlinked') mod.instantiate()
  }
  if (!Object.getOwnPropertyNames(modules.get(entry)!.namespace).includes('apply')) {
    throw new Error(entry + ': missing client export apply')
  }
}

try {
  check(process.argv[2]!)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
