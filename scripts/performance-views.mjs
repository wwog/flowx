// Run real client modules with deterministic local data, without contacting an Agent provider or Git.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { BASE_ENABLED, startExampleHost } from '../tests/host-helpers.ts'
import { writeGraph } from '../tests/helpers.ts'

function seed(dir) {
  const nodes = Array.from({ length: 160 }, (_, i) => ({
    id: 'n' + i, type: 'delay', config: { durationMs: 1 },
    position: { x: 120 + (i % 10) * 320, y: 100 + Math.floor(i / 10) * 200 },
  }))
  const edges = nodes.slice(1).map((node, i) => ({ id: 'e' + i, from: nodes[i].id, to: node.id }))
  writeGraph(dir, { id: 'drag', graph: { nodes, edges } })
}

function fixtures() {
  const project = { id: 'p', name: 'Demo', cwd: '/tmp/demo', bindings: {}, self: true }
  const provider = { id: 'fixture', name: 'Fixture', modes: [{ id: 'ask', name: 'Ask', policy: 'ask' }] }
  const chat = { id: 'c', project: 'p', title: '历史', provider: provider.id, mode: 'ask' }
  const turns = Array.from({ length: 40 }, (_, i) => ({
    id: 'turn' + i, chat: 'c', status: 'completed',
    input: { text: '第 ' + i + ' 轮问题', images: [], sentAt: 1700000000000 + i * 10000 },
    items: [{ id: 'reply' + i, type: 'message', text: '## 第 ' + i + ' 轮答复\n\n' +
      '当前工作流已执行。请检查 **运行记录**，确认每一步的输出。\n\n- 重启\n- 调度\n- 重放\n\n`step' + i + '`' }],
  }))
  const catalog = { repository: { id: 'flowx', url: 'https://example.invalid/market.git' }, revision: 'abcdef1234', updateFrom: {} }
  const plugins = Array.from({ length: 500 }, (_, i) => ({
    name: 'sample-' + i, title: '示例插件 ' + i, owner: 'example', version: '1.0.0',
    description: '适用于工作流与 Agent 的本地示例 ' + i, types: ['工作流节点'],
  }))
  const original = window.fetch
  window.fetch = async (url, options) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], requests: [], tasks: [], channels: [] })
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [] })
    if (String(url).startsWith('/api/agent/models/')) return Response.json([])
    if (String(url).startsWith('/api/agent/')) return Response.json({})
    if (url === '/api/marketplace/updates') return Response.json({ count: 0, repositories: {}, plugins: [], catalogs: [catalog] })
    if (url === '/api/marketplace/repositories/flowx/plugins') return Response.json({ ...catalog, plugins })
    if (String(url).startsWith('/api/marketplace/')) return Response.json({})
    return original.call(window, url, options)
  }
  const NativeSource = window.EventSource
  window.EventSource = class extends NativeSource {
    constructor(url, options) {
      if (String(url).endsWith('/api/agent/events')) return window.agentEvents = Object.assign(new EventTarget(), { close() {} })
      super(url, options)
    }
  }
  window.reply = () => {
    const turn = { ...turns.at(-1), items: [{ id: 'reply39', type: 'message', text: '**最新回复** 已完成。' }] }
    window.agentEvents.dispatchEvent(new MessageEvent('turn', { data: JSON.stringify({ turn, requests: [] }) }))
  }
}

