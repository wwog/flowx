import type { Context, PluginStorage } from '@flowx/kernel'
import { canonicalJson } from '@flowx/runtime'
import { openFlowxDatabase } from '@flowx/sqlite'

export function pluginStorage(ctx: Context, dataDir: string): PluginStorage {
  ctx.fiber.assertActive(ctx)
  const db = openFlowxDatabase(dataDir)
  const owner = ctx.fiber.name
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_storage (
    plugin TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (plugin, key)
  )`)
  const read = db.prepare('SELECT value FROM plugin_storage WHERE plugin = ? AND key = ?')
  const list = db.prepare(`SELECT key, value FROM plugin_storage
    WHERE plugin = ? AND substr(key, 1, length(?)) = ? ORDER BY key`)
  const write = db.prepare('INSERT OR REPLACE INTO plugin_storage (plugin, key, value) VALUES (?, ?, ?)')
  const remove = db.prepare('DELETE FROM plugin_storage WHERE plugin = ? AND key = ?')
  function check(key: string, writing = false) {
    ctx.fiber.assertActive(ctx)
    if (typeof key !== 'string' || !key || key.includes('\0')) throw new TypeError('Storage key must be a non-empty string')
    if (writing && ctx.fiber.state !== 'active') throw new Error('Cannot write storage during registration')
  }
  return {
    get(key: string) {
      check(key)
      const row = read.get(owner, key)
      return row && JSON.parse(row.value as string)
    },
    entries(prefix = '') {
      ctx.fiber.assertActive(ctx)
      return list.all(owner, prefix, prefix).map(row => [row.key as string, JSON.parse(row.value as string)])
    },
    set(key: string, value: unknown) {
      check(key, true)
      write.run(owner, key, canonicalJson(value))
    },
    delete(key: string) {
      check(key, true)
      remove.run(owner, key)
    },
  }
}
