/**
 * Shared SQLite connection for a flowx data directory.
 *
 * The first version has exactly one host process per data directory, so a
 * single cached connection is shared by the definitions plugin and the run
 * store.  All operations are synchronous: a state check + append can run in
 * one short transaction without an await in the middle.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

export type FlowxDatabase = DatabaseSync

const connections = new Map<string, FlowxDatabase>()

/** Current data-directory schema version understood by this host. */
export const FLOWX_SCHEMA_VERSION = 1

function normalize(dataDir: string): string {
  return dataDir === ':memory:' ? dataDir : resolve(dataDir)
}

export function databasePath(dataDir: string): string {
  if (dataDir === ':memory:') return ':memory:'
  return join(resolve(dataDir), 'flowx.db')
}

export function openFlowxDatabase(dataDir: string): FlowxDatabase {
  const key = normalize(dataDir)
  const existing = connections.get(key)
  if (existing) return existing

  if (key !== ':memory:') {
    mkdirSync(key, { recursive: true })
  }

  const db = new DatabaseSync(databasePath(dataDir))
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  if (key !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
  }
  try {
    migrateSchema(db)
  } catch (error) {
    db.close()
    throw error
  }
  connections.set(key, db)
  return db
}

export function closeFlowxDatabase(dataDir: string): void {
  const key = normalize(dataDir)
  const db = connections.get(key)
  if (!db) return
  connections.delete(key)
  db.close()
}

export function closeAllFlowxDatabases(): void {
  for (const db of connections.values()) {
    try {
      db.close()
    } catch {
      // ignore close errors during shutdown
    }
  }
  connections.clear()
}

/** Run `fn` in a write transaction.  Re-entrant calls reuse the open txn. */
export function withTransaction<T>(db: FlowxDatabase, fn: () => T): T {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // the original error is more useful
    }
    throw error
  }
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function getSchemaVersion(db: FlowxDatabase): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
  return Number(row?.user_version ?? 0)
}

/**
 * Forward-migrate the data directory.  Version 1 is the baseline: plugin
 * tables are created with IF NOT EXISTS by their owning plugins, so only
 * the version stamp is needed here.  A database written by a newer host is
 * refused rather than guessed at.
 */
export function migrateSchema(db: FlowxDatabase): void {
  const current = getSchemaVersion(db)
  if (current > FLOWX_SCHEMA_VERSION) {
    throw new Error(
      `database schema ${current} is newer than this host (${FLOWX_SCHEMA_VERSION})`,
    )
  }
  if (current < FLOWX_SCHEMA_VERSION) {
    withTransaction(db, () => {
      db.exec(`PRAGMA user_version = ${FLOWX_SCHEMA_VERSION}`)
    })
  }
}
