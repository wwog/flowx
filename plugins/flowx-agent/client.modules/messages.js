import { createElement as h, memo, useLayoutEffect, useRef, useState } from 'react'
import { button, Copy, icon } from './ui.js'
import { Origin } from './tasks.js'
import { Activity, ActivityGroup } from './activity.js'

// Render replies as text nodes. Only explicit HTTP(S) links become anchors.
function inline(line) {
  return line.split(/(\x60[^\x60]+\x60|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g).map((s, i) => {
    if (i % 2 === 0) return s
    if (s.startsWith('`')) return h('code', { key: i }, s.slice(1, -1))
    if (s.startsWith('**')) return h('strong', { key: i }, s.slice(2, -2))
    const end = s.indexOf('](')
    return h('a', { key: i, href: s.slice(end + 2, -1), target: '_blank', rel: 'noreferrer' }, s.slice(1, end))
  })
}

function RichText({ text }) {
  return text.split(/^`{3}/m).map((s, i) => {
    if (i % 2) {
      const code = s.slice(s.indexOf('\n') + 1).trimEnd()
      return h('section', { key: i }, h('header', null, s.split('\n')[0], h(Copy, { text: code })), h('pre', null, code))
    }
    return h('div', { key: i }, s.trim().split('\n').map((line, j) => {
      if (/^#{1,6} /.test(line)) return h('h3', { key: j }, inline(line.replace(/^#+ /, '')))
      return h('div', { key: j }, line ? inline(line.replace(/^(\s*)[-*] /, '$1• ')) : h('br'))
    }))
  })
}

// Keep each run of tools anchored to its first item as the stream grows.
function groupActivities(items, current, pending, running, render) {
  const rows = []
  for (let i = 0; i < items.length;) {
    const item = items[i++]
    if (item.type !== 'activity') {
      rows.push(render(item))
      continue
    }
    const group = [item]
    while (items[i]?.type === 'activity') group.push(items[i++])
    rows.push(h(ActivityGroup, { key: item.id, items: group, running, pending,
      current: group.includes(current) ? current : null }))
  }
  return rows
}

function Message({ turn, pending, task, shell, connected, restoreText }) {
  const [expanded, toggle] = useState(false)
  const running = turn.status === 'running'
  const last = turn.items.at(-1)
  const final = turn.status === 'completed' && last?.type === 'message' && last.phase !== 'commentary' && last.text
  const count = turn.items.filter(item => item.type === 'activity').length
  const grouped = final && count > 0
  const current = running && turn.items.findLast(item => item.type === 'activity' &&
    (pending ? item.id === pending.itemId : item.status === 'inProgress'))
  const status = turn.input.to ? '正在发送' : pending ? (pending.questions ? '等待你的回答' : '等待批准')
    : last?.phase === 'final_answer' ? '正在回复' : '正在思考'
  function render(item) {
    if (item.type === 'activity') return h(Activity, { key: item.id, item, running, waiting: running && pending?.itemId === item.id })
    if (!item.text) return null
    if (item.type === 'plan') return h('div', { key: item.id, className: 'ag-plan' }, item.text)
    return h('div', { key: item.id, className: 'ag-message' }, h(RichText, { text: item.text }),
      final && item === last && h(Copy, { text: item.text }))
  }
  return h('article', null,
    task && h(Origin, { shell, task }),
    turn.input.source && h('small', { className: 'ag-origin' }, '来自' + turn.input.source),
    turn.input.localOnly && h('small', { className: 'ag-origin' }, '本轮回复仅在 Flowx 显示'),
    turn.input.to && h('small', { className: 'ag-origin' }, '直发' + turn.input.to),
    turn.status === 'queued' && h('small', { className: 'ag-origin' }, '正在排队，等待项目空闲'),
    h('div', { className: 'ag-user' }, turn.input.images.map((src, i) => h('img', { src, key: i, alt: '附件' })), turn.input.text),
    grouped && button('查看工作过程', () => toggle(!expanded), ['已执行 ' + count + ' 项操作', icon(expanded ? 'down' : 'right', 13)],
      { className: 'ag-steps', 'aria-expanded': expanded }),
    grouped ? expanded && h('div', { className: 'ag-process' }, turn.items.slice(0, -1).map(render))
      : groupActivities(turn.items, current, pending, running, render),
    grouped && render(last),
    running && !current && h('div', { className: 'ag-working', role: 'status' },
      h('span', { className: pending ? undefined : 'ag-shimmer' }, status)),
    turn.status === 'interrupted' && h('small', null, '已停止'),
    turn.error && h('div', { className: 'ag-error' }, turn.error,
      turn.input.to && connected && button('填回输入框', () => restoreText(turn.input.text), undefined, {
        disabled: !restoreText, title: restoreText ? '填回输入框' : '请先清空草稿和附件',
      })))
}

export const Messages = memo(function Messages({ turns, pending, shell, tasks, target, connected, restoreText }) {
  const list = useRef(null)
  const initial = useRef(target)
  const [following, follow] = useState(true)
  const running = turns.at(-1)?.status === 'running'
  useLayoutEffect(() => {
    if (initial.current && turns.length) {
      const index = turns.findIndex(t => t.id === initial.current)
      initial.current = null
      if (index >= 0 && index < turns.length - 1) {
        follow(false)
        list.current.querySelectorAll('article')[index]?.scrollIntoView?.({ block: 'start' })
        return
      }
    }
    const el = list.current
    if (following && el.scrollHeight - el.clientHeight - el.scrollTop > 1) el.scrollTop = el.scrollHeight
  }, [turns, following, pending])
  return h('div', { className: 'ag-thread' },
    h('div', { className: 'ag-messages fx-scroll', ref: list, onScroll: e => {
      const el = e.currentTarget
      follow(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
    } }, h('div', null, turns.map(t => h(Message, { key: t.id, turn: t, pending, shell, connected, restoreText,
      task: tasks?.find(task => task.turn === t.id) || t.task })))),
    !following && button('回到最新消息', () => follow(true), icon(running ? 'more' : 'bottom', 19), { className: 'ag-latest' }))
})
