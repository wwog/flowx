/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { mockEventSource, moduleUrl, setupClient } from './dom.ts'
import { waitFor } from './helpers.ts'
import { hostFor } from './host-helpers.ts'
// @ts-expect-error Browser modules are plain JavaScript.
import { defineMessages } from '../packages/client-modules/src/i18n.js'
// @ts-expect-error Browser modules are plain JavaScript.
import { displayCatalog } from '../plugins/ui-workbench/client.modules/actions/workflows.js'
// @ts-expect-error Browser modules are plain JavaScript.
import { nodeDisplayTitle } from '../plugins/ui-workbench/client.modules/model/graph.js'
// @ts-expect-error Browser modules are plain JavaScript.
import { nodeWarnings } from '../plugins/ui-workbench/client.modules/model/diagnostics.js'
// @ts-expect-error Browser modules are plain JavaScript.
import { groupSummary } from '../plugins/flowx-agent/client.modules/activity-summary.js'
// @ts-expect-error Browser modules are plain JavaScript.
import { promptLabels } from '../plugins/flowx-agent/client.modules/prompts.js'
// @ts-expect-error Browser modules are plain JavaScript.
import { summary } from '../plugins/flowx-plugins/client.modules/approval.js'

test('labels and activity counts follow language changes after the modules are loaded', async t => {
  const kernel = await setupClient(t)([])
  const activity = [
    { category: 'read', glyph: 'book', paths: ['a', 'b'] },
    { category: 'command', glyph: 'terminal', paths: [] },
  ]
  const install = () => summary({ plugin: { name: 'demo', version: '1' }, registrations: { nodes: ['sample'] } })
  assert.equal(promptLabels.approval, '待审批')
  assert.match(install().textContent, /工作流节点/)
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  assert.equal(promptLabels.approval, 'Awaiting approval')
  assert.match(install().textContent, /Workflow nodes/)
  assert.equal(groupSummary(activity).text, 'Read 2 files · Ran one command')
  assert.equal(groupSummary([{ source: '浏览器', glyph: 'browser' }]).text, 'Used Browser')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  assert.equal(groupSummary(activity).text, '已读取2 个文件已运行一条命令')
  assert.equal(promptLabels.input, '需要用户输入')
})

test('language is stored on the host, validated at boot and shipped with the client modules', async t => {
  const { url } = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-client-modules', 'ui-shell'] })
  const write = (value: string) => url('/flowx/storage/ui-shell?key=locale', { method: 'PUT', body: { value } })
  await write('en')
  const html = await (await url('/')).text()
  assert.match(html, /<html lang="en-US"/)
  assert.match(html, /"locale":"en"/)
  assert.match(html, /"@flowx\/client-modules\/i18n"/)
  assert.equal((await url('/flowx/vendor/i18n.js')).status, 200)
  await write('unknown')
  assert.match(await (await url('/')).text(), /<html lang="zh-CN"/)
})

test('changing language keeps the settings pane, scroll, focus, plugin instance and draft', async t => {
  const start = setupClient(t)
  const sources = mockEventSource(t)
  const writes: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    writes.push([path, init.method, JSON.parse(String(init.body)).value])
    return Response.json({ ok: true })
  })
  const demo = { name: 'demo', url: moduleUrl(`
    export const inject = ['shell', 'locale']
    export function apply(ctx) {
      ctx.shell.registerPage({ id: 'demo', label: { zh: '测试', en: 'Example' } },
        () => document.createElement('textarea'))
    }
  `) }
  const kernel = await start(['ui-shell', demo], { lastPage: 'demo' }, '/events')
  const locale = kernel.get('locale')
  const draft = document.querySelector('textarea')!
  draft.value = '草稿'
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  find('[data-nav=settings]').click()
  const pane = find('.fx-settings')
  pane.scrollTop = 92
  const control = find('[data-preference=locale]')
  control.focus()
  control.click()
  Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(x => x.textContent === 'English')!.click()
  await waitFor(() => locale.current === 'en')
  assert.deepEqual(writes, [['/flowx/storage/ui-shell?key=locale', 'PUT', 'en']])
  assert.equal(find('.fx-settings'), pane)
  assert.equal(pane.scrollTop, 92)
  assert.equal(find('[aria-label=Language]'), control)
  assert.equal(document.activeElement, control)
  assert.equal(document.documentElement.lang, 'en-US')
  assert.equal(find('[data-nav=demo] .fx-nav-item-label').textContent, 'Example')
  assert.equal(find('[data-nav=demo]').hasAttribute('data-tooltip'), false)
  assert.equal(find('.fx-settings h1').textContent, 'Appearance')
  sources[0]!.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  assert.equal(locale.current, 'zh')
  assert.equal(find('[data-nav=demo] .fx-nav-item-label').textContent, '测试')
  find('[data-nav=demo]').click()
  assert.equal(document.querySelector('textarea'), draft)
  assert.equal(draft.value, '草稿')
  assert.equal(writes.length, 1)
})

