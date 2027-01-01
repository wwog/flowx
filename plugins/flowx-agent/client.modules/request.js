import { t } from './locale.js'
import { createElement as h, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { api, button, icon, Menu, useDictation } from './ui.js'

const kinds = {
  merge: ['check', '合并到本地分支'], command: ['terminal', '终端'], edit: ['new', '编辑文件'],
  network: ['web', '网络访问'], permissions: ['shield', '权限请求'],
}

function Questions({ request, busy, reply, hidden, visit, fail, embedded }) {
  const { questions, title } = request
  const [index, go] = useState(0)
  const [fields, set] = useState([])
  const [collapsed, collapse] = useState(false)
  const [advancing, mark] = useState(false)
  const panel = useRef(null)
  const input = useRef(null)
  const question = questions[index]
  const options = question.options || []
  const field = fields[index]
  const answer = f => f?.choice || f?.text?.trim() || null
  // A skipped page leaves the pager, but the reply still uses the original question IDs.
  const pages = questions.map((_, i) => i).filter(i => fields[i] !== null)
  const page = pages.indexOf(index)
  const last = page === pages.length - 1
  const { recording, dictate } = useDictation(visit, words => edit(input.current.value + words), fail,
    hidden || collapsed || busy ? null : question.id)

  function update(value) {
    set(old => {
      const next = old.slice()
      next[index] = value
      return next
    })
  }
  function edit(text) {
    mark(false)
    update({ text: text.slice(0, 8192) })
  }
  function navigate(to) {
    mark(false)
    go(pages[to])
  }
  function toggle() {
    mark(false)
    collapse(!collapsed)
  }
  function advance(skip = false) {
    if (busy || hidden || collapsed || visit.aborted || (!skip && !answer(field))) return
    mark(false)
    if (skip && !request.async) return reply(false)
    if (!last) {
      if (skip) update(null)
      return navigate(page + 1)
    }
    const values = questions.map((_, i) => skip && i === index ? null : answer(fields[i]))
    // Blocking provider requests require all fields. Paging ahead never submits missing answers.
    if (!request.async && values.includes(null)) return go(values.indexOf(null))
    if (!values.some(Boolean)) {
      set([])
      go(0)
      return collapse(true)
    }
    reply(true, undefined, Object.fromEntries(questions.map((q, i) => [q.id, values[i]])))
  }
  function choose(option) {
    if (busy || recording || advancing) return
    update({ choice: option })
    mark(true)
  }

  // The turn can finish during the selection feedback. Use the current reply route and draft.
  const complete = useEffectEvent(() => advance())
  useLayoutEffect(() => {
    if (!advancing) return
    if (busy || hidden || visit.aborted) return mark(false)
    const timer = setTimeout(complete, 180)
    const cancel = () => mark(false)
    visit.addEventListener('abort', cancel, { once: true })
    return () => { clearTimeout(timer); visit.removeEventListener('abort', cancel) }
  }, [advancing, busy, hidden, visit])
  useLayoutEffect(() => {
    if (hidden || collapsed || embedded) return
    const active = document.activeElement
    if (active === document.body || panel.current.contains(active) || active?.matches('.ag-box textarea:placeholder-shown')) {
      const target = options.length ? panel.current : input.current
      target.focus({ preventScroll: true })
    }
  }, [index, hidden, collapsed, options.length, embedded])

  function keys(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || collapsed) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return toggle()
    }
    if (busy || recording) return
    if (e.target === input.current) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (!e.repeat) advance()
      }
      return
    }
    if (e.shiftKey) return
    if (/^[1-9]$/.test(e.key)) {
      e.preventDefault()
      const i = Number(e.key) - 1
      if (e.repeat) return
      if (i < options.length) choose(options[i])
      else if (i === options.length) input.current.focus({ preventScroll: true })
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const to = page + (e.key === 'ArrowLeft' ? -1 : 1)
      if (pages[to] !== undefined) navigate(to)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const choices = Array.from(panel.current.querySelectorAll('.ag-choice'))
      const i = choices.indexOf(e.target)
      const next = e.key === 'ArrowDown' ? i + 1 : i < 0 ? choices.length - 1 : i - 1
      if (next === choices.length) input.current.focus({ preventScroll: true })
      else choices[next]?.focus()
    } else if (e.key === 'Enter' && e.target === panel.current && !e.repeat) advance()
  }

  return h('form', { className: 'ag-request ag-questions', hidden, ref: panel, tabIndex: -1, 'aria-label': title,
    onKeyDown: keys, onSubmit: e => { e.preventDefault(); if (!recording) advance() } },
    h('header', null, icon('question', 16), t('问题'), h('div', { className: 'ag-spacer' }),
      !collapsed && pages.length > 1 && h('div', { className: 'ag-question-nav' },
        button(t('上一题'), () => navigate(page - 1), icon('left', 13), { disabled: busy || page === 0 }),
        h('span', null, t('第 ') + (page + 1) + t(' 题，共 ') + pages.length + t(' 题')),
        button(t('下一题'), () => navigate(page + 1), icon('right', 13), { disabled: busy || last })),
      button(collapsed ? t('展开问题') : t('收起问题'), toggle, icon(collapsed ? 'down' : 'close', 15), { 'aria-expanded': !collapsed })),
    !collapsed && h('div', { className: 'ag-question-body fx-scroll', key: question.id },
      h('div', { className: 'ag-question-text', 'aria-live': 'polite' },
        pages.length > 1 && !/^\s*\d+[.、．]/.test(question.text) && h('b', null, (page + 1) + '. '), question.text),
      options.map((option, i) => {
        const selected = field?.choice === option
        const description = question.descriptions?.[i]
        return h('button', { type: 'button', className: 'ag-choice', key: i, 'aria-pressed': selected,
          disabled: busy || recording, onClick: () => choose(option) },
        h('span', { 'aria-hidden': true }, selected ? icon('check', 14) : i + 1),
        h('span', null, option, description && h('small', null, description)), icon('right', 14))
      })),
    !collapsed && h('footer', null,
      h('label', { className: 'ag-question-reply' }, icon('rename', 16),
        h(question.secret ? 'input' : 'textarea', { key: question.id, ref: input, 'aria-label': question.text,
          ...(question.secret ? { type: 'password' } : { rows: 1 }), autoComplete: 'off', maxLength: 8192, disabled: busy,
          placeholder: options.length ? t('或自行撰写回复') : t('回复…'), value: field?.text || '',
          onFocus: () => { if (field?.choice) edit('') }, onChange: e => edit(e.target.value) })),
      !question.secret && button(recording ? t('停止听写回答') : t('听写回答'), dictate, icon('mic', 17),
        { className: recording ? 'ag-question-mic ag-danger' : 'ag-question-mic', disabled: busy || advancing }),
      button(t('跳过'), () => advance(true), undefined, { className: 'ag-skip', disabled: busy || recording }),
      h('button', { type: 'submit', className: 'ag-primary', disabled: busy || recording || !answer(field) },
        last ? t('发送') : t('下一步'))))
}

