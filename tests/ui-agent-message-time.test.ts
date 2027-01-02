/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
// @ts-expect-error The client uses plain JS.
import { createElement as h } from 'react'
// @ts-expect-error React DOM is provided without declarations.
import { renderToStaticMarkup } from 'react-dom/server'
// @ts-expect-error The client uses plain JS.
import { Messages } from '../plugins/flowx-agent/client.modules/messages.js'
import { expectLength } from './assertions.ts'

const hour = 3600000
const now = new Date(2026, 11, 29, 23, 54).getTime()
function turn(id: string, sentAt?: number, reply?: number) {
  return { id, chat: 'c', status: 'completed', input: { text: id, sentAt },
    items: [{ type: 'message', id: 'answer', text: '答复', sentAt: reply }] }
}
function transcript(turns: object[], workflowMessages: object[] = []) {
  return JSDOM.fragment(renderToStaticMarkup(h(Messages, { turns, workflowMessages, scrollDate: false })))
}

test('Inline times group whole exchanges by idle time and never split long work or borrow missing times', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  assert.equal(transcript([turn('recent', now - hour)]).querySelector('[role=separator]'), null)
  const first = now - 5 * hour
  const doc = transcript([
    turn('long', first, first + 2 * hour),
    turn('exact', first + 3 * hour, first + 3 * hour + 60000),
    turn('after', first + 4 * hour + 60001),
    turn('missing'),
    turn('new', now),
  ])
  const labels = [...doc.querySelectorAll('.ag-time-separator')]
  assert.deepEqual(labels.map(label => label.textContent), ['今天 18:54', '今天 22:55'])
  assert.equal(labels[0].getAttribute('aria-label'), labels[0].textContent)
  assert.equal(labels[0].querySelector('time')?.dateTime, new Date(first).toISOString())
  assert.equal(labels[0].querySelector('span')?.textContent, '今天')
  assert.deepEqual(labels.map(el => el.nextElementSibling?.querySelector('.ag-user')?.textContent), ['long', 'after'])
  assert.equal(doc.querySelector('.ag-scroll-date'), null)
  expectLength(doc.querySelectorAll('.ag-user-actions time'), 4)
})

test('Time labels use local calendar days, including the seven-day and one-year boundaries', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const entries = [366, 365, 7, 6, 1, 0].map(days => {
    const sentAt = new Date(2026, 11, 29 - days, 10, 31).getTime()
    return turn('day-' + days, sentAt, sentAt)
  })
  assert.deepEqual([...transcript(entries).querySelectorAll('.ag-time-separator')].map(el => el.textContent),
    ['2025年12月28日 10:31', '12月29日周一 10:31', '12月22日周二 10:31', '星期三 10:31', '昨天 10:31', '今天 10:31'])
})

test('Workflow traffic is grouped in its visible position and retains its own time and origin', t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const message = { chat: 'c', afterTurn: 't', direction: 'sent', text: '工作流', runs: [] }
  const doc = transcript([turn('t', now - hour, now - 30 * 60000)], [
    { ...message, id: 1, afterTurn: null, direction: 'received', created: now - 3 * hour },
    { ...message, id: 2, created: now - 20 * 60000 },
    { ...message, id: 3, created: now - 9 * 60000 },
  ])
  assert.deepEqual([...doc.querySelectorAll('.ag-time-separator')].map(el => el.textContent),
    ['今天 20:54', '今天 22:54', '今天 23:45'])
  expectLength(doc.querySelectorAll('article.ag-workflow-message .ag-origin time'), 3)
})
