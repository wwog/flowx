// Compare the same isolated workloads across revisions. No developer data or fixed port.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv[2] === '--restart') {
  const start = performance.now()
  const { startHost } = await import('../packages/host/src/index.ts')
  const host = await startHost(process.argv[3])
  const elapsed = performance.now() - start
  assert.equal(host.ctx.definitions.list().length, 200)
  assert.deepEqual(host.ctx.workflows.unfinished(), [])
  await host.stop()
  console.log(elapsed)
  process.exit(0)
}

const { writeSteps } = await import('../tests/helpers.ts')
const { BASE_ENABLED, startExampleHost } = await import('../tests/host-helpers.ts')
const { discoverPlugins } = await import('../packages/host/src/index.ts')
const { ClientModules } = await import('../packages/client-modules/src/index.ts')
const { openFlowxDatabase, withTransaction } = await import('../packages/sqlite/src/index.ts')
const all = process.argv.includes('--all')
const playwright = process.env.FLOWX_PLAYWRIGHT || (all && 'playwright')
const load = file => JSON.parse(readFileSync(file, 'utf8'))
function originalBaseline() {
  const original = load('tests/fixtures/performance-baseline.json')
  const added = load('tests/fixtures/performance-interactions.json')
  assert.equal(original.node, added.node)
  assert.equal(original.clients, added.clients)
  return { ...original, medians: { ...original.medians, ...added.medians } }
}
const baseline = process.env.FLOWX_PERF_BASELINE ? load(process.env.FLOWX_PERF_BASELINE) : all && originalBaseline()
const samples = {}
function record(key, ms) {
  assert.ok(Number.isFinite(ms) && ms > 0, key)
  ;(samples[key] ??= []).push(ms)
}
async function bench(key, run, count = 11) {
  await run()
  for (let i = 0; i < count; i++) {
    const start = performance.now()
    await run()
    record(key, performance.now() - start)
  }
}

function seed(folder) {
  for (let n = 0; n < 200; n++) {
    writeSteps(folder, 'w' + String(n).padStart(3, '0'),
      ...Array.from({ length: 8 }, () => ['delay', { durationMs: 1 }]))
  }
}

function seedHistory(host) {
  const db = openFlowxDatabase(host.dataDir)
  const { definitions } = host.ctx
  const { revision } = definitions.get('w000')
  const workflowInstanceId = definitions.instanceId('w000')
  const insert = db.prepare('INSERT INTO run_events (run_id,seq,ts,type,data) VALUES (?,?,?,?,?)')
  withTransaction(db, () => {
    for (let i = 0; i < 6000; i++) {
      const id = 'bench-' + String(i).padStart(5, '0')
      const ts = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()
      const trigger = { type: i % 3 ? 'manual' : 'schedule' }
      insert.run(id, 1, ts, 'run/created', JSON.stringify({ definitionId: 'w000', revision, workflowInstanceId, trigger, input: null }))
      for (let j = 1; j <= 8; j++) {
        const meta = { callIndex: j, graph: { nodeId: 'step' + j }, node: 'delay', attempt: 1 }
        insert.run(id, 2 * j, ts, 'step/started', JSON.stringify({ ...meta, input: { durationMs: 1 }, effect: 'idempotent' }))
        insert.run(id, 2 * j + 1, ts, 'step/completed', JSON.stringify({ ...meta, output: { durationMs: 1 } }))
      }
      insert.run(id, 18, ts, 'run/completed', '{"output":{"durationMs":1}}')
    }
  })
}

