import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { makeTempDir, sleep } from './helpers.ts'
import { agentJson } from './agent-helpers.ts'
import { hostFor } from './host-helpers.ts'
import { browserContext, browserInstructions, frontendCheck } from '../packages/agent/src/browser.ts'
import type { TurnSink } from '../packages/agent/src/provider.ts'
import type { DiscoveryTool } from '../packages/discovery/src/types.ts'

async function setup(t: TestContext) {
  const dataDir = makeTempDir()
  const dir = join(dataDir, 'plugins', 'test-browser')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'test-browser', version: '0.1.0', entry: './index.mjs' }))
  writeFileSync(join(dir, 'index.mjs'), `
    export const inject = ['agents']
    export function apply(ctx) {
      for (const id of ['direct', 'bridge']) ctx.agents.register({
        id, name: id, supportsTools: id === 'direct', supportsMcp: id === 'bridge',
        modes: [{ id:'auto', name:'auto', policy:'auto' }],
        models: async () => [],
        async run(input, sink) {
          const args = JSON.parse(input.text)
          let result
          if (input.mcp) {
            const {url, headers} = input.mcp
            const response = await fetch(url, { method: 'POST', headers: { ...headers, 'content-type':'application/json' },
              body: JSON.stringify({ jsonrpc:'2.0', method:'tools/call', id:1, params:{name:'flowx_browser', arguments:args} }) })
            const {result:reply} = await response.json()
            result = reply?.isError ? 'error' : reply?.content.map(part => part.type).join(',')
          } else {
            const tool = input.tools?.tools.find(tool => tool.name === 'flowx_browser')
            const output = await tool?.execute(args)
            if (args.action === 'logs' && output?.success) {
              const text = JSON.parse(output.text).result[0].message
              result = text.includes('redacted') && !text.includes('fixtureSecret') ? 'redacted' : 'raw'
            } else result = tool ? output.success ? 'ok' : 'error' : 'missing'
          }
          sink.item({type:'message', id:'reply', text:result, phase:'final_answer'})
        },
      })
    }
  `)
  const key = randomUUID()
  const host = await hostFor(t, { dataDir, desktopKey: key, enabledPlugins: ['flowx-server', 'flowx-agent', 'test-browser'] })
  const client = randomUUID()
  function send(body: object, secret: string = key) {
    return host.url('/api/agent/desktop-browser', {
      method: 'POST', headers: { 'x-flowx-desktop': secret }, body: { client, ...body },
    })
  }
  const poll = async () => (await (await send({ op: 'poll' })).json()).job
  const turn = (provider: string, args: object, browserClient = client) => agentJson(host, '/turns', {
    text: JSON.stringify({ title: 'Browser step', ...args }), provider, browserClient,
  })
  async function completed(chat: string) {
    for (let n = 0; n < 200; n++) {
      const data = await agentJson(host, '/chats/' + chat)
      if (data.turns[0]?.status === 'completed') return data.turns[0]
      if (data.turns[0]?.error) assert.fail(data.turns[0].error)
      await sleep(10)
    }
    assert.fail('Browser turn timed out')
  }
  assert.equal((await send({ op: 'connect' })).status, 200)
  return { host, client, send, poll, turn, completed }
}