export function Request({ request, chat, fail, answer, sending, hidden, visit, dispatch }) {
  const [busy, wait] = useState(false)
  const { questions, sessionHint, once, title, reason, summary, detail } = request
  const [details, show] = useState(false)
  const detailLabel = details ? t('收起详情') : request.kind === 'merge' ? t('查看差异') : t('查看详情')
  const kind = kinds[request.kind]
  async function reply(accept, scope, answers = {}) {
    if (busy) return
    if (request.async && !dispatch) return answer(answers)
    wait(true)
    try {
      const data = { request: request.id, accept, scope, answers }
      if (dispatch) {
        const { target, turn, current } = dispatch
        await api('/chats/' + chat + '/dispatch-reply', { target, turn, current, ...data })
      } else await api('/chats/' + chat + '/reply', data)
    } catch (e) { fail(e.message); wait(false) }
  }
  if (questions?.length) return h(Questions, { request, busy: busy || sending, reply, hidden, visit, fail, embedded: !!dispatch })
  const approve = () => reply(true, 'once')
  const session = () => reply(true, 'session')
  function actions() {
    const primary = { disabled: busy, className: 'ag-primary' }
    if (once === false) return sessionHint && button(t('允许这次对话'), session, undefined, { ...primary, 'data-tooltip': sessionHint })
    const allow = button(request.kind === 'merge' ? t('确认合并') : t('允许这次'), approve, undefined, primary)
    if (!sessionHint) return allow
    return h('div', { className: 'ag-split' }, allow,
      h(Menu, { title: t('审批选项'), trigger: icon('down', 14), disabled: busy },
        button(t('允许这次'), approve, undefined, { disabled: busy }),
        button(t('允许这次对话'), session, h('div', null, t('允许这次对话'), h('small', null, sessionHint)), { disabled: busy })))
  }
  return h('section', { className: 'ag-request', 'aria-label': title },
    h('div', { className: 'ag-request-body' },
      kind && h('header', null, icon(kind[0], 16), t(kind[1])),
      h('strong', null, title),
      reason && h('div', { className: 'ag-reason' }, reason),
      summary && h('div', { className: 'ag-permissions' },
        request.kind !== 'network' && h('div', null, summary),
        button(detailLabel, () => show(!details),
          [detailLabel, icon(details ? 'down' : 'right', 13)], { 'aria-expanded': details })),
      detail && (!summary || details) && h('pre', null, detail)),
    h('footer', null, button(t('拒绝'), () => reply(false), undefined, { disabled: busy, className: 'ag-deny' }), actions()))
}