let viewError
async function browserBench(host, playwright) {
  const { chromium } = await import(playwright)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (let i = 0; i < 7; i++) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      page.setDefaultTimeout(8000)
      await page.addInitScript(() => {
        function observe() {
          const kernel = window.__FLOWX_CLIENT__
          if (kernel && kernel.plugins.size === window.__FLOWX_BOOT__.plugins.length) window.pluginsMs ??= performance.now()
          if (document.querySelectorAll('[data-workflow-id]').length === 200 &&
              document.querySelector('[data-action="toggle-runpanel"]') && document.querySelector('[data-node-id]')) {
            window.editorMs = performance.now()
          } else requestAnimationFrame(observe)
        }
        requestAnimationFrame(observe)
      })
      await page.goto(host.base, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => window.editorMs && window.pluginsMs)
      const timings = await page.evaluate(async () => {
        const deadline = performance.now() + 8000
        const frame = () => {
          if (performance.now() > deadline) throw Error('view timeout: ' + document.body.innerText.slice(-280))
          return new Promise(resolve => requestAnimationFrame(resolve))
        }
        const find = selector => document.querySelector(selector)
        async function clickUntil(selector, ready) {
          const start = performance.now()
          find(selector).click()
          do { await frame() } while (!find(ready))
          return performance.now() - start
        }
        await frame()
        const switchMs = await clickUntil('[data-workflow-id="w001"]', '[data-workflow-id="w001"][aria-current="page"]')
        await clickUntil('[data-workflow-id="w000"]', '[data-workflow-id="w000"][aria-current="page"]')
        find('[data-action="toggle-runpanel"]').click()
        while (!find('.fx-run-row[data-run-id="bench-05999"]')) await frame()
        const openMs = await clickUntil('[data-action="browse-runs"]', '.fx-run-result[data-run-id="bench-05999"]')
        const nextMs = await clickUntil('.fx-run-pages button:last-child', '.fx-run-result[data-run-id="bench-05989"]')
        return { pluginsMs: window.pluginsMs, editorMs: window.editorMs, switchMs, openMs, nextMs }
      })
      // After timing, check that switching a scrolled tree keeps its rows in place
      // during the transition as well as after the new workflow becomes current.
      if (i === 6) try {
        await page.keyboard.press('Escape')
        await page.waitForSelector('.fx-run-picker', { state: 'detached' })
        await page.evaluate(async () => {
          const tree = document.querySelector('.fx-workflow-tree')
          const row = tree.querySelector('[data-workflow-id="w100"]')
          row.scrollIntoView({ block: 'center', behavior: 'instant' })
          const top = tree.scrollTop
          const y = row.getBoundingClientRect().y
          if (!top) throw Error('expected a scrollable workflow list')
          row.click()
          for (let i = 0; i < 6; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve))
            if (!row.isConnected || tree.scrollTop !== top || row.getBoundingClientRect().y !== y) {
              throw Error('workflow tree moved during selection')
            }
          }
          if (row.getAttribute('aria-current') !== 'page') throw Error('selection failed')
        })
      } catch (error) { viewError = error }
      assert.deepEqual(errors, [])
      for (const [key, ms] of Object.entries(timings)) record(key, ms)
      await page.close()
    }
  } finally { await browser.close() }
}

const plugins = discoverPlugins([join(process.cwd(), 'plugins')]).filter(p => p.client)
  .map(p => ({ name: p.name, clientPath: p.client }))
const modules = new ClientModules({ plugins })
await bench('clientSnapshots', () => assert.equal(new ClientModules({ plugins }).list().length, plugins.length))
await bench('clientRefresh', () => assert.equal(modules.refresh(), false))
const enabledPlugins = [...BASE_ENABLED, 'flowx-schedule', 'flowx-node-js', 'ui-shell', 'ui-workbench']
const initial = await startExampleHost({ enabledPlugins, seed })
try { seedHistory(initial) } finally { await initial.stop() }
for (let i = 0; i < 7; i++) {
  const value = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--restart', join(initial.dir, 'flowx.config.json')])
  record('restart', Number(value))
}
const host = await startExampleHost({ enabledPlugins, dataDir: initial.dataDir })
try {
  await bench('workflows', async () => assert.equal((await host.json('/api/workflows')).workflows.length, 200))
  await bench('checks', async () => assert.equal((await host.json('/api/workflows?checks=1')).workflows.length, 200))
  await bench('nodes', async () => assert.ok((await host.json('/api/nodes')).nodes.length > 0))
  for (const [key, suffix, total] of [['history', 'page=1', 6000], ['deepPage', 'page=480', 6000],
    ['filtered', 'page=1&status=completed&trigger=schedule&q=BENCH-', 2000], ['overview', 'page=1&overview=1', 6000]]) {
    await bench(key, async () => {
      const body = await host.json('/api/runs?definitionId=w000&pageSize=10&' + suffix)
      assert.equal(body.total, total)
      assert.equal(body.runs.length, 10)
      if (key === 'overview') assert.equal(body.overview.length, 200)
    })
  }
  await bench('detail', async () => assert.equal((await host.json('/api/runs/bench-05999')).events.length, 18))
  if (playwright) await browserBench(host, playwright)
} finally { await host.stop() }
if (all) {
  const { benchmarkViews } = await import('./performance-views.mjs')
  await benchmarkViews(playwright, record)
  if (process.env.FLOWX_PERF_CHECKPOINT) {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(process.env.FLOWX_PERF_CHECKPOINT, JSON.stringify(samples))
  }
  const cold = execFileSync(process.execPath, ['scripts/desktop.mjs', 'test', 'perf'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  })
  for (const duration of JSON.parse(cold)) record('electronCold', duration)
}
const medians = Object.fromEntries(Object.entries(samples).map(([key, values]) =>
  [key, +values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3)]))
const report = { node: process.version, clients: plugins.length, medians, samples }
if (baseline) {
  assert.equal(report.node, baseline.node, 'Node version changed')
  assert.equal(report.clients, baseline.clients, 'client plugin count changed')
  assert.deepEqual(Object.keys(medians).sort(), Object.keys(baseline.medians).sort(), 'different benchmark selection')
  report.comparison = Object.fromEntries(Object.entries(medians).map(([key, ms]) => {
    const before = baseline.medians[key]
    assert.ok(Number.isFinite(before) && before > 0, key)
    const saved = 100 * (1 - ms / before)
    return [key, { before, ms, reductionPercent: +saved.toFixed(2), metTarget: saved >= 50 }]
  }))
}
console.log(JSON.stringify(report, null, 2))
if (viewError) throw viewError
