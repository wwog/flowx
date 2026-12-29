/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import type { AiQuota } from '../packages/apps/src/subscription.ts'
import { setupClient } from './dom.ts'

const flush = () => new Promise(resolve => setImmediate(resolve))
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const app = { id: 'codex', view: 'codex', name: 'ChatGPT-Codex', status: 'connected', method: 'local', category: 'AI' }
const week = { minutes: 10080, used: 54, resetAt: 1_800_000_000_000 }
const pro = { plan: 'pro', windows: [week], balance: '0' }
const plus = { plan: 'plus', windows: [week, { minutes: 300, used: 87 }], balance: '0' }

test('the Codex footer uses real periods, keeps the trigger, and opens the local account in Apps', async t => {
  const start = setupClient(t)
  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact })
  let quota: AiQuota = pro
  const reads: [string, string | null, unknown][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/apps/quotas') {
      reads.push([init.method!, new Headers(init.headers).get('x-flowx-apps'), JSON.parse(String(init.body))])
      return Response.json([{ id: 'codex', quota }])
    }
    if (url === '/api/apps/codex/details') return Response.json({ ...quota, login: 'ChatGPT' })
    return Response.json([app])
  })
  const kernel = await start(['flowx-agent-codex', 'flowx-apps', 'ui-shell'])
  await flush()
  const button = get('.fx-usage-button')
  const panel = get('.fx-usage-panel')
  const sidebar = get('.fx-page-sidebar')
  const labels = () => [...panel.querySelectorAll('.fx-usage-row')].map(el => el.textContent)
  assert.ok(button.closest('.fx-nav-footer'))
  assert.equal(button.closest('.fx-settings-actions')!.previousElementSibling, get('.fx-open-settings'))
  assert.equal(button.getAttribute('aria-description'), '每周限额 · 剩余 46%')
  assert.equal(button.querySelectorAll('path').length, 2)
  assert.equal(get('.fx-usage-fill').getAttribute('stroke-dashoffset'), '54')
  sidebar.scrollTop = 220
  button.click()
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(get('.fx-usage-heading').textContent, '额度来源：你的 Pro 套餐')
  assert.deepEqual(labels(), ['每周限额剩余 46%', '额度额度：0'])
  assert.match(get('.fx-usage-row').dataset.reset!, /重置/)
  assert.deepEqual(reads, [['POST', '1', { id: 'codex', wait: false }]])
  quota = plus
  kernel.emit('invalidate', 'app-quota:codex')
  await flush()
  assert.equal(get('.fx-usage-panel'), panel)
  assert.equal(get('.fx-usage-button'), button)
  assert.deepEqual(labels(), ['5 小时限额剩余 13%', '每周限额剩余 46%', '额度额度：0'])
  assert.match(get('.fx-usage-heading').textContent, /Plus/)
  const fills = button.querySelectorAll('.fx-usage-fill')
  assert.deepEqual([...fills].map(el => el.getAttribute('stroke-dashoffset')), ['87', '54'])
  assert.ok(fills[0].classList.contains('low'))
  assert.ok(!fills[1].classList.contains('low'))
  assert.equal(document.activeElement, get('.fx-usage-manage'))
  quota = { ...plus, menu: { source: 'included', heading: '服务端套餐名称',
    rows: [{ label: '本周期', value: '13% 可用', hover: '周五重置' }] } }
  kernel.emit('invalidate', 'app-quota:codex')
  await flush()
  assert.equal(get('.fx-usage-heading').textContent, '服务端套餐名称')
  assert.deepEqual(labels(), ['本周期13% 可用'])
  assert.equal(get('.fx-usage-row').dataset.reset, '周五重置')
  quota = { ...plus, windows: [{ minutes: 300, used: 42 }] }
  kernel.emit('invalidate', 'app-quota:codex')
  await flush()
  assert.equal(button.querySelector('svg'), null, 'a lone short period cannot be displayed as a weekly ring')
  assert.ok(labels().includes('5 小时限额剩余 58%'))
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(document.activeElement, button)
  assert.equal(sidebar.scrollTop, 220)
  button.click()
  document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  compact.matches = true
  compact.dispatchEvent(new window.Event('change'))
  assert.ok(button.closest('.fx-brand-row'))
  button.click()
  get('.fx-usage-manage').click()
  await flush()
  assert.equal(get('[data-filter="local:codex"]').getAttribute('aria-current'), 'page')
  const details = get('.fx-codex')
  const main = get('.fx-apps')
  main.scrollTop = 160
  button.click()
  get('.fx-usage-manage').click()
  await flush()
  assert.equal(get('.fx-codex'), details)
  assert.equal(main.scrollTop, 160)
  get('[data-filter=all]').click()
  button.click()
  get('.fx-usage-manage').click()
  await flush()
  assert.ok(get('.fx-codex'))
})

test('Codex usage follows deadlines, preserves stale values, and rejects late results across bindings', async t => {
  const start = setupClient(t)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_790_000_000_000 })
  const visibility = (value: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  visibility('visible')
  const pending = Promise.withResolvers<Response>()
  const late = Promise.withResolvers<Response>()
  let reads = 0
  const waits: boolean[] = []
  const response = (quota: unknown, headers = {}) => Response.json([{ id: 'codex', quota }], {
    headers: { 'x-flowx-next-read': String(Date.now() + 5000), ...headers },
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/apps/quotas') return Response.json([app])
    waits.push(JSON.parse(String(init.body)).wait)
    switch (++reads) {
      case 1: return response(plus)
      case 2: return response(plus, { 'x-flowx-refreshing': '1' })
      case 3: return pending.promise
      case 4: throw new Error('private error')
      case 5: return late.promise
      case 6: return Response.json([])
      case 7: return response(null)
      case 8: return response({ ...pro, allowed: false, balance: '8.2' })
      default: return response({ ...pro, allowed: false })
    }
  })
  const kernel = await start(['ui-shell', 'flowx-apps', 'flowx-agent-codex'])
  await flush()
  const button = get('.fx-usage-button')
  const arc = get('.fx-usage-fill')
  button.click()
  t.mock.timers.tick(4999)
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(waits, [false, false, true])
  assert.equal(get('.fx-usage-fill'), arc)
  pending.resolve(response({ ...plus, allowed: true, windows: [{ minutes: 301, used: 100 }, { minutes: 10079, used: 85 }] }))
  await flush()
  assert.equal(get('.fx-usage-fill'), arc)
  assert.equal(arc.getAttribute('stroke-dashoffset'), '99')
  assert.equal(button.querySelectorAll('.low').length, 1)
  visibility('hidden')
  t.mock.timers.tick(60_000)
  assert.equal(reads, 3)
  visibility('visible')
  await flush()
  button.click()
  assert.match(get('.fx-usage-heading').textContent, /刷新失败/)
  assert.match(get('.fx-usage-rows').textContent, /剩余 1%/)
  assert.doesNotMatch(get('.fx-usage-panel').textContent, /private error/)
  const changed = () => kernel.emit('invalidate', 'app-bindings')
  changed()
  changed()
  await flush()
  late.resolve(response(pro))
  await flush()
  assert.ok(get('.fx-usage').hidden)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  changed()
  await flush()
  assert.ok(get('.fx-usage').hidden)
  t.mock.timers.tick(60_000)
  assert.equal(reads, 7)
  changed()
  await flush()
  assert.equal(get('.fx-usage-credit').textContent, '9')
  changed()
  await flush()
  assert.equal(get('.fx-usage-credit').textContent, '!')
  kernel.disposePlugins()
  t.mock.timers.tick(60_000)
  assert.equal(reads, 9)
})
