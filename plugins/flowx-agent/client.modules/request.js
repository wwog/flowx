import { createElement as h, useState } from 'react'
import { api, button, icon, Menu } from './ui.js'

const kinds = {
  merge: ['check', '合并到本地分支'], command: ['terminal', '终端'], edit: ['new', '编辑文件'],
  network: ['web', '网络访问'], permissions: ['shield', '权限请求'],
}

export function Request({ request, chat, fail }) {
  const [answers, set] = useState({})
  const [busy, wait] = useState(false)
  const { questions, sessionHint, once, title, reason, summary, detail } = request
  const [details, show] = useState(false)
  const detailLabel = details ? '收起详情' : request.kind === 'merge' ? '查看差异' : '查看详情'
  const kind = kinds[request.kind]
  async function reply(accept, scope) {
    if (busy) return
    wait(true)
    try {
      await api('/chats/' + chat + '/reply', { request: request.id, accept, scope, answers })
    } catch (e) { fail(e.message); wait(false) }
  }
  const approve = () => reply(true, 'once')
  const session = () => reply(true, 'session')
  function actions() {
    const primary = { disabled: busy, className: 'ag-primary' }
    if (questions) return h('button', { ...primary, type: 'submit' }, '提交')
    if (once === false) return sessionHint && button('允许这次对话', session, undefined, { ...primary, title: sessionHint })
    const allow = button(request.kind === 'merge' ? '确认合并' : '允许这次', approve, undefined, primary)
    if (!sessionHint) return allow
    return h('div', { className: 'ag-split' }, allow,
      h(Menu, { title: '审批选项', trigger: icon('down', 14), disabled: busy },
        button('允许这次', approve, undefined, { disabled: busy }),
        button('允许这次对话', session, h('div', null, '允许这次对话', h('small', null, sessionHint)), { disabled: busy })))
  }
  return h('form', { className: 'ag-request', 'aria-label': title,
    onSubmit: e => { e.preventDefault(); if (questions) reply(true) } },
    h('div', { className: 'ag-request-body' },
      kind && h('header', null, icon(kind[0], 16), kind[1]),
      h('strong', null, title),
      reason && h('div', { className: 'ag-reason' }, reason),
      summary && h('div', { className: 'ag-permissions' },
        request.kind !== 'network' && h('div', null, summary),
        button(detailLabel, () => show(!details),
          [detailLabel, icon(details ? 'down' : 'right', 13)], { 'aria-expanded': details })),
      detail && (!summary || details) && h('pre', null, detail),
      questions?.map(q => h('label', { key: q.id }, q.text,
        q.options?.map(value => button(value, () => set({ ...answers, [q.id]: value }), undefined, { key: value })),
        h('input', { required: true, type: q.secret ? 'password' : 'text', value: answers[q.id] ?? '',
          onChange: e => set({ ...answers, [q.id]: e.target.value }) })))),
    h('footer', null, button('拒绝', () => reply(false), undefined, { disabled: busy, className: 'ag-deny' }), actions()))
}
