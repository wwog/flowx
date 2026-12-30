/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { Cron } from 'croner'
import { JSDOM } from 'jsdom'
// @ts-expect-error -- browser JS without declarations
import { intervals, parseSchedule, scheduleCron, scheduleSummary } from '../plugins/ui-workbench/client.modules/model/schedule.js'
// @ts-expect-error -- browser JS without declarations
import { fieldElement } from '../plugins/ui-workbench/client.modules/views/fields.js'
// @ts-expect-error -- browser JS without declarations
import { onChange } from '../plugins/ui-workbench/client.modules/events/forms.js'

test('panel schedules round-trip through Croner, including Sunday and the end of February', () => {
  for (const expression of [...intervals().keys(), '5 7 * * *', '0 9 * * 1-5', '30 18 * * 2,4,7', '0 0 31 * *', '0 9 L * *']) {
    const result = scheduleCron(parseSchedule(expression))
    assert.equal(result, expression)
    assert.ok(new Cron(result, { timezone: 'UTC' }).nextRun())
  }
  assert.equal(scheduleSummary('0 05 07 * * 1-5'), '周一至周五 07:05')
  assert.equal(scheduleSummary('5 7 * * 0,1'), '周一、日 07:05')
  const monthEnd = new Cron(scheduleCron(parseSchedule('0 9 L * *')), { timezone: 'UTC' })
  assert.equal(monthEnd.nextRun(new Date('2028-02-01T00:00Z'))?.toISOString(), '2028-02-29T09:00:00.000Z')
  for (const custom of ['*/7 * * * *', '30 0 9 * * *', '0 9 1 * 1', '0 9 * 1 *', '0 9 * * 1-3', '61 8 * * *', '']) {
    assert.equal(parseSchedule(custom), null)
  }
})

test('schedule tabs share the cron field, preserve custom rules and autosave only actual edits', async t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/' })
  const { document } = window
  const saves: string[] = []
  const config = { cron: '0 * * * *', timezone: 'Asia/Shanghai', input: { keep: true } }
  const node = { type: 'trigger.schedule', id: 'timer', config }
  const draft = { nodes: [node], edges: [] }
  const workflow = { id: 'example', graph: draft, edit: null as { saving?: Promise<void> } | null }
  const app = { state: { workflow, draft, selectedNodeId: node.id, history: { open: false } } }
  const globals = {
    window, document, Node: window.Node, Element: window.Element,
    fetch: async (_url: string, init: RequestInit) => {
      saves.push(JSON.parse(String(init.body)).nodes[0].config.cron)
      return Response.json({ workflow })
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  t.after(() => window.close())
  document.body.addEventListener('change', event => onChange(app, event))
  const open = () => document.body.replaceChildren(fieldElement(node, 'cron', { type: 'string' }, true, config.cron))
  const find = (selector: string) => document.querySelector<HTMLInputElement>(selector)!
  const change = (label: string, value: string) => {
    const control = find(`[aria-label="${label}"]`)
    if (control.getAttribute('role') === 'combobox') {
      control.click()
      const list = document.getElementById(control.getAttribute('aria-controls')!)!
      const row = Array.from(list.children).find(item => item.textContent === value)
      assert.ok(row instanceof window.HTMLElement)
      row.click()
      return
    }
    control.value = value
    control.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  open()
  assert.equal(find('[role=tab][aria-selected=true]').textContent, '面板选择')
  assert.equal(find('[aria-label="执行间隔"]').value, '0 * * * *')
  change('执行间隔', intervals().get('*/15 * * * *'))
  assert.equal(config.cron, '*/15 * * * *')
  change('触发频率', '每周')
  change('执行时间', '08:05')
  find('[aria-label="周一"]').click()
  assert.equal(config.cron, '5 8 * * 1')
  find('[aria-label="周日"]').click()
  assert.equal(config.cron, '5 8 * * 1,7')
  await workflow.edit?.saving
  assert.equal(saves.at(-1), config.cron)
  open()
  assert.equal(find('[aria-label="周日"]').getAttribute('aria-pressed'), 'true')
  const [panel, cron] = document.querySelectorAll<HTMLButtonElement>('[role=tab]')
  panel!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  assert.equal(document.activeElement, cron)
  assert.equal(find('[data-config-key="cron"]').value, '5 8 * * 1,7')
  const custom = '*/10 0 9 * * 1-5'
  change('Cron 表达式', custom)
  await workflow.edit?.saving
  const count = saves.length
  panel!.click()
  assert.equal(find('[aria-label="触发频率"]').value, '')
  cron!.click()
  assert.equal(find('[data-config-key="cron"]').value, custom)
  assert.equal(saves.length, count)
  change('Cron 表达式', '30 17 * * 1-5')
  panel!.click()
  assert.equal(find('[aria-label="触发频率"]').value, 'weekdays')
  const frequency = find('[aria-label="触发频率"]')
  const press = (key: string) => frequency.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  press('Enter')
  press('End')
  assert.equal(config.cron, '30 17 * * 1-5')
  press('Enter')
  assert.equal(frequency.textContent, '每月')
  assert.equal(frequency.getAttribute('aria-expanded'), 'false')
  change('执行日', '最后一天')
  await workflow.edit?.saving
  assert.deepEqual(config, { cron: '30 17 L * *', timezone: 'Asia/Shanghai', input: { keep: true } })
  assert.equal(saves.at(-1), config.cron)
})
