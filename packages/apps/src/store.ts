import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openFlowxDatabase } from '@flowx/sqlite'
import type { Connection } from './index.ts'

export function connectionStore(dataDir: string) {
  const db = openFlowxDatabase(dataDir)
  db.exec(`CREATE TABLE IF NOT EXISTS app_connections (
    owner TEXT PRIMARY KEY,
    payload BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_local_connections (
    owner TEXT PRIMARY KEY, enabled INTEGER NOT NULL
  )`)
  const keyPath = join(dataDir, 'apps.key')
  let key: Buffer | undefined
  function encryptionKey(create: boolean) {
    if (key) return key
    if (!existsSync(keyPath) && create && !db.prepare('SELECT 1 FROM app_connections LIMIT 1').get()) {
      writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 })
    }
    key = readFileSync(keyPath)
    return key
  }
  return {
    local(owner: string): boolean | undefined {
      const row = db.prepare('SELECT enabled FROM app_local_connections WHERE owner=?').get(owner)
      return row && !!row.enabled
    },
    setLocal(owner: string, enabled: boolean) {
      db.prepare('INSERT OR REPLACE INTO app_local_connections(owner,enabled) VALUES (?,?)').run(owner, Number(enabled))
    },
    has(owner: string): boolean {
      return !!db.prepare('SELECT 1 FROM app_connections WHERE owner = ?').get(owner)
    },
    read(owner: string): Connection | undefined {
      const row = db.prepare('SELECT payload FROM app_connections WHERE owner = ?').get(owner)
      if (!row) return
      const bytes = row.payload as Uint8Array
      const cipher = createDecipheriv('aes-256-gcm', encryptionKey(false), bytes.subarray(0, 12))
      cipher.setAAD(Buffer.from(owner))
      cipher.setAuthTag(bytes.subarray(12, 28))
      const plaintext = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()])
      return JSON.parse(plaintext.toString())
    },
    save(owner: string, value: Connection) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', encryptionKey(true), iv)
      cipher.setAAD(Buffer.from(owner))
      const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
      const payload = Buffer.concat([iv, cipher.getAuthTag(), body])
      db.prepare('INSERT OR REPLACE INTO app_connections (owner, payload) VALUES (?, ?)').run(owner, payload)
    },
    remove(owner: string) {
      db.prepare('DELETE FROM app_connections WHERE owner = ?').run(owner)
    },
  }
}