async function interactions() {
  const timings = {}
  const find = selector => document.querySelector(selector)
  const all = selector => document.querySelectorAll(selector)
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const shell = window.__FLOWX_CLIENT__.get('shell')
  // Measure until the new content has been committed and its layout can be read.
  function measure(key, act, check) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        observer.disconnect()
        reject(Error(key + ' timed out ' + document.body.innerText.slice(-180)))
      }, 8000)
      function inspect() {
        const el = check()
        if (!el) return
        el.getBoundingClientRect()
        timings[key] = performance.now() - start
        clearTimeout(timeout)
        observer.disconnect()
        resolve()
      }
      const observer = new MutationObserver(inspect)
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
      const start = performance.now()
      act()
      inspect()
    })
  }
  await frame()
  const node = find('.fx-node[data-node-id=n1]')
  const edge = find('[data-edge-line=e0]')
  const original = node.getBoundingClientRect()
  const zoom = new DOMMatrixReadOnly(getComputedStyle(find('[data-world]')).transform).a
  function pointer(type, dx) {
    node.dispatchEvent(new PointerEvent(type, {
      clientX: original.x + dx + 5, clientY: original.y + 5,
      pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, isPrimary: true,
    }))
  }
  pointer('pointerdown', 0)
  const durations = []
  for (let n = 1; n <= 15; n++) {
    const path = edge.getAttribute('d')
    const start = performance.now()
    pointer('pointermove', n * 5)
    await frame()
    if (path === edge.getAttribute('d') || Math.abs(node.getBoundingClientRect().x - original.x - n * 5) > 1) {
      throw Error('node or edge did not follow pointer')
    }
    durations.push(performance.now() - start)
  }
  timings.dragFrame = durations.sort((a, b) => a - b)[7]
  await measure('dragSave', () => pointer('pointerup', 80), () => find('.fx-save-status[data-state=""]'))
  await frame()
  await measure('agentOpen', () => shell.navigate('agent', { project: 'p', chat: 'c' }),
    () => all('.ag-messages .ag-message').length === 40 && find('.ag-messages'))
  await frame()
  await frame()
  await measure('agentReply', () => window.reply(), () =>
    find('.ag-messages')?.textContent.includes('最新回复') && find('.ag-messages'))
  await frame()
  await measure('marketOpen', () => find('[data-nav=plugins]').click(), () =>
    all('.fx-market-tile').length === 500 && find('.fx-market-list'))
  await frame()
  const input = find('.fx-market input[type=search]')
  function filter(value) {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await measure('marketFilter', () => filter('sample-499'), () =>
    all('.fx-market-tile').length === 1 && find('.fx-market-tile')?.textContent.includes('499') && find('.fx-market-list'))
  await frame()
  await measure('marketReset', () => filter(''), () => all('.fx-market-tile').length === 500 && find('.fx-market-list'))
  await frame()
  const list = find('.fx-market-list')
  const height = list.offsetHeight
  const last = list.lastElementChild.querySelector('.fx-market-tile')
  last.scrollIntoView({ block: 'center', behavior: 'instant' })
  const y = last.getBoundingClientRect().y
  for (let i = 0; i < 8; i++) {
    await frame()
    if (height !== list.offsetHeight || last.getBoundingClientRect().y !== y || !last.offsetHeight) {
      throw Error('market layout shifted when revealing the last row')
    }
  }
  last.focus({ preventScroll: true })
  if (!last.nextElementSibling?.querySelector('h2')?.textContent.includes('499') || last.nextElementSibling.hidden) {
    throw Error('last market entry lost its details after filtering')
  }
  shell.navigate('main')
  return { timings, movedBy: Math.round(80 / zoom) }
}

export async function benchmarkViews(playwright, record) {
  const { chromium } = await import(playwright)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const host = await startExampleHost({ enabledPlugins: [...BASE_ENABLED, 'ui-shell', 'ui-workbench'], seed })
  try {
    for (const name of ['flowx-agent', 'flowx-marketplace']) {
      host.ctx.clientModules.upsert({ name, clientPath: join(process.cwd(), 'plugins', name, 'client.js') })
    }
    for (let i = 0; i < 7; i++) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      page.setDefaultTimeout(10000)
      await page.addInitScript(fixtures)
      await page.goto(host.base, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => window.__FLOWX_CLIENT__?.plugins.has('ui-workbench'))
      await page.evaluate(() => window.__FLOWX_CLIENT__.get('shell').navigate('main'))
      await page.waitForFunction(() => document.querySelectorAll('[data-edge-line]').length === 159)
        .catch(async e => { throw Error(e.message + ' ' + errors + ' ' + (await page.locator('body').innerText()).slice(-280)) })
      const before = (await host.json('/api/workflows/drag')).workflow
      const { timings, movedBy } = await page.evaluate(interactions)
      const after = (await host.json('/api/workflows/drag')).workflow
      assert.notEqual(before.revision, after.revision)
      const moved = before.graph.nodes.find(node => node.id === 'n1')
      moved.position.x += movedBy
      assert.deepEqual(after.graph, before.graph, 'only the dragged node should move')
      assert.deepEqual(errors, [])
      for (const [key, value] of Object.entries(timings)) record(key, value)
      await page.close()
    }
  } finally {
    await browser.close()
    await host.stop()
  }
}
