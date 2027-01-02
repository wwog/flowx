import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SqliteDefinitions } from '../packages/runtime/src/index.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { expectLength } from './assertions.ts'
import { makeTempDir } from './helpers.ts'

function source(id: string, message = 'hi'): string {
  return JSON.stringify({ id, graph: { nodes: [{ id: 'step', type: 'echo', config: { message } }], edges: [] } })
}

test('saving and deleting refuse replaced files, only a successful delete clears settings', (t) => {
  const dir = makeTempDir('defs-delete-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const deleted: string[] = []
  const definitions = new SqliteDefinitions(db, { workflowDir: dir, onGraphDeleted: (id) => deleted.push(id) })
  const file = join(dir, 'a.flowx.json')
  writeFileSync(file, source('alpha'))
  definitions.registerDirectory(dir)
  definitions.setDisplayTitle('alpha', 'Renamed')
  definitions.setTriggersEnabled('alpha', false)
  const current = definitions.get('alpha')!
  writeFileSync(file, source('other'))
  const graph = JSON.parse(source('alpha', 'edited')).graph
  assert.throws(() => definitions.saveGraph({ id: 'alpha', ...graph }), { code: 'INVALID_STATE' })
  assert.throws(() => definitions.deleteGraph('alpha'), { code: 'INVALID_STATE' })
  assert.deepEqual(definitions.get('alpha'), current)
  assert.equal(readFileSync(file, 'utf8'), source('other'))

  writeFileSync(file, source('alpha'))
  db.exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON workflow_titles
    BEGIN SELECT RAISE(ABORT, 'delete failed'); END`)
  assert.throws(() => definitions.deleteGraph('alpha'), /delete failed/)
  assert.deepEqual(deleted, [])
  assert.deepEqual(definitions.get('alpha'), current)
  assert.equal(definitions.triggersEnabled('alpha'), false)
  assert.equal(readFileSync(file, 'utf8'), source('alpha'))
  db.exec('DROP TRIGGER fail_delete')
  definitions.deleteGraph('alpha')
  assert.deepEqual(deleted, ['alpha'])
  assert.equal(existsSync(file), false)
  assert.deepEqual(definitions.list(), [])
  assert.equal(definitions.get('alpha', current.revision)?.artifact, current.artifact)
  writeFileSync(file, source('alpha', 'again'))
  definitions.registerDirectory(dir)
  assert.equal(definitions.get('alpha')?.title, undefined)
  assert.equal(definitions.triggersEnabled('alpha'), true)
})

test('a canvas save replaces only its own file and preserves the last complete snapshot on failure', t => {
  const dir = makeTempDir()
  const dataDir = makeTempDir()
  const db = openFlowxDatabase(dataDir)
  t.after(() => closeFlowxDatabase(dataDir))
  const defs = new SqliteDefinitions(db, { workflowDir: dir })
  const file = join(dir, 'alpha.flowx.json')
  const backup = join(dir, 'backup')
  writeFileSync(file, source('alpha'), { mode: 0o600 })
  linkSync(file, backup)
  defs.registerDirectory(dir)
  const initial = defs.get('alpha')!
  const spec = { id: 'alpha', ...JSON.parse(source('alpha', 'changed')).graph }
  db.exec("CREATE TRIGGER fail_save BEFORE INSERT ON definitions BEGIN SELECT RAISE(ABORT, 'save failed'); END")
  assert.throws(() => defs.saveGraph(spec), /save failed/)
  assert.throws(() => defs.saveGraph({ ...spec, id: 'new' }), /save failed/)
  assert.deepEqual(defs.get('alpha'), initial)
  assert.deepEqual(readdirSync(dir).sort(), ['alpha.flowx.json', 'backup'])
  assert.equal(readFileSync(file, 'utf8'), source('alpha'))
  db.exec(`DROP TRIGGER fail_save;
    CREATE TABLE missing(id INTEGER PRIMARY KEY);
    CREATE TABLE deferred(id INTEGER REFERENCES missing(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_commit AFTER INSERT ON definitions BEGIN INSERT INTO deferred VALUES (1); END`)
  for (const id of ['alpha', 'new']) assert.throws(() => defs.saveGraph({ ...spec, id }), /FOREIGN KEY/)
  assert.deepEqual(defs.get('alpha'), initial)
  assert.equal(readFileSync(file, 'utf8'), source('alpha'))
  assert.deepEqual(readdirSync(dir).sort(), ['alpha.flowx.json', 'backup'])
  db.exec(`DROP TRIGGER fail_commit;
    CREATE TRIGGER fail_remove AFTER DELETE ON definition_current BEGIN INSERT INTO deferred VALUES (1); END`)
  assert.throws(() => defs.deleteGraph('alpha'), /FOREIGN KEY/)
  assert.deepEqual(defs.get('alpha'), initial)
  assert.equal(readFileSync(file, 'utf8'), source('alpha'))
  assert.equal(statSync(file).mode & 0o777, 0o600)
  db.exec('DROP TRIGGER fail_remove')
  const saved = defs.saveGraph(spec)
  spec.nodes[0].config.message = 'caller mutated'
  assert.deepEqual(defs.load(saved).graph, JSON.parse(saved.artifact).graph)
  assert.deepEqual(defs.load(initial).graph, JSON.parse(initial.artifact).graph)
  assert.deepEqual(defs.load(saved).graph, JSON.parse(saved.artifact).graph)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(readFileSync(backup, 'utf8'), source('alpha'))
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).graph.nodes[0].config.message, 'changed')
  assert.equal(defs.get('alpha', initial.revision)?.artifact, initial.artifact)
})

test('a replaced workflow path cannot redirect a save outside the workflow directory', t => {
  const dir = makeTempDir()
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const defs = new SqliteDefinitions(db, { workflowDir: dir })
  const file = join(dir, 'alpha.flowx.json')
  const outside = join(makeTempDir(), 'copy')
  writeFileSync(file, source('alpha'))
  writeFileSync(outside, source('alpha'))
  defs.registerDirectory(dir)
  unlinkSync(file)
  symlinkSync(outside, file)
  assert.throws(() => defs.saveGraph({ id: 'alpha', nodes: [], edges: [] }), { code: 'INVALID_STATE' })
  assert.equal(readFileSync(outside, 'utf8'), source('alpha'))
})

test('definitions: identical content keeps revision, edits create a new current revision and keep the old one', (t) => {
  const dir = makeTempDir('defs-revisions-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  const aPath = join(workflows, 'a.flowx.json')
  writeFileSync(aPath, source('alpha'))
  writeFileSync(join(workflows, 'b.flowx.json'), source('beta'))

  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db)
  assert.deepEqual(definitions.registerDirectory(workflows), [])
  assert.deepEqual(definitions.list().map((item) => item.id), ['alpha', 'beta'])
  const first = definitions.get('alpha')!
  assert.equal(first.sourcePath, aPath)
  assert.ok(first.revision.length === 64)
  assert.equal(first.title, undefined)

  const changes = () => db.prepare('SELECT total_changes() AS n').get()!.n
  const before = changes()
  const restart = new SqliteDefinitions(db)
  assert.deepEqual(restart.registerDirectory(workflows), [])
  assert.equal(changes(), before)
  const read = t.mock.method(restart, 'get')
  for (const item of restart.editorList()) assert.equal(restart.load(item).id, item.id)
  assert.equal(read.mock.callCount(), 0)
  const duplicate = join(workflows, 'duplicate.flowx.json')
  writeFileSync(duplicate, source('alpha', 'competing'))
  assert.equal(restart.registerDirectory(workflows).length, 2)
  assert.equal(changes(), before)
  unlinkSync(duplicate)

  const spec = JSON.parse(source('alpha'))
  assert.deepEqual(JSON.parse(first.artifact), spec)
  writeFileSync(aPath, JSON.stringify({ graph: spec.graph, id: spec.id }, null, 2))
  assert.deepEqual(definitions.registerDirectory(workflows), [])
  const reformatted = definitions.get('alpha')!
  assert.equal(reformatted.revision, first.revision)
  assert.notEqual(reformatted.sourceHash, first.sourceHash)

  writeFileSync(aPath, source('alpha', 'hello'))
  assert.deepEqual(definitions.registerDirectory(workflows), [])
  const second = definitions.get('alpha')!
  assert.notEqual(second.revision, first.revision)
  assert.equal(second.id, 'alpha')
  assert.equal(definitions.get('alpha', first.revision)!.revision, first.revision)
  assert.equal(definitions.list().find((item) => item.id === 'alpha')!.revision, second.revision)

  const loadedFirst = definitions.load(first)
  const loadedSecond = definitions.load(second)
  assert.equal(loadedFirst.id, 'alpha')
  assert.equal(loadedSecond.id, 'alpha')
  assert.notEqual(loadedFirst, loadedSecond)
  assert.equal(definitions.load(second), loadedSecond)
})

test('definitions: duplicate ids in two files are rejected without registering either id', (t) => {
  const dir = makeTempDir('defs-duplicate-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeFileSync(join(workflows, 'one.flowx.json'), source('same'))
  writeFileSync(join(workflows, 'two.flowx.json'), source('same', 'other'))

  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db)
  const errors = definitions.registerDirectory(workflows)
  expectLength(errors, 2)
  assert.ok(errors.every((item) => item.error.includes('used by multiple workflow files')))
  assert.equal(definitions.get('same'), undefined)
  assert.deepEqual(definitions.list(), [])
})

test('definitions: syntax or graph validation failures are reported per file and do not block valid files', (t) => {
  const dir = makeTempDir('defs-errors-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeFileSync(join(workflows, 'good.flowx.json'), source('good'))
  writeFileSync(join(workflows, 'syntax.flowx.json'), '{')
  writeFileSync(join(workflows, 'no-graph.flowx.json'), JSON.stringify({ id: 'no-graph' }))

  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db)
  const errors = definitions.registerDirectory(workflows)
  expectLength(errors, 2)
  assert.deepEqual(errors.map((item) => item.file).sort(), [join(workflows, 'no-graph.flowx.json'), join(workflows, 'syntax.flowx.json')])
  assert.deepEqual(definitions.list().map((item) => item.id), ['good'])
})

test('registration ignores scripts and rejects executable fields in canvas files', (t) => {
  const dir = makeTempDir('defs-data-only-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db, { workflowDir: dir })
  const marker = join(dir, 'executed')
  const script = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'unexpected')`
  writeFileSync(join(dir, 'ignored.ts'), script)
  writeFileSync(join(dir, 'wrong.flowx.json'), JSON.stringify({ ...JSON.parse(source('wrong')), run: 'unexpected' }))
  assert.deepEqual(definitions.registerDirectory(dir).map((item) => item.file), [join(dir, 'wrong.flowx.json')])
  assert.deepEqual(definitions.list(), [])
  assert.equal(existsSync(marker), false)
})

test('a different data root cannot write outside its workflows directory and keeps pinned revisions', t => {
  const base = makeTempDir()
  const outside = makeTempDir()
  const current = join(base, 'workflows')
  mkdirSync(current)
  const file = join(outside, 'alpha.flowx.json')
  writeFileSync(file, source('alpha'))
  const db = openFlowxDatabase(base)
  t.after(() => closeFlowxDatabase(base))
  const original = new SqliteDefinitions(db, { workflowDir: outside })
  original.registerDirectory(outside)
  const revision = original.get('alpha')!.revision
  const defs = new SqliteDefinitions(db, { workflowDir: current })
  defs.registerDirectory(current)
  assert.equal(defs.get('alpha'), undefined)
  assert.equal(defs.get('alpha', revision)?.revision, revision)
  assert.equal(defs.saveGraph({ id: 'alpha', nodes: [], edges: [] }).sourcePath, join(current, 'alpha.flowx.json'))
  assert.equal(readFileSync(file, 'utf8'), source('alpha'))
})
