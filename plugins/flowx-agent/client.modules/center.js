import { createElement as h, Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { api, button, icon, sentTime, useAction, useAgentEvents, useAgentRead } from './ui.js'
import { Dispatch, label } from './dispatches.js'
import { WorkflowTasks } from './tasks.js'
import { GoalRow } from './organizer.js'
import { t } from './locale.js'

function group(status) {
  if (['approval', 'input', 'asyncInput', 'blocked'].includes(status)) return 'pending'
  if (['stalled', 'failed', 'interrupted'].includes(status)) return 'problem'
  if (['ready', 'running', 'queued'].includes(status)) return 'running'
  if (status === 'paused') return 'paused'
  return 'done'
}

// A continuation can change the current turn without changing the task ID.
// Show the pending form once, inside its goal if this is a managed step.
function rows({ chats, goals, dispatches }) {
  const targets = new Map(chats.map(c => [c.id, c]))
  const tasks = new Map(dispatches.map(d => [d.turn, d]))
  const managed = new Set(goals.map(goal => goal.id))
  const covered = new Set(dispatches.map(d => d.current))
  const result = []
  for (const goal of goals) {
    const report = tasks.get(goal.turn)
    tasks.delete(goal.turn)
    const step = goal.steps[goal.repair?.index ?? Math.min(goal.position, goal.steps.length - 1)]
    const chat = targets.get(report?.target ?? step.chat)
    result.push({ key: goal.id, goal, report, chat, status: report?.status ?? goal.state,
      title: [goal.title, ...goal.steps.map(step => step.title)].join(' '), updated: Math.max(goal.updated, report?.updated ?? 0) })
  }
  for (const report of tasks.values()) {
    if (managed.has(report.goal)) continue
    result.push({ key: report.turn, report, chat: targets.get(report.target), status: report.status,
      title: report.project + ' ' + report.title, updated: report.updated })
  }
  for (const chat of chats) {
    if (!chat.recent || covered.has(chat.lastTurn)) continue
    result.push({ key: chat.lastTurn, chat, status: chat.status, title: chat.projectName + ' ' + chat.title, updated: chat.updated })
  }
  const order = ['pending', 'problem', 'running', 'paused', 'done']
  for (const row of result) row.group = group(row.status)
  return result.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || b.updated - a.updated)
}

export function TaskCenter({ visit, shell, conversations, profile, css }) {
  const language = useSyncExternalStore(t.subscribe, t.snapshot)
  const personalName = useSyncExternalStore(profile.subscribe, profile.snapshot)
  const [workflow, switchPage] = useState(false)
  const [workflowQuery, searchWorkflow] = useState('')
  const { data, retry, error } = useAgentRead(workflow ? '/tasks/workflows' : '/tasks/center', { visit })
  const { run, busy, fail, error: problem } = useAction()
  const [filter, choose] = useState('all')
  const [query, search] = useState('')
  const list = useRef(null)
  const frame = useRef()
  // Turn deltas are frequent. Status transitions already send a refresh.
  // Coalesce simultaneous refresh + dispatch notifications in one read.
  function refresh(event, initial) {
    if (initial) return retry({ cursor: JSON.parse(event.data).cursor })
    frame.current ??= window.requestAnimationFrame(() => {
      frame.current = undefined
      retry()
    })
  }
  useEffect(() => () => {
    if (frame.current != null) window.cancelAnimationFrame(frame.current)
    frame.current = undefined
  }, [visit, workflow])
  const offline = useAgentEvents(refresh, event => {
    if (!workflow && event.type === 'dispatch') refresh()
  }, visit)
  const tasks = useMemo(() => !workflow && data ? rows(personalName ? {
    ...data, chats: data.chats.map(chat => chat.personal ? { ...chat, title: personalName } : chat),
  } : data) : [], [data, workflow, personalName])
  const matched = tasks.filter(row => row.title.toLowerCase().includes(query.trim().toLowerCase()))
  const visible = filter === 'all' ? matched : matched.filter(row => row.group === filter)
  const tabs = { all: t('全部'), pending: t('待处理'), running: t('进行中'), problem: t('异常'), paused: t('已暂停'), done: t('已结束') }
  function open(chat, turn, delegated = false) {
    const name = chat.projectName + ' · ' + chat.title
    return button(t('打开会话') + ' · ' + name,
      () => delegated ? conversations.open(chat, turn) : shell.navigate(chat.personal ? 'personal' : 'agent', { chat: chat.id, project: chat.project, turn }),
      [h('span', null, name), icon('right', 12)])
  }
  const placeholder = workflow ? t('搜索工作流、项目或事项') : t('搜索任务、项目或会话')
  return h('div', { className: 'ag-main ag-center' },
    h('style', null, css),
    h('header', { className: 'fx-titlebar' },
      h('h1', null, t('任务中心')),
      offline && h('small', null, t('正在重新连接…')),
      h('input', { type: 'search', 'aria-label': placeholder, placeholder, value: workflow ? workflowQuery : query,
        onChange: e => {
          if (workflow) return searchWorkflow(e.target.value)
          search(e.target.value)
          list.current.scrollTop = 0
        } })),
    h('nav', { className: 'ag-center-pages', 'aria-label': t('任务中心') },
      button(t('会话与委托'), () => switchPage(false), undefined, { 'aria-pressed': !workflow }),
      button(t('工作流调度'), () => switchPage(true), undefined, { 'aria-pressed': workflow })),
    (error || (!workflow && problem)) && h('div', { className: 'ag-error', role: 'alert' }, error || problem,
      button(t('重试'), () => { fail(''); retry() })),
    workflow ? h(WorkflowTasks, { data, error, shell, query: workflowQuery }) : h(Fragment, null,
      h('nav', null, Object.entries(tabs).map(([id, name]) =>
        button(name, () => {
          if (filter === id) return
          choose(id)
          list.current.scrollTop = 0
        }, [name, h('span', null, id === 'all' ? matched.length : matched.filter(row => row.group === id).length)],
        { key: id, 'aria-pressed': filter === id, 'data-tooltip': undefined }))),
      h('div', { className: 'ag-center-list fx-scroll', ref: list },
        h('div', null, !data && !error ? h('p', null, t('正在加载…')) :
          data && !visible.length ? h('p', null, tasks.length ? t('没有匹配的任务') : t('暂无任务')) :
          visible.map(({ key, goal, report, chat, status, updated, group }) =>
            h('div', { key, className: 'ag-center-row', 'data-group': group },
              goal && h(GoalRow, { item: goal, busy, open: !report && chat && open(chat, undefined, true),
                submit: (body, done) => run(async () => {
                  await api('/chats/' + goal.chat + '/organizer', body)
                  done()
                  refresh()
                }) }),
              report && h(Dispatch, { report, visible: chat, conversations, language, visit, fail }),
              !goal && !report && h('section', { className: 'ag-dispatch', 'data-status': status },
                h('div', null, icon('chat', 15),
                  h('strong', null, (chat.personal ? personalName || t('个人助理') : t('智能体')) + ' · ' + label(status)),
                  open(chat, chat.lastTurn), sentTime(updated))))),
        data && !!visible.length && h('small', null, t('各类最近 30 项及全部未结束任务'))))))
}
