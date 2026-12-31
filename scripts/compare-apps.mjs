import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
const [expected, installed] = process.argv.slice(2)
function compare(relative) {
  const a = join(expected, relative)
  const b = join(installed, relative)
  const stat = lstatSync(a)
  assert.equal(lstatSync(b).mode & 0o170111, stat.mode & 0o170111, relative)
  if (stat.isDirectory()) {
    const names = readdirSync(a).sort()
    assert.deepEqual(readdirSync(b).sort(), names, relative)
    for (const name of names) compare(join(relative, name))
  } else if (stat.isSymbolicLink()) {
    assert.equal(readlinkSync(b), readlinkSync(a), relative)
  } else {
    const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
    assert.equal(digest(b), digest(a), relative)
  }
}
compare('')