test('desktop browser bridges MCP images and direct provider tools without persisting page content', { timeout: 8000 }, async t => {
  const { client, send, poll, turn, completed } = await setup(t)
  assert.equal((await send({ op: 'poll' }, 'incorrect')).status, 403)
  for (const provider of ['bridge', 'direct']) {
    const next = poll()
    const { chat } = await turn(provider, { action: 'screenshot' })
    const job = await next
    assert.equal(job.chat, chat)
    assert.equal(job.command.action, 'screenshot')
    assert.deepEqual(await (await send({ client: randomUUID(), op: 'reply', request: job.id, reply: {} })).json(), { ok: false })
    const reply = { op: 'reply', request: job.id, reply: { result: { text: 'private page content' }, tab: 'example', image: '/9j/AA==' } }
    assert.deepEqual(await (await send(reply)).json(), { ok: true })
    assert.deepEqual(await (await send(reply)).json(), { ok: false })
    const saved = await completed(chat)
    assert.equal(saved.items.at(-1).text, provider === 'bridge' ? 'text,image' : 'ok')
    assert.equal(saved.items[0].tool.browser.tab, 'example')
    assert.equal(saved.items[0].status, 'completed')
    assert.ok(!JSON.stringify(saved).includes(client))
    assert.doesNotMatch(JSON.stringify(saved), /private page content|\/9j\//)
    assert.equal((await poll()).command.action, 'end')
  }
  const { chat } = await turn('direct', { action: 'tabs' }, randomUUID())
  assert.equal((await completed(chat)).items.at(-1).text, 'missing')
  for (const args of [
    { action: 'wait', state: 'enabled' }, { action: 'wait', locator: { text: 'a' }, timeoutMs: -1 },
    { action: 'locate', locator: { selector: '*' } }, { action: 'locate', locator: {} },
    { action: 'snapshot', frame: 123 }, { action: 'viewport', width: 10, height: 4000 },
    { action: 'screenshot', clip: { x: 1, y: -1, width: 100, height: 100 } },
    { action: 'screenshot', fullPage: true, clip: { x: 0, y: 0, width: 100, height: 100 } },
    { action: 'upload', ref: 'input', files: ['/example'] }, { action: 'download', path: 'dst' },
    { action: 'attach', tab: 'unknown' }, { action: 'mark', keep: 'invalid' },
    { action: 'takeover', reason: 'invalid' }, { action: 'snapshot', reason: 'authentication' },
    { action: 'open', url: 'file:///etc/hosts' }, { action: 'eval' }, { action: 'click', ref: 'a', script: '1' }]) {
    const { chat } = await turn('direct', args)
    assert.equal((await completed(chat)).items.at(-1).text, 'error')
  }
})

test('stopping a browser turn cancels a pending takeover and rejects stale replies', { timeout: 8000 }, async t => {
  const { host, send, poll, turn } = await setup(t)
  const next = poll()
  const started = await turn('direct', { action: 'takeover', reason: 'authentication' })
  const job = await next
  assert.equal(job.command.reason, 'authentication')
  await agentJson(host, '/chats/' + started.chat + '/interrupt', { turn: started.turn })
  const events = [await poll(), await poll()]
  assert.equal(events.find(e => e.command.action === 'cancel')?.id, job.id)
  assert.equal(events.find(e => e.command.action === 'end')?.session, job.session)
  const late = await send({ op: 'reply', request: job.id, reply: { result: 'late' } })
  assert.deepEqual(await late.json(), { ok: false })
})


test('browser context is bounded, strips URL secrets and pins only explicitly mentioned pages', () => {
  const message = '@Browser[abcd1234def0] compare this'
  const { prefix, mentions } = browserContext({ count: 2, url: 'https://user:secret@site.test/view?q=secret#secret',
    mentions: ['abcd1234def0', '111111111111'], extra: 'secret' }, message)
  assert.deepEqual(mentions, ['abcd1234def0'])
  assert.match(prefix, /"openTabs":2/)
  assert.match(prefix, /https:\/\/site.test\/view/)
  assert.doesNotMatch(prefix, /secret|111111111111/)
  assert.match(prefix, /Never substitute/)
  assert.equal(browserContext(undefined, 'hello').prefix, '')
  assert.match(browserInstructions, /@Browser/)
  assert.match(browserInstructions, /After significant frontend edits/)
})

test('host frontend verification uses one user-supplied loopback target only after a UI change', async () => {
  const calls: string[] = []
  const tool = {
    async execute(args: { action: string }) {
      calls.push(args.action)
      return { success: true, text: '{"result":{"ready":"complete"}}' }
    },
  } as DiscoveryTool
  const sink = { signal: new AbortController().signal } as TurnSink
  for (const text of ['http://localhost.evil', 'http://127.0.0.1:1234@other.test', 'https://example.com',
    '不用浏览器 http://localhost:3000', 'use Chrome http://localhost:3000', 'http://localhost:80 http://localhost:81']) {
    assert.equal(frontendCheck(text, sink, tool), undefined)
  }
  const resolve = () => frontendCheck('修改这个页面 http://127.0.0.1:1234/', sink, tool)!
  assert.ok(frontendCheck('修改 localhost:3000/preview', sink, tool))
  const page = resolve()
  const changed = (path: string) => [{ path, added: 1, removed: 0, preview: { lines: [] } }]
  page.sink.changes!(changed('backend.ts'))
  await page.verify()
  assert.deepEqual(calls, [])
  page.sink.changes!(changed('src/component.tsx'))
  await page.verify()
  assert.deepEqual(calls, ['open', 'screenshot', 'finish'])
  const done = resolve()
  done.sink.changes!(changed('src/component.vue'))
  await done.tool.execute({ action: 'snapshot' })
  await done.verify()
  assert.deepEqual(calls.slice(3), ['snapshot'])
  const listed = resolve()
  await listed.tool.execute({ action: 'tabs' })
  listed.sink.changes!(changed('src/views/editor.ts'))
  await listed.verify()
  await listed.verify()
  assert.deepEqual(calls.slice(4), ['tabs', 'open', 'screenshot', 'finish'])
})

test('browser console redacts credentials and does not persist logs', async t => {
  const { send, poll, turn, completed } = await setup(t)
  const next = poll()
  const { chat } = await turn('direct', { action: 'logs' })
  const job = await next
  assert.equal(job.command.action, 'logs')
  await send({ op: 'reply', request: job.id, reply: { result: [{ level: 'error', message: 'Bearer fixtureSecret' }] } })
  const saved = await completed(chat)
  assert.equal(saved.items.at(-1).text, 'redacted')
  assert.doesNotMatch(JSON.stringify(saved), /fixtureSecret|Bearer|redacted credential/)
})
