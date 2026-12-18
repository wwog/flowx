import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SqliteDefinitions } from '../packages/runtime/src/index.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir } from './helpers.ts'

function source(id: string, message = 'hi'): string {
  return `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: '${id}',
  input: z.object({ name: z.string() }),
  async run(ctx) { return { message: '${message}, ' + ctx.input.name } },
})
`
}

test('definitions: identical content keeps revision, edits create a new current revision and keep the old one', (t) => {
  const dir = makeTempDir('defs-revisions-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  const aPath = join(workflows, 'a.ts')
  writeFileSync(aPath, source('alpha'))
  writeFileSync(join(workflows, 'b.ts'), source('beta'))

  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db)
  assert.deepEqual(definitions.registerDirectory(workflows), [])
  assert.deepEqual(definitions.list().map((item) => item.id), ['alpha', 'beta'])
  const first = definitions.get('alpha')!
  assert.equal(first.sourcePath, aPath)
  assert.ok(first.revision.length === 64)
  assert.equal(first.title, undefined)

  assert.deepEqual(definitions.registerDirectory(workflows), [])
  assert.equal(definitions.get('alpha')!.revision, first.revision)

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
  writeFileSync(join(workflows, 'one.ts'), source('same'))
  writeFileSync(join(workflows, 'two.ts'), source('same', 'other'))

  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db)
  const errors = definitions.registerDirectory(workflows)
  assert.equal(errors.length, 2)
  assert.ok(errors.every((item) => item.error.includes('used by multiple workflow files')))
  assert.equal(definitions.get('same'), undefined)
  assert.deepEqual(definitions.list(), [])
})

test('definitions: syntax or export failures are reported per file and do not block valid files', (t) => {
  const dir = makeTempDir('defs-errors-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeFileSync(join(workflows, 'good.ts'), source('good'))
  writeFileSync(join(workflows, 'syntax.ts'), 'export default {')
  writeFileSync(
    join(workflows, 'no-run.ts'),
    `import { defineWorkflow } from '@flowx/sdk'\nexport default defineWorkflow({ id: 'no-run' })\n`,
  )

  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const definitions = new SqliteDefinitions(db)
  const errors = definitions.registerDirectory(workflows)
  assert.equal(errors.length, 2)
  assert.deepEqual(errors.map((item) => item.file).sort(), [join(workflows, 'no-run.ts'), join(workflows, 'syntax.ts')])
  assert.deepEqual(definitions.list().map((item) => item.id), ['good'])
})
