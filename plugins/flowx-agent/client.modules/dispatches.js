import { createElement as h, memo, useMemo, useState } from 'react'
import { api, button, icon, Menu, sentTime } from './ui.js'
import { Request } from './request.js'
import { t } from './locale.js'

export function label(status) {
  switch (status) {
    case 'approval': return t('待审批')
    case 'input': case 'asyncInput': return t('需要用户输入')
    case 'queued': return t('排队中')
    case 'stalled': return t('10 分钟无新进展')
    case 'running': return t('正在运行')
    case 'failed': return t('失败')
    case 'interrupted': return t('已中断')
    case 'completed': return t('已完成')
    default: return t('空闲')
  }
}

function Controls({ home, row, fail, status }) {
  const [action, choose] = useState('')
  const [text, edit] = useState('')
  const [busy, wait] = useState(false)
  const running = row.running
  const options = running ? row.waiting || !row.steerable ? ['stop'] : ['steer', 'stop']
    : row.waiting ? [] : ['failed', 'interrupted'].includes(status) ? ['retry', 'continue'] : ['continue']
  const labels = { steer: t('追加指令'), stop: t('停止'), retry: t('重试'), continue: t('继续执行') }
  const input = action === 'steer' || action === 'continue'
  async function submit(event) {
    event.preventDefault()
    if (busy || action === 'steer' && !text.trim()) return
    wait(true)
    try {
      await api('/chats/' + home + '/control', { target: row.id, turn: row.lastTurn, action,
        text: input && text.trim() || undefined })
      choose('')
      edit('')
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  if (!options.length || row.workflowRun || !row.available) return null
  return h('form', { className: 'ag-controls', onSubmit: submit, onClick: e => e.stopPropagation() },
    options.includes(action) ? [
      input ? h('input', { key: 'text', value: text, disabled: busy, onChange: e => edit(e.target.value),
        'aria-label': labels[action], placeholder: action === 'steer' ? t('追加指令') : t('补充要求（可选）') })
        : h('small', { key: 'warning' }, action === 'stop' ? t('停止当前任务？') : t('重新提交原始输入，可能重复执行已有操作。')),
      button(t('取消'), () => choose(''), undefined, { key: 'cancel', disabled: busy }),
      h('button', { key: 'send', type: 'submit', className: 'ag-primary', disabled: busy || action === 'steer' && !text.trim() },
        labels[action]),
    ] : options.map(name => button(labels[name], () => choose(name), undefined, { key: name })))
}

function priority(c) {
  if (c.waiting || c.stalled || !c.running && c.unreadTurn && c.unreadTurn === c.lastTurn && ['failed', 'interrupted'].includes(c.lastStatus)) return 3
  return c.running ? 2 : c.unreadTurn ? 1 : 0
}

function ActivityList({ rows, projects, home, select, fail }) {
  const names = new Map(projects.map(p => [p.id, p.name]))
  const [query, search] = useState('')
  const [expanded, expand] = useState('')
  const [busy, wait] = useState(false)
  const matches = name => name.toLowerCase().includes(query.trim().toLowerCase())
  const watches = new Set(home.watches?.map(w => w.scope + ':' + w.target))
  const sorted = useMemo(() => [...rows].sort((a, b) => priority(b) - priority(a) || b.updated - a.updated), [rows])
  let recent = 0
  function toggle(scope, target, name) {
    const enabled = !watches.has(scope + ':' + target)
    const title = (enabled ? t('关注') : t('取消关注')) + ' · ' + name
    return button(title, async e => {
      e.stopPropagation()
      wait(true)
      try { await api('/chats/' + home.id + '/watch', { scope, target, enabled }) }
      catch (e) { fail(e.message) }
      finally { wait(false) }
    }, icon('star', 15), { className: 'ag-follow', disabled: busy, 'aria-pressed': !enabled })
  }
  return h('div', { className: 'ag-activity-menu' },
    h('input', { value: query, onChange: e => search(e.target.value), placeholder: t('搜索项目或会话'), 'aria-label': t('搜索项目或会话') }),
    h('small', null, t('项目')),
    projects.filter(p => matches(p.name)).map(p => h('div', { key: p.id },
      h('span', null, p.name), toggle('project', p.id, p.name))),
    h('small', null, t('智能体会话')),
    sorted.map(row => {
      if (!query && !row.running && !row.waiting && !row.unreadTurn && !watches.has('chat:' + row.id) && recent++ >= 10) return null
      const name = (names.get(row.project) || t('未绑定项目')) + ' · ' + row.title
      if (!matches(name)) return null
      const status = row.waiting || (row.stalled ? 'stalled' : row.queued ? 'queued' : row.running ? 'running' : row.lastStatus)
      const editable = !row.workflowRun && row.lastTurn && (row.running || !row.waiting && !row.managed)
      return h('div', { key: row.id },
        button(name + ' · ' + label(status), () => select(row.project, row), [
          h('span', null, name), h('small', { 'data-status': status }, label(status)),
        ], { className: 'ag-activity-open' }),
        editable && button(t('任务控制') + ' · ' + name, e => {
          e.stopPropagation()
          expand(expanded === row.id ? '' : row.id)
        }, icon('more', 15), { 'aria-expanded': expanded === row.id }),
        !row.workflowRun && toggle('chat', row.id, name),
        editable && expanded === row.id && h(Controls, { key: row.lastTurn, row, status, home: home.id, fail }))
    }))
}

export function SessionActivity({ data, home, select, fail }) {
  const { rows, alerts, unread } = useMemo(() => {
    const rows = data.chats.filter(c => c.provider === home.provider && c.available)
    return { rows, alerts: rows.filter(c => priority(c) === 3).length, unread: rows.some(c => c.unreadTurn) }
  }, [data, home.provider])
  if (!rows.length && !data.projects.length) return null
  return h(Menu, { title: t('会话动态'), className: 'ag-sessions' + (!alerts && unread ? ' attention' : ''),
    trigger: h('div', null, icon('agents', 18), alerts > 0 && h('span', { role: 'status' }, t('待处理') + ' ' + alerts)) },
  h(ActivityList, { rows, projects: data.projects, home, select, fail }))
}

export const Dispatch = memo(function Dispatch({ report, compact, conversations, visible, language, visit, fail }) {
  const { status, project, title, summary, delivery, updated, current, request } = report
  const name = project + ' · ' + title
  const state = label(status)
  return h('section', { className: 'ag-dispatch', 'data-sent-at': updated, 'data-status': status },
    h('div', null, icon('branch', 15), h('strong', null, (report.watch ? t('关注') : t('调度')) + ' · ' + state),
      button(t('打开会话') + ' · ' + name, () => conversations.open(visible, current),
        [h('span', null, name), icon('right', 12)], { disabled: !visible }),
      sentTime(updated)),
    visible && request && h(Request, { key: current + request.id, dispatch: report, request, chat: report.chat, visit, fail }),
    summary && h('p', null, summary),
    report.approved > 0 && h('small', null, t('PA 已代批') + ' · ' + report.approved),
    !(compact && status === 'completed') && visible?.lastTurn === current && (visible.running || !report.goal) && h(Controls, { key: current, home: report.chat, row: visible, status, fail }),
    delivery === 'uncertain' && h('small', null, t('未能确认手机收到通知，请核对收件情况。')),
    delivery === 'pending' && h('small', null, t('手机通知待送达')),
    delivery === 'skipped' && h('small', null, t('未发送手机通知')))
})
