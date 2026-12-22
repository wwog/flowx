import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { api, button, Copy } from './ui.js'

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

export function Request({ request, chat, fail }) {
  const [answers, set] = useState({})
  const [busy, wait] = useState(false)
  async function reply(accept) {
    wait(true)
    try {
      await api('/chats/' + chat + '/reply', { request: request.id, accept, answers })
    } catch (e) { fail(e.message); wait(false) }
  }
  return h('form', { className: 'ag-request', onSubmit: e => { e.preventDefault(); reply(true) } },
    h('strong', null, request.title), request.detail && h('pre', null, request.detail),
    request.questions?.map(q => h('label', { key: q.id }, q.text,
      q.options?.map(value => button(value, () => set({ ...answers, [q.id]: value }), undefined, { key: value })),
      h('input', { required: true, type: q.secret ? 'password' : 'text', value: answers[q.id] ?? '',
        onChange: e => set({ ...answers, [q.id]: e.target.value }) }))),
    h('footer', null, button('拒绝', () => reply(false), undefined, { disabled: busy }),
      h('button', { disabled: busy, className: 'ag-primary' }, request.questions ? '提交' : '允许')))
}

function Message({ turn }) {
  return h('article', null,
    turn.runId && h('small', { className: 'ag-origin', title: turn.runId }, '工作流 · ' + (turn.taskKey || turn.runId)),
    h('div', { className: 'ag-user' }, turn.input.images.map((src, i) => h('img', { src, key: i, alt: '附件' })), turn.input.text),
    turn.items.map(item => {
      if (item.type === 'activity') return h('details', { key: item.id },
        h('summary', null, item.text, item.status === 'failed' && ' · 失败'), item.detail && h('pre', null, item.detail))
      if (item.type === 'plan') return h('div', { key: item.id, className: 'ag-plan' }, item.text)
      return h('div', { key: item.id, className: 'ag-message' }, h(RichText, { text: item.text }), h(Copy, { text: item.text }))
    }),
    turn.status === 'running' && h('div', { className: 'ag-working' }, h('i', { className: 'ag-spin' }), '正在处理…'),
    turn.status === 'interrupted' && h('small', null, '已停止'),
    turn.error && h('div', { className: 'ag-error' }, turn.error))
}

export function Messages({ turns }) {
  const list = useRef(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (follow.current) list.current.scrollTop = list.current.scrollHeight
  }, [turns])
  return h('div', { className: 'ag-messages', ref: list, onScroll: e => {
    const el = e.currentTarget
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  } }, h('div', null, turns.map(t => h(Message, { key: t.id, turn: t }))))
}
