import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import {
  FLOWX_SCHEMA_VERSION,
  closeFlowxDatabase,
  databasePath,
  getSchemaVersion,
  openFlowxDatabase,
  withTransaction,
} from '../packages/sqlite/src/index.ts'
import { makeTempDir } from './helpers.ts'

test('sqlite: fresh databases are stamped with the current schema version', (t) => {
  const dir = makeTempDir('sqlite-version-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  assert.equal(FLOWX_SCHEMA_VERSION, 1)
  assert.equal(getSchemaVersion(db), FLOWX_SCHEMA_VERSION)
  assert.equal(openFlowxDatabase(dir), db, 'the data directory shares one connection')
})

test('sqlite: a data directory written by a newer host is refused, not guessed at', (t) => {
  const dir = makeTempDir('sqlite-future-')
  const raw = new DatabaseSync(databasePath(dir))
  raw.exec('PRAGMA user_version = 999')
  raw.close()
  assert.throws(
    () => openFlowxDatabase(dir),
    /database schema 999 is newer than this host \(1\)/,
  )
  // A failed open must not leave a broken connection cached.
  const repair = new DatabaseSync(databasePath(dir))
  repair.exec('PRAGMA user_version = 1')
  repair.close()
  const db = openFlowxDatabase(dir)
  assert.equal(getSchemaVersion(db), 1)
  closeFlowxDatabase(dir)
})

test('sqlite: withTransaction commits on success and rolls back on error', (t) => {
  const dir = makeTempDir('sqlite-txn-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  db.exec('CREATE TABLE t (value TEXT NOT NULL)')
  const insert = db.prepare('INSERT INTO t (value) VALUES (?)')
  insert.run('one')
  withTransaction(db, () => {
    insert.run('two')
    // Re-entrant withTransaction must join the open transaction.
    withTransaction(db, () => insert.run('three'))
  })
  assert.throws(
    () =>
      withTransaction(db, () => {
        insert.run('rolled-back')
        throw new Error('boom')
      }),
    /boom/,
  )
  const rows = db.prepare('SELECT value FROM t ORDER BY rowid').all() as Array<{ value: string }>
  assert.deepEqual(rows.map((row) => row.value), ['one', 'two', 'three'])
})