test('system locale follows browser languages, plugin dictionaries are scoped and formatting is single-pass', async t => {
  const start = setupClient(t)
  const languages = ['fr-FR', 'zh-Hant', 'en']
  Object.defineProperty(window.navigator, 'languages', { get: () => languages })
  const kernel = await start([], { locale: 'system' })
  const locale = kernel.get('locale')
  const a = defineMessages({ zh: { title: '标题', other: '原文' }, en: { title: 'Title {name} {{loop.index}} {left}' } })
  const b = defineMessages({ en: { title: 'Other plugin' } })
  assert.equal(a('title'), '标题')
  assert.equal(locale.resolveText(a.label('title')), '标题')
  assert.equal(locale.resolveText('plain text'), 'plain text')
  languages.splice(1)
  window.dispatchEvent(new window.Event('languagechange'))
  assert.equal(a.tag, 'en-US')
  assert.equal(a('title', { name: '{left}', left: '$&' }), 'Title {left} {{loop.index}} $&')
  assert.equal(b('title'), 'Other plugin')
  assert.equal(a('other'), '原文')
  assert.equal(a('toString'), 'toString')
  await assert.rejects(locale.set('invalid'), RangeError)
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 500 }))
  await assert.rejects(locale.set('zh'))
  assert.equal(locale.preference, 'system')
  assert.equal(locale.current, 'en')
})

test('a delayed save acknowledgement cannot overwrite a newer preference from another window', async t => {
  const start = setupClient(t)
  const events = mockEventSource(t)
  const reply = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', () => reply.promise)
  const kernel = await start([], {}, '/events')
  const locale = kernel.get('locale')
  const saving = locale.set('en')
  for (const language of ['en', 'zh']) {
    events[0]!.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: language } })
    assert.equal(locale.current, language)
  }
  reply.resolve(Response.json({ ok: true }))
  await saving
  assert.equal(locale.current, 'zh')
  assert.equal(kernel.manifest.preferences.locale, 'zh')
})

test('only node display annotations use the owning plugin translator', async t => {
  const start = setupClient(t)
  await start([{ name: 'demo', url: moduleUrl(`
    export function translate(value) { return value === '循环' ? 'Repeat' : value }
    export function apply() {}
  `) }], { locale: 'en' })
  const field = { title: '循环', enum: ['循环'], default: '循环' }
  const meta = { name: 'sample', title: '循环', inputSchema: { properties: { '循环': field } } }
  const state: any = {}
  displayCatalog(state, { nodes: [{ ...meta, plugin: 'demo' }, { ...meta, plugin: 'other' }, { ...meta, builtin: true }] })
  assert.deepEqual(state.nodeMeta.map((node: typeof meta) => node.title), ['Repeat', '循环', 'Loop'])
  assert.deepEqual(state.nodeMeta[0].inputSchema.properties['循环'], { ...field, title: 'Repeat' })
  assert.equal(field.title, '循环')
  assert.equal(nodeDisplayTitle(state, { type: 'sample', title: '循环' }), 'Repeat')
  assert.equal(nodeDisplayTitle(state, { type: 'sample', title: '自定义名称' }), '自定义名称')
})

