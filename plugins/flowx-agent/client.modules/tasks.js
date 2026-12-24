import { confirmModal } from '@flowx/client-modules/modal'
import { createElement as h, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, button, Dropdown } from './ui.js'

const css = `
.ag-queue { flex:1; overflow:auto; padding:clamp(20px,4vw,50px) 18px }
.ag-queue > div { max-width:780px; margin:auto }
.ag-queue h1 { margin:0; font-size:25px; font-weight:600; letter-spacing:-.5px }
.ag-queue h2 { margin:26px 0 6px; font-size:13px; font-weight:550; color:var(--fx-muted) }
.ag-queue header { display:flex; align-items:center; gap:16px; justify-content:space-between; flex-wrap:wrap }
.ag-queue .fx-dropdown { border:1px solid var(--fx-border); width:min(230px,60vw); padding:8px 12px; font-size:13px }
.ag-queue p { color:var(--fx-muted); font-size:13px; margin:10px 0 }
.ag-task { border-bottom:1px solid var(--fx-border); padding:16px 0; font-size:13px; overflow-wrap:anywhere }
.ag-task:last-child { border-bottom:none }
.ag-task-line,.ag-task-actions,.ag-task-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
.ag-task-line strong { flex:1; font-weight:550; font-size:14px }
.ag-task-meta { color:var(--fx-muted); margin:5px 0; font-size:12px }
.ag-task-line span { font-size:12px; padding:3px 9px; border-radius:7px; background:var(--fx-tint); color:var(--fx-label) }
.ag-task-line .running { background:var(--fx-purple-bg); color:var(--fx-purple) }
.ag-task-line .waiting { background:var(--fx-amber-bg); color:var(--fx-amber) }
.ag-task-line .completed { background:var(--fx-green-bg); color:var(--fx-green) }
.ag-task-line .failed { background:var(--fx-red-bg); color:var(--fx-red) }
.ag-task-actions { margin-top:11px }
.ag-task-actions button,.fx-agent .ag-task-actions button { padding:5px 10px; font-size:12px; line-height:18px; color:var(--fx-ink); border:1px solid var(--fx-border); border-radius:8px; background:var(--fx-card) }
.ag-task-actions button:hover { background:var(--fx-hover) }
.ag-task-actions button.ag-undo { margin-left:auto; color:var(--fx-red) }
.ag-task details { font-size:12px; margin-top:9px; color:var(--fx-muted) }
.ag-task summary { cursor:pointer }
.ag-task details div { padding:4px 0; font-family:var(--fx-mono); word-break:break-all }
.ag-task-error { color:var(--fx-red); font-size:13px; margin-top:8px }
`
const labels = { running: '处理中', queued: '排队中', completed: '已完成', failed: '失败', interrupted: '已中断' }
const workflow = task => task.workflowTitle || task.definitionId || task.runId
const issueName = issue => issue.app.toUpperCase() + ' · ' + issue.id
const history = (shell, task) => shell.navigate('main', { definitionId: task.definitionId, runId: task.runId })
const showIssue = (shell, issue) => shell.navigate('apps', { issue })

export function Origin({ shell, task }) {
  const { issue, workspace } = task
  return h('div', { className: 'ag-origin' },
    button('查看执行历史', () => history(shell, task),
      (task.undoOf ? '撤回' : task.followup ? '续聊' : '工作流') + ' · ' + workflow(task), { title: task.runId }),
    issue && shell.pages().includes('apps') && button('查看事项', () => showIssue(shell, issue), issueName(issue), { title: issue.title }),
    task.taskKey && !issue && h('span', null, task.taskKey),
    workspace && h('small', { title: workspace.path },
      workspace.merged ? '已合并 ' + workspace.merged.slice(0, 8) : 'worktree · ' + workspace.branch.slice(11)))
}

function taskLabel(task) {
  if (task.waiting) return '等待确认'
  if (task.workspace?.applying) return task.status === 'running' ? '合并中' : '需核实合并'
  if (!task.workspace?.merged) return labels[task.status]
  if (task.undoOf) return '已撤回'
  if (task.undoStatus === 'completed') return '已撤回修复'
  if (task.undoStatus === 'unconfirmed') return '需核实撤回'
  if (['queued', 'running'].includes(task.undoStatus)) return '撤回中'
  return '已合并'
}

