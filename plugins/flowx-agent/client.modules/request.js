import { createElement as h, useState } from 'react'
import { api, button, icon, Menu } from './ui.js'

const kinds = {
  command: ['terminal', '终端'], edit: ['new', '编辑文件'],
  network: ['web', '网络访问'], permissions: ['shield', '权限请求'],
}

export function Request({ request, chat, fail }) {
  const [answers, set] = useState({})
  const [busy, wait] = useState(false)
  const { questions, sessionHint, once, title, reason, detail } = request
  const kind = kinds[request.kind]
  const split = sessionHint && once !== false
  async function reply(accept, scope) {
    if (busy) return
    wait(true)
    try {
      await api('/chats/' + chat + '/reply', { request: request.id, accept, scope, answers })
    } catch (e) { fail(e.message); wait(false) }
  }
  const approve = () => reply(true, 'once')
  const session = () => reply(true, 'session')
  return h('form', { className: 'ag-request', 'aria-label': title,
    onSubmit: e => { e.preventDefault(); if (questions) reply(true) } },
    h('div', { className: 'ag-request-body' },
      kind && h('header', null, icon(kind[0], 16), kind[1]),
      h('strong', null, title),
      reason && h('div', { className: 'ag-reason' }, reason),
      detail && h('pre', null, detail),
      questions?.map(q => h('label', { key: q.id }, q.text,
        q.options?.map(value => button(value, () => set({ ...answers, [q.id]: value }), undefined, { key: value })),
        h('input', { required: true, type: q.secret ? 'password' : 'text', value: answers[q.id] ?? '',
          onChange: e => set({ ...answers, [q.id]: e.target.value }) })))),
    h('footer', null, button('拒绝', () => reply(false), undefined, { disabled: busy, className: 'ag-deny' }),
      questions ? h('button', { disabled: busy, className: 'ag-primary', type: 'submit' }, '提交')
      : once === false ? sessionHint && button('允许这个会话', session, undefined,
        { disabled: busy, className: 'ag-primary', title: sessionHint })
      : h('div', { className: split ? 'ag-split' : undefined },
        button('允许这次', approve, undefined, { disabled: busy, className: 'ag-primary' }),
        split && h(Menu, { title: '审批选项', trigger: icon('down', 14), disabled: busy },
          button('允许这次', approve, undefined, { disabled: busy }),
          button('允许这个会话', session, h('div', null, '允许这个会话', h('small', null, sessionHint)), { disabled: busy })))))
}