test('host and editor validation share the translated label without duplicating warnings', async t => {
  await setupClient(t)([], { locale: 'en' })
  const node = { id: 'sample', type: 'sample', config: {} }
  const issues = [
    { nodeId: node.id, kind: 'input', field: 'command', message: '请填写「命令」' },
    { nodeId: node.id, kind: 'graph', message: '从入口无法到达此节点，请检查连线' },
  ]
  const graph = { nodes: [node], edges: [] }
  const state = {
    workflow: { graph, check: { issues } }, draft: graph,
    nodeMeta: [{ name: node.type, inputSchema: { required: ['command'], properties: { command: { title: 'Command' } } } }],
  }
  const warnings = nodeWarnings(state, node)
  assert.equal(warnings.length, 2)
  assert.equal(warnings[0].message, 'Enter “Command”')
  assert.match(warnings[1].message, /unreachable/)
  assert.equal(issues[0]!.message, '请填写「命令」')
})

test('discovery templates switch languages in place and preserve user text and host metadata', async t => {
  const { host: { ctx } } = await hostFor(t)
  const session = ctx.discovery!.session({ scope: 'read', signal: new AbortController().signal,
    async approve() { assert.fail('reading a template does not need approval') } })
  const plugins = []
  for (const type of ['page', 'mixed', 'node']) {
    const result = await session.tools[1].execute({ id: 'skill:plugin-development', args: { type } })
    assert.ok(result.success, result.text)
    const { files } = JSON.parse(result.text)
    const { name, client } = JSON.parse(files['plugin.json'])
    assert.equal(client, './client.js')
    // Resolve the workbench import map for Node's data URL loader.
    const specifier = '@flowx/client-modules/i18n'
    plugins.push({ name, url: moduleUrl(files['client.js'].replace(specifier, import.meta.resolve(specifier))) })
  }
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests++
    if (url === '/api/my-greeting') return Response.json({ message: '用户写的问候' })
    assert.equal(url, '/flowx/storage/my-note?key=note')
    return Response.json({ value: '原文' })
  })
  const kernel = await setupClient(t)(['ui-shell', ...plugins], { lastPage: 'my-note' })
  const set = (locale: string) => kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale } })
  const note = document.querySelector('textarea')!
  await waitFor(() => note.value === '原文')
  const translate = kernel.get('locale').translator('my-upper')
  assert.equal(translate('Uppercase'), '转为大写')
  assert.equal(translate('Source text'), '原始文本')
  assert.equal(translate('my.upper'), 'my.upper')
  note.value = '未保存'
  note.focus()
  set('en')
  assert.equal(document.activeElement, note)
  assert.equal(note.getAttribute('aria-label'), 'Note text')
  assert.equal(note.nextElementSibling?.textContent, 'Save')
  assert.equal(translate('Uppercase'), 'Uppercase')
  const greeting = document.querySelector<HTMLElement>('[data-nav=my-greeting]')!
  assert.equal(greeting.querySelector('.fx-nav-item-label')!.textContent, 'Greeting')
  greeting.click()
  await waitFor(() => document.body.textContent?.includes('用户写的问候'))
  set('zh')
  assert.equal(greeting.querySelector('.fx-nav-item-label')!.textContent, '问候')
  assert.ok(document.body.textContent?.includes('用户写的问候'))
  document.querySelector<HTMLElement>('[data-nav=my-note]')!.click()
  assert.equal(document.querySelector('textarea'), note)
  assert.equal(note.value, '未保存')
  assert.equal(note.nextElementSibling?.textContent, '保存')
  assert.equal(requests, 2)
})

test('first-party source messages and translations agree on named placeholders', () => {
  const keys = (value: string) => Array.from(value.matchAll(/(?<!\{)\{([a-zA-Z_]\w*)\}(?!\})/g), m => m[1]).sort()
  for (const plugin of readdirSync('plugins')) {
    const file = 'plugins/' + plugin + '/client.modules/locale.js'
    if (!existsSync('plugins/' + plugin + '/client.js')) continue
    const code = readFileSync(file, 'utf8')
    const seen = new Set<string>()
    for (const [, key, value] of code.matchAll(/^  '((?:[^'\\]|\\.)*)': '((?:[^'\\]|\\.)*)',/gm)) {
      assert.ok(!seen.has(key!), plugin + ' duplicate key ' + key)
      seen.add(key!)
      assert.deepEqual(keys(value!), keys(key!), plugin + ' ' + key)
    }
    assert.ok(seen.size > 0, plugin)
  }
})
