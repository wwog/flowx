import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { channelDialog, sendWithDeadline } from '../packages/agent/src/channel-dialog.ts'
import { deliverNotices } from '../packages/agent/src/notices.ts'
import { routineCheck } from '../packages/agent/src/pa-approval.ts'
import { agentStore } from '../packages/agent/src/store.ts'
import { closeFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { expectLength } from './assertions.ts'
import { makeTempDir, waitFor } from './helpers.ts'

test('routine checks require a plain, bounded command in the real worker directory', async () => {
  const root = realpathSync(makeTempDir())
  const dir = join(root, 'project')
  mkdirSync(dir)
  writeFileSync(join(dir, 'index.js'), '42')
  writeFileSync(join(dir, '.env'), '')
  writeFileSync(join(root, 'outside.txt'), '')
  symlinkSync(join(root, 'outside.txt'), join(dir, 'link.txt'))
  for (const text of ['git status --short', 'git diff --cached --stat', 'cat index.js', 'node --check index.js', 'rg --files',
    'rg -n main index.js', 'head -n 20 index.js', 'git --no-pager diff --name-status']) {
    assert.ok(await routineCheck(dir, dir, text), text)
    assert.ok(!await routineCheck(dir, root, text), text)
  }
  for (const text of ['rg --pre bash index.js', 'tail -f index.js', 'ls ..', 'cat link.txt', 'cat ../outside.txt', 'cat .env', 'cat absent', 'cat /etc/passwd', 'git push',
    'git status --short; git push', 'pwd\nrm -rf .', 'ls | bash', 'curl example.org', 'node index.js', 'pnpm test', 'sudo ls']) {
    assert.ok(!await routineCheck(dir, dir, text), text)
  }
})

test('PA sends apparently read-only Git checks to the user if Git can execute configured programs', async () => {
  const root = realpathSync(makeTempDir())
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: root })
  git('init', '--quiet')
  for (const key of ['core.fsmonitor', 'filter.custom.clean', 'diff.custom.textconv']) {
    git('config', key, './unexpected-program')
    assert.equal(await routineCheck(root, root, 'git status --short'), false)
    assert.equal(await routineCheck(root, root, 'git diff --stat'), false)
    git('config', '--unset', key)
  }
})

test('IM approval retries the live prompt, checks quote and time, and accepts one localized decision', async () => {
  const sent: string[] = [], results: boolean[] = []
  const owner = new AbortController()
  const dialog = channelDialog(async message => {
    sent.push(message)
    if (sent.length === 1) throw Error('offline')
    return ['receipt-' + sent.length]
  }, owner.signal, () => {}, () => assert.fail('no question'), () => true)
  const prompt = (id: string) => ({ turn: 'one', request: { id, title: '允许 Codex 运行此命令吗？', detail: '' },
    reply({ accept }: { accept: boolean }) { results.push(accept) } })
  dialog.update(prompt('1'))
  await new Promise(resolve => setImmediate(resolve))
  dialog.retry(Date.now())
  expectLength(sent, 1)
  dialog.retry(Date.now() + 61_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(sent[1], /Allow Codex to run this command.*Reply with Allow \/ Deny/s)
  const respond = (text: string, replyTo?: string, receivedAt?: number) =>
    dialog.respond({ id: text, text, replyTo, receivedAt }, { approvalOnly: true })
  assert.equal(respond('Do not allow'), false)
  assert.ok(respond('yes', 'wrong'))
  assert.ok(respond('允许', undefined, 1))
  assert.deepEqual(results, [])
  assert.ok(respond('Yes!', 'receipt-2'))
  assert.ok(respond('允许', 'receipt-2'))
  assert.deepEqual(results, [true])
  dialog.update(prompt('2'))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(respond('拒絕。'))
  assert.deepEqual(results, [true, false])
  dialog.update()
  assert.equal(respond('ok'), false)
  assert.equal(respond('no'), false)
})

test('delivery deadline releases a stuck connector even if it ignores the abort signal', async t => {
  const expiry = new AbortController()
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 30_000)
    return expiry.signal
  })
  const promise = sendWithDeadline(() => new Promise(() => {}), 'hello', new AbortController().signal)
  expiry.abort()
  await assert.rejects(promise, { name: 'AbortError' })
})

test('uncertain PA notices back off and turn into a reminder, never replaying text after a crash', async t => {
  const dir = makeTempDir()
  t.after(() => closeFlowxDatabase(dir))
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const dest = { routes: ['telegram'], chat: 'pa', local: false }
  const messages: string[] = []
  const first = agentStore(dir).notices
  const options = {
    channel: () => ({ chat: 'pa', async send(text: string) {
      messages.push(text)
      if (messages.length === 1) throw Error('ambiguous')
    } }),
    valid: () => true, english: () => true, changed() {},
  }
  first.enqueue('job', dest, 'result', [])
  const flush = deliverNotices(first, new AbortController().signal, options)
  flush()
  flush()
  await waitFor(() => first.state('job') === 'remind')
  flush('telegram')
  assert.deepEqual(messages, ['result'])
  first.enqueue('crash', dest, 'private', [])
  assert.ok(first.claim(first.due(now)[0]))
  closeFlowxDatabase(dir)
  const restored = agentStore(dir).notices
  const retry = deliverNotices(restored, new AbortController().signal, options)
  retry()
  await waitFor(() => !restored.state('crash'))
  expectLength(messages, 2)
  now += 60_001
  retry()
  await waitFor(() => !restored.state('job'))
  expectLength(messages, 3)
  assert.ok(messages.slice(1).every(m => m.includes('Task center') && !/result|private/.test(m)))
  restored.enqueue('opt-out', { ...dest, local: true }, 'private', [])
  restored.disableCopies()
  assert.equal(restored.state('opt-out'), undefined)
  restored.enqueue('ttl', dest, 'expired', [])
  now += 86_400_001
  retry()
  assert.equal(restored.state('ttl'), undefined)
  expectLength(messages, 3)
})

test('disabling local copies revokes in-flight sends without cancelling phone-originated notices', async t => {
  const dir = makeTempDir()
  t.after(() => closeFlowxDatabase(dir))
  const store = agentStore(dir).notices
  const home = { chat: 'pa', local: true, routes: ['tg'] }
  const signals = new Map<string, AbortSignal>()
  const done = Promise.withResolvers<void>()
  const flush = deliverNotices(store, new AbortController().signal, {
    channel: id => ({ chat: home.chat, async send(_, signal) {
      signals.set(id, signal)
      await done.promise
    } }),
    valid: () => true, english: () => false, changed() {},
  })
  store.enqueue('copy', home, 'copy', [])
  store.enqueue('phone', { ...home, local: false, routes: ['wx'] }, 'original', [])
  flush()
  flush.disableCopies()
  assert.equal(signals.get('tg')?.aborted, true)
  assert.equal(signals.get('wx')?.aborted, false)
  assert.equal(store.state('copy'), undefined)
  assert.equal(store.state('phone'), 'sending')
  done.resolve()
  await waitFor(() => !store.state('phone'))
})
