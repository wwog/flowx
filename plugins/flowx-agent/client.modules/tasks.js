import { confirmModal } from '@flowx/client-modules/modal'
import { Component, createElement as h, createRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { promptBadge, promptCss, promptKind, promptLabels } from './prompts.js'
import { api, button, Dropdown, useAction, useAgentEvents, useAgentRead } from './ui.js'

const css = `
.ag-queue { flex:1; padding:clamp(20px,4vw,50px) 18px; overflow-anchor:none }
.ag-queue > div { max-width:780px; margin:auto }
.ag-queue h1 { margin:0; font-size:25px; font-weight:600; letter-spacing:-.5px }
.ag-queue h2 { margin:26px 0 6px; font-size:13px; line-height:20px; font-weight:550; color:var(--fx-muted) }
.ag-queue header { display:flex; align-items:center; gap:16px; justify-content:space-between; flex-wrap:wrap }
.ag-queue .fx-dropdown { border:1px solid var(--fx-border); width:min(230px,60vw); padding:8px 12px; font-size:13px }
.ag-queue p { color:var(--fx-muted); font-size:13px; margin:10px 0 }
.ag-task { border-bottom:1px solid var(--fx-border); padding:16px 0; font-size:13px; overflow-wrap:anywhere }
.ag-task:last-child,.ag-task:has(+ h2) { border-bottom-color:transparent }
.ag-task-actions,.ag-task-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
.ag-task-line { display:grid; grid-template-columns:minmax(0,1fr) max-content; gap:8px; align-items:center; min-height:24px }
.ag-task-line.active { grid-template-columns:minmax(0,1fr) minmax(96px,max-content) }
.ag-task-line strong { font-weight:550; font-size:14px }
.ag-task-meta { color:var(--fx-muted); margin:5px 0; font-size:12px }
.ag-task-line span { justify-self:end }
.ag-task-line :where(span:not(.ag-chat-prompt)) { font-size:12px; padding:3px 9px; border-radius:7px; background:var(--fx-tint); color:var(--fx-label) }
.ag-task-line .running { background:var(--fx-purple-bg); color:var(--fx-purple) }
.ag-task-line .completed { background:var(--fx-green-bg); color:var(--fx-green) }
.ag-task-line .failed { background:var(--fx-red-bg); color:var(--fx-red) }
.ag-task-actions { margin-top:11px }
.ag-task-actions button,.fx-agent .ag-task-actions button { padding:5px 10px; font-size:12px; line-height:18px; color:var(--fx-ink); border:1px solid var(--fx-border); border-radius:8px; background:var(--fx-card) }
.ag-task-actions button:hover { background:var(--fx-hover) }
.ag-task-actions button.ag-undo { margin-left:auto; color:var(--fx-red) }
.ag-task details { font-size:12px; margin-top:9px; color:var(--fx-muted) }
.ag-task details div { padding:4px 0; font-family:var(--fx-mono); word-break:break-all }
.ag-task-error { color:var(--fx-red); font-size:13px; margin-top:8px }
`
const labels = { running: '处理中', queued: '排队中', completed: '已完成', failed: '失败', interrupted: '已中断' }
const workflow = task => task.workflowTitle || task.definitionId || task.runId
const issueName = issue => issue.app.toUpperCase() + ' · ' + issue.id
export const openRun = (shell, task) => shell.navigate('main', { definitionId: task.definitionId, runId: task.runId })
const showIssue = (shell, issue) => shell.navigate('apps', { issue })

export function Origin({ shell, task }) {
  const { issue, workspace } = task
  return h('div', { className: 'ag-origin' },
    button('查看执行历史', () => openRun(shell, task),
      (task.undoOf ? '撤回' : task.followup ? '续聊' : '工作流') + ' · ' + workflow(task), { 'data-tooltip': task.runId }),
    issue && shell.pages().includes('apps') && button('查看事项', () => showIssue(shell, issue), issueName(issue), { 'data-tooltip': issue.title }),
    task.taskKey && !issue && h('span', null, task.taskKey),
    workspace && h('small', null,
      workspace.merged ? '已合并 ' + workspace.merged.slice(0, 8) : 'worktree · ' + workspace.branch.slice(11)))
}

function taskLabel(task) {
  if (task.workspace?.applying) return task.status === 'running' ? '合并中' : '需核实合并'
  if (!task.workspace?.merged) return labels[task.status]
  if (task.undoOf) return '已撤回'
  if (task.undoStatus === 'completed') return '已撤回修复'
  if (task.undoStatus === 'unconfirmed') return '需核实撤回'
  if (['queued', 'running'].includes(task.undoStatus)) return '撤回中'
  return '已合并'
}

function TaskRow({ task, shell, open, projectName }) {
  const { busy, error, run } = useAction()
  const { issue, workspace: ws, undoOf, canUndo } = task
  const active = ['queued', 'running'].includes(task.status)
  async function act(action, owner) {
    if (action === 'undo' && !await confirmModal(owner, {
      title: 'Agent 撤回', action: '发起撤回', danger: true,
      message: '让 Agent 从 ' + ws.branch.slice(11) + ' 最新提交创建独立 worktree，撤回 ' +
        ws.merged.slice(0, 10) + ' 的修复？你可以在会话中审查并决定是否合并。',
    })) return
    if (open && action === 'open') return open(task)
    if (action === 'stop') return run(() => api('/chats/' + task.chat + '/interrupt', { turn: task.turn }))
    return run(async () => shell.navigate('agent', await api('/tasks/' + task.turn + '/' + action, {})))
  }
  return h('section', { className: 'ag-task', 'data-group': promptKind(task.waiting) || task.status },
    h('div', { className: 'ag-task-line' + (active ? ' active' : '') },
      h('strong', null, (undoOf ? '撤回 · ' : task.followup ? '续聊 · ' : '') + (issue?.title || task.title)),
      task.waiting ? promptBadge(promptKind(task.waiting)) : h('span', { className: task.status }, taskLabel(task))),
    h('div', { className: 'ag-task-meta' }, [projectName, workflow(task), '#' + task.callIndex,
      task.attempt > 1 && '第 ' + task.attempt + ' 次尝试',
      new Date(task.created).toLocaleString(), task.archived && '会话已归档'].filter(Boolean).join(' · ')),
    ws && h('details', null, h('summary', null, [ws.branch.slice(11), 'worktree', ws.cleaned ? '已清理' : ws.path].join(' · ')),
      [['工作区', ws.path], ['基础提交', ws.base], ['候选提交', ws.candidate], ['合并前', ws.before], ['拟合并', ws.proposed], ['合并后', ws.merged]]
        .map(([name, value]) => value && h('div', { key: name }, name + '  ' + value))),
    h('div', { className: 'ag-task-actions' },
      button('Agent 会话', () => act('open'), undefined, { disabled: busy, 'data-tooltip': task.archived ? '恢复并打开原会话' : undefined }),
      button('执行历史', () => openRun(shell, task), undefined, { 'data-tooltip': task.runId }),
      open && issue && shell.pages().includes('apps') && button(issueName(issue), () => showIssue(shell, issue)),
      open && active && button(task.status === 'queued' ? '取消排队' : '停止', () => act('stop'), undefined, { disabled: busy }),
      canUndo && button('Agent 撤回', event => act('undo', event.currentTarget), undefined, { disabled: busy, className: 'ag-undo' })),
    error && h('div', { role: 'alert', className: 'ag-task-error' }, error))
}

// A request can add or remove a heading above the viewport. Measure just before
// React commits, then keep a visible task that stayed in its group in place.
class QueueViewport extends Component {
  pane = createRef()
  getSnapshotBeforeUpdate(previous) {
    const pane = this.pane.current
    if (!pane.scrollTop || previous.tasks === this.props.tasks || previous.filter !== this.props.filter) return null
    const { top, bottom } = pane.getBoundingClientRect()
    const visible = []
    for (const row of pane.querySelectorAll('.ag-task')) {
      const rect = row.getBoundingClientRect()
      if (rect.top >= bottom) break
      if (rect.bottom > top) visible.push({ row, top: rect.top, group: row.dataset.group })
    }
    return visible
  }
  componentDidUpdate(previous, state, visible) {
    const anchor = visible?.find(({ row, group }) => row.isConnected && row.dataset.group === group)
    if (!anchor) return
    const shift = anchor.row.getBoundingClientRect().top - anchor.top
    if (shift) this.pane.current.scrollTop += shift
  }
  render() {
    return h('section', { ref: this.pane, className: 'ag-queue fx-scroll' }, this.props.children)
  }
}

export function Queue({ data, shell, open }) {
  const [filter, choose] = useState('')
  const tasks = (data.tasks || []).filter(t => !filter || t.project === filter)
  const sections = [
    ...Object.entries(promptLabels).map(([kind, label]) => [label, tasks.filter(t => promptKind(t.waiting) === kind)]),
    ['处理中', tasks.filter(t => t.status === 'running' && !t.waiting)],
    ['排队中', tasks.filter(t => t.status === 'queued')],
    ['最近结束', tasks.filter(t => !['queued', 'running'].includes(t.status))],
  ]
  return h(QueueViewport, { tasks: data.tasks, filter }, h('style', null, css),
    h('div', null,
      h('header', null, h('h1', null, 'Agent 队列'),
        h(Dropdown, { label: '筛选项目', options: [['', '全部项目'], ...data.projects.map(p => [p.id, p.name])],
          value: filter, onChange: choose })),
      h('p', null, '每个项目最多并行处理 ' + data.settings?.concurrency + ' 个独立 worktree 任务。',
        button('Agent 设置', () => shell.navigate('settings', { section: 'agent' }))),
      !tasks.length && h('div', { className: 'fx-empty' }, '暂无工作流任务'),
      sections.flatMap(([title, items]) => items.length ? [
        h('h2', { key: title }, title + ' · ' + items.length),
        ...items.map(task => h(TaskRow, { key: task.turn, task, shell, open,
          projectName: data.projects.find(p => p.id === task.project)?.name ?? task.projectName })),
      ] : [])))
}

function IssueTasks({ issue, shell }) {
  const { data: tasks, error, retry } = useAgentRead('/tasks/issue', { body: issue })
  useAgentEvents(retry)
  return h('div', null, h('style', null, promptCss + css),
    error ? h('p', { role: 'alert' }, error) : !tasks ? h('p', null, '正在读取任务…') :
      !tasks.length ? h('p', null, '此事项暂未关联 Agent 任务。') :
        tasks.map(task => h(TaskRow, { key: task.turn, task, shell, projectName: task.projectName })))
}

export function mountIssueTasks(node, issue, shell) {
  const root = createRoot(node)
  root.render(h(IssueTasks, { issue, shell }))
  return () => root.unmount()
}
