import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { button, Copy, icon } from './ui.js'
import { Activity } from './activity.js'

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

function Message({ turn, pending }) {
  const [expanded, toggle] = useState(false)
  const running = turn.status === 'running'
  const last = turn.items.at(-1)
  const final = turn.status === 'completed' && last?.type === 'message' && last.phase !== 'commentary' && last.text
  const count = turn.items.filter(item => item.type === 'activity').length
  const grouped = final && count > 0
  function render(item) {
    if (item.type === 'activity') return h(Activity, { key: item.id, item, running, waiting: running && pending?.itemId === item.id })
    if (!item.text) return null
    if (item.type === 'plan') return h('div', { key: item.id, className: 'ag-plan' }, item.text)
    return h('div', { key: item.id, className: 'ag-message' }, h(RichText, { text: item.text }),
      final && item === last && h(Copy, { text: item.text }))
  }
  return h('article', null,
    turn.runId && h('small', { className: 'ag-origin', title: turn.runId }, '工作流 · ' + (turn.taskKey || turn.runId)),
    h('div', { className: 'ag-user' }, turn.input.images.map((src, i) => h('img', { src, key: i, alt: '附件' })), turn.input.text),
    grouped && button('查看工作过程', () => toggle(!expanded), ['已执行 ' + count + ' 项操作', icon(expanded ? 'down' : 'right', 13)],
      { className: 'ag-steps', 'aria-expanded': expanded }),
    grouped ? expanded && h('div', { className: 'ag-process' }, turn.items.slice(0, -1).map(render)) : turn.items.map(render),
    grouped && render(last),
    running && !pending && !last?.text && last?.status !== 'inProgress' &&
      h('div', { className: 'ag-working', role: 'status' }, '正在工作'),
    turn.status === 'interrupted' && h('small', null, '已停止'),
    turn.error && h('div', { className: 'ag-error' }, turn.error))
}

export function Messages({ turns, pending }) {
  const list = useRef(null)
  const [following, follow] = useState(true)
  const running = turns.at(-1)?.status === 'running'
  useLayoutEffect(() => {
    if (following) list.current.scrollTop = list.current.scrollHeight
  }, [turns, following, pending])
  return h('div', { className: 'ag-thread' },
    h('div', { className: 'ag-messages', ref: list, onScroll: e => {
      const el = e.currentTarget
      follow(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
    } }, h('div', null, turns.map(t => h(Message, { key: t.id, turn: t, pending })))),
    !following && button('回到最新消息', () => follow(true), icon(running ? 'more' : 'bottom', 19), { className: 'ag-latest' }))
}
