import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { directoryRead } from '@flowx/server'
import type { DefinitionSummary } from '@flowx/runtime'

const databaseFiles = new Set(['flowx.db', 'flowx.db-shm', 'flowx.db-wal', 'flowx.db-journal'])

export async function storageUsage(dataDir: string, definitions: DefinitionSummary[]) {
  const current = new Map(definitions.map(record => [record.sourcePath, record]))
  const bytes = { workflows: 0, plugins: 0, database: 0, blobs: 0, agent: 0, other: 0 }
  const workflows: { name: string; id?: string; bytes: number }[] = []
  const plugins: { name: string; dir: string; bytes: number }[] = []
  let partial = false

  // Keep metadata requests bounded even for worktrees with large dependency directories.
  async function measure(path: string) {
    let size = 0
    let hasManifest = false
    const manifest = join(path, 'plugin.json')
    const pending = [path]
    while (pending.length) {
      await Promise.all(pending.splice(-16).map(async file => {
        try {
          const stat = await lstat(file)
          if (stat.isFile()) {
            size += stat.size
            if (file === manifest) hasManifest = true
          } else if (stat.isDirectory()) {
            for (const child of await directoryRead(() => readdir(file))) pending.push(join(file, child))
          }
        } catch {
          partial = true
        }
      }))
    }
    return { size, hasManifest }
  }

  for (const entry of await directoryRead(() => readdir(dataDir, { withFileTypes: true }))) {
    const path = join(dataDir, entry.name)
    if (entry.isDirectory() && (entry.name === 'workflows' || entry.name === 'plugins')) {
      const children = await directoryRead(() => readdir(path, { withFileTypes: true })).catch(() => {
        partial = true
        return []
      })
      for (const child of children) {
        const file = join(path, child.name)
        const { size, hasManifest } = await measure(file)
        if (entry.name === 'workflows' && child.isFile() && child.name.endsWith('.flowx.json')) {
          const record = current.get(file)
          workflows.push({ name: record?.title || record?.id || child.name, id: record?.id, bytes: size })
          bytes.workflows += size
        } else if (entry.name === 'plugins' && child.isDirectory() && hasManifest) {
          plugins.push({ name: child.name, dir: file, bytes: size })
          bytes.plugins += size
        } else bytes.other += size
      }
      continue
    }
    const { size } = await measure(path)
    if (entry.isFile() && databaseFiles.has(entry.name)) bytes.database += size
    else if (entry.name === 'blobs') bytes.blobs += size
    else if (entry.name === 'agent-workspaces' || entry.name === 'agent-attachments' || entry.name === 'codex') bytes.agent += size
    else bytes.other += size
  }
  const largestFirst = (a: { bytes: number }, b: { bytes: number }) => b.bytes - a.bytes
  return {
    dataDir, partial, bytes, total: Object.values(bytes).reduce((sum, n) => sum + n, 0),
    workflows: workflows.sort(largestFirst), plugins: plugins.sort(largestFirst),
  }
}