function TaskRow({ task, shell, open, projectName }) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const { issue, workspace: ws, undoOf, canUndo } = task
  const status = task.waiting ? 'waiting' : task.status
  async function act(action, owner) {
    if (busy) return
    if (action === 'undo' && !await confirmModal(owner, {
      title: 'Agent 撤回', action: '发起撤回', danger: true,
      message: '让 Agent 从 ' + ws.branch.slice(11) + ' 最新提交创建独立 worktree，撤回 ' +
        ws.merged.slice(0, 10) + ' 的修复？你可以在会话中审查并决定是否合并。',
    })) return
    wait(true)
    fail('')
    try {
      if (action === 'stop') return await api('/chats/' + task.chat + '/interrupt', { turn: task.turn })
      if (open && action === 'open') return open(task)
      const target = await api('/tasks/' + task.turn + '/' + action, {})
      shell.navigate('agent', target)
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  return h('section', { className: 'ag-task' },
    h('div', { className: 'ag-task-line' },
      h('strong', null, (undoOf ? '撤回 · ' : task.followup ? '续聊 · ' : '') + (issue?.title || task.title)),
      h('span', { className: status }, taskLabel(task))),
    h('div', { className: 'ag-task-meta' }, [projectName, workflow(task), '#' + task.callIndex,
      task.attempt > 1 && '第 ' + task.attempt + ' 次尝试',
      new Date(task.created).toLocaleString(), task.archived && '会话已归档'].filter(Boolean).join(' · ')),
    ws && h('details', null, h('summary', null, [ws.branch.slice(11), 'worktree', ws.cleaned ? '已清理' : ws.path].join(' · ')),
      [['工作区', ws.path], ['基础提交', ws.base], ['候选提交', ws.candidate], ['合并前', ws.before], ['拟合并', ws.proposed], ['合并后', ws.merged]]
        .map(([name, value]) => value && h('div', { key: name }, name + '  ' + value))),
    h('div', { className: 'ag-task-actions' },
      button('Agent 会话', () => act('open'), undefined, { disabled: busy, title: task.archived ? '恢复并打开原会话' : '打开会话' }),
      button('执行历史', () => history(shell, task), undefined, { title: task.runId }),
      open && issue && shell.pages().includes('apps') && button(issueName(issue), () => showIssue(shell, issue)),
      open && ['queued', 'running'].includes(task.status) && button(status === 'queued' ? '取消排队' : '停止', () => act('stop'), undefined, { disabled: busy }),
      canUndo && button('Agent 撤回', event => act('undo', event.currentTarget), undefined, { disabled: busy, className: 'ag-undo' })),
    error && h('div', { role: 'alert', className: 'ag-task-error' }, error))
}

export function Queue({ data, shell, open }) {
  const [filter, choose] = useState('')
  const tasks = (data.tasks || []).filter(t => !filter || t.project === filter)
  const sections = [
    ['等待确认', tasks.filter(t => t.waiting)],
    ['处理中', tasks.filter(t => t.status === 'running' && !t.waiting)],
    ['排队中', tasks.filter(t => t.status === 'queued')],
    ['最近结束', tasks.filter(t => !['queued', 'running'].includes(t.status))],
  ]
  return h('section', { className: 'ag-queue fx-scroll' }, h('style', null, css),
    h('div', null,
      h('header', null, h('h1', null, 'Agent 队列'),
        h(Dropdown, { label: '筛选项目', options: [['', '全部项目'], ...data.projects.map(p => [p.id, p.name])],
          value: filter, onChange: choose })),
      h('p', null, '每个项目最多并行处理 ' + data.settings?.concurrency + ' 个独立 worktree 任务。',
        button('Agent 设置', () => shell.navigate('settings', { section: 'agent' }))),
      !tasks.length && h('div', { className: 'fx-empty' }, '暂无工作流任务'),
      sections.map(([title, items]) => items.length ? h('div', { key: title },
        h('h2', null, title + ' · ' + items.length),
        items.map(task => h(TaskRow, { key: task.turn, task, shell, open,
          projectName: data.projects.find(p => p.id === task.project)?.name ?? task.projectName }))) : null)))
}

function IssueTasks({ issue, shell }) {
  const [tasks, set] = useState()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true, rev = 0
    const load = async () => {
      const id = ++rev
      try {
        const result = await api('/tasks/issue', issue)
        if (live && rev === id) { set(result); fail('') }
      } catch (e) { if (live && rev === id) fail(e.message) }
    }
    load()
    const events = window.EventSource ? new window.EventSource('/api/agent/events') : null
    events?.addEventListener('hello', load)
    events?.addEventListener('refresh', load)
    return () => { live = false; events?.close() }
  }, [issue])
  return h('div', null, h('style', null, css),
    error ? h('p', { role: 'alert' }, error) : !tasks ? h('p', null, '正在读取任务…') :
      !tasks.length ? h('p', null, '此事项暂未关联 Agent 任务。') :
        tasks.map(task => h(TaskRow, { key: task.turn, task, shell, projectName: task.projectName })))
}

export function mountIssueTasks(node, issue, shell) {
  const root = createRoot(node)
  root.render(h(IssueTasks, { issue, shell }))
  return () => root.unmount()
}
