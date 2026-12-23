import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { readPluginManifest } from '@flowx/host'

type Manifest = ReturnType<typeof readPluginManifest>

// Bind confirmation to the entire staged copy, including imported helpers and assets.
export async function fingerprint(dir: string, currentVersion: string | undefined, enabled: boolean, signal?: AbortSignal) {
  const hash = createHash('sha256').update(JSON.stringify([currentVersion, enabled]))
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const file = join(dir, path)
    const stat = statSync(file)
    hash.update(JSON.stringify([path, stat.mode, stat.isFile() ? stat.size : null]))
    if (stat.isFile()) {
      for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
    }
  }
  return hash.digest('hex')
}

// Never import the candidate or run apply() to populate an approval dialog.
// Authors can enumerate dynamically generated registrations in plugin.json.
export function registrations(manifest: Manifest) {
  const declared = JSON.parse(readFileSync(join(manifest.dir, 'plugin.json'), 'utf8')).registrations
  const groups = ['nodes', 'triggers', 'routes', 'services', 'pages', 'views', 'slots', 'clientServices', 'requires', 'clientRequires']
  const result: Record<string, string[]> = {}
  for (const key of groups) {
    const values = declared?.[key]
    result[key] = Array.isArray(values) ? values.filter(v => typeof v === 'string' && v.trim()) : []
  }
  function scan(path: string, client: boolean) {
    if (statSync(path).size > 1024 * 1024) return
    const code = readFileSync(path, 'utf8')
    function collect(key: string, pattern: RegExp) {
      for (const match of code.matchAll(pattern)) result[key].push(match.slice(1).join(' '))
    }
    const inject = code.match(/\bexport\s+const\s+inject\s*=\s*\[([^\]]*)\]/)?.[1]
    for (const match of inject?.matchAll(/['"]([^'"]+)['"]/g) ?? []) {
      result[client ? 'clientRequires' : 'requires'].push(match[1])
    }
    collect(client ? 'clientServices' : 'services', /\.provide\(\s*['"]([^'"]+)['"]\s*,/g)
    if (client) {
      collect('pages', /\.shell\.registerPage\(\s*\{[^{}]*?\bid\s*:\s*['"]([^'"]+)['"]\s*[,}]/g)
      collect('views', /\.slots\.register\(\s*['"]([^'"]+)['"]\s*,/g)
      collect('slots', /\.slots\.define\(\s*['"]([^'"]+)['"]/g)
    } else {
      collect('nodes', /\.nodes\.register\(\s*\{[^{}]*?\bname\s*:\s*['"]([^'"]+)['"]\s*[,}]/g)
      collect('triggers', /\.triggers\.register\(\s*\{[^{}]*?\b(?:name|type)\s*:\s*['"]([^'"]+)['"]\s*[,}]/g)
      collect('routes', /\.server\.route\(\s*['"]([A-Za-z]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,/g)
    }
  }
  if (manifest.entry) scan(manifest.entry, false)
  if (manifest.client) scan(manifest.client, true)
  for (const key of groups) result[key] = [...new Set(result[key])]
  return result
}
