import { t } from './locale.js'
import { confirmModal } from '@flowx/client-modules/modal'
import { Component, createElement as h, Fragment, createRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { promptBadge, promptCss, promptKind, promptLabels } from './prompts.js'
import { api, button, Dropdown, useAction, useAgentEvents, useAgentRead } from './ui.js'

const css = `
.ag-workflow-tasks { overflow-anchor:none }
.ag-workflow-tasks h2 { margin:20px 0 0; font-size:13px; line-height:20px; font-weight:550; color:var(--fx-muted) }
.ag-workflow-tasks h2:first-child { margin-top:4px }
.ag-center .ag-project-filter { margin-left:auto; padding:0; flex:none }
.ag-center .ag-project-filter .fx-dropdown { padding:6px 10px; max-width:min(230px,50vw); font-size:13px }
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
const labels = { get running() { return t('处理中') }, get queued() { return t('排队中') }, get completed() { return t('已完成') }, get failed() { return t('失败') }, get interrupted() { return t('已中断') } }
const workflow = task => task.workflowTitle || task.definitionId || task.runId
const issueName = issue => issue.app.toUpperCase() + ' · ' + issue.id
export const openRun = (shell, task) => shell.navigate('main', { definitionId: task.definitionId, runId: task.runId })
const showIssue = (shell, issue) => shell.navigate('apps', { issue })

export function scheduleSummary({ concurrency = 1, maxQueued = 32, worktree } = {}) {
  const limits = t('并发 {concurrency} · 最多等待 {maxQueued}', { concurrency, maxQueued })
  return worktree ? limits + ' · worktree' : limits
}

export function Origin({ shell, task }) {
  const { issue, workspace } = task
  return h('div', { className: 'ag-origin' },
    button(t('查看执行历史'), () => openRun(shell, task),
      (task.undoOf ? t('撤回') : task.followup ? t('续聊') : t('工作流')) + ' · ' + workflow(task), { 'data-tooltip': task.runId }),
    issue && shell.pages().includes('apps') && button(t('查看事项'), () => showIssue(shell, issue), issueName(issue), { 'data-tooltip': issue.title }),
    task.taskKey && !issue && h('span', null, task.taskKey),
    workspace && h('small', null,
      workspace.merged ? t('已合并 ') + workspace.merged.slice(0, 8) : 'worktree · ' + workspace.branch.slice(11)))
}

function taskLabel(task) {
  if (task.workspace?.applying) return task.status === 'running' ? t('合并中') : t('需核实合并')
  if (!task.workspace?.merged) return labels[task.status]
  if (task.undoOf) return t('已撤回')
  if (task.undoStatus === 'completed') return t('已撤回修复')
  if (task.undoStatus === 'unconfirmed') return t('需核实撤回')
  if (['queued', 'running'].includes(task.undoStatus)) return t('撤回中')
  return t('已合并')
}

function TaskRow({ task, shell, controls }) {
  const { busy, error, run } = useAction()
  const { issue, workspace: ws, undoOf, canUndo } = task
  const active = ['queued', 'running'].includes(task.status)
  async function act(action, owner) {
    if (action === 'undo' && !await confirmModal(owner, {
      title: t('智能体撤回'), action: t('发起撤回'), danger: true,
      message: t('让智能体从 ') + ws.branch.slice(11) + t(' 最新提交创建独立 worktree，撤回 ') +
        ws.merged.slice(0, 10) + t(' 的修复？你可以在会话中审查并决定是否合并。'),
    })) return
    if (action === 'stop') return run(() => api('/chats/' + task.chat + '/interrupt', { turn: task.turn }))
    return run(async () => shell.navigate('agent', await api('/tasks/' + task.turn + '/' + action, {})))
  }
  return h('section', { className: 'ag-task', 'data-group': promptKind(task.waiting) || task.status },
    h('div', { className: 'ag-task-line' + (active ? ' active' : '') },
      h('strong', null, (undoOf ? t('撤回 · ') : task.followup ? t('续聊 · ') : '') + (issue?.title || task.title)),
      task.waiting ? promptBadge(promptKind(task.waiting)) : h('span', { className: task.status }, taskLabel(task))),
    h('div', { className: 'ag-task-meta' }, [task.projectName, workflow(task), task.nodeId, '#' + task.callIndex,
      task.attempt > 1 && t('第 ') + task.attempt + t(' 次尝试'),
      task.schedule && scheduleSummary(task.schedule),
      new Date(task.created).toLocaleString(), task.archived && t('会话已归档')].filter(Boolean).join(' · ')),
    ws && h('details', null, h('summary', null, [ws.branch.slice(11), 'worktree', ws.cleaned ? t('已清理') : ws.path].join(' · ')),
      [[t('工作区'), ws.path], [t('基础提交'), ws.base], [t('候选提交'), ws.candidate], [t('合并前'), ws.before], [t('拟合并'), ws.proposed], [t('合并后'), ws.merged]]
        .map(([name, value]) => value && h('div', { key: name }, name + '  ' + value))),
    h('div', { className: 'ag-task-actions' },
      button(t('智能体会话'), () => act('open'), undefined, { disabled: busy, 'data-tooltip': task.archived ? t('恢复并打开原会话') : undefined }),
      button(t('执行历史'), () => openRun(shell, task), undefined, { 'data-tooltip': task.runId }),
      controls && issue && shell.pages().includes('apps') && button(issueName(issue), () => showIssue(shell, issue)),
      controls && active && button(task.status === 'queued' ? t('取消排队') : t('停止'), () => act('stop'), undefined, { disabled: busy }),
      canUndo && button(t('智能体撤回'), event => act('undo', event.currentTarget), undefined, { disabled: busy, className: 'ag-undo' })),
    error && h('div', { role: 'alert', className: 'ag-task-error' }, error))
}

// A request can add or remove a heading above the viewport. Measure just before
// React commits, then keep a visible task that stayed in its group in place.
class WorkflowViewport extends Component {
  pane = createRef()
  getSnapshotBeforeUpdate(previous) {
    const pane = this.pane.current
    if (previous.filter !== this.props.filter || previous.query !== this.props.query) return 'reset'
    if (!pane.scrollTop || previous.tasks === this.props.tasks) return null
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
    if (visible === 'reset') {
      this.pane.current.scrollTop = 0
      return
    }
    const anchor = visible?.find(({ row, group }) => row.isConnected && row.dataset.group === group)
    if (!anchor) return
    const shift = anchor.row.getBoundingClientRect().top - anchor.top
    if (shift) this.pane.current.scrollTop += shift
  }
  render() {
    return h('section', { ref: this.pane, className: 'ag-center-list ag-workflow-tasks fx-scroll' }, this.props.children)
  }
}

export function WorkflowTasks({ data, error, shell, query }) {
  const [project, choose] = useState('*')
  const filter = project && data && !data.projects.some(p => p.id === project) ? '*' : project
  const text = query.trim().toLowerCase()
  const tasks = (data?.tasks ?? []).filter(task => (filter === '*' || task.project === filter) &&
    [task.title, task.projectName, task.workflowTitle, task.definitionId, task.runId, task.nodeId, task.taskKey,
      task.issue?.title, task.issue?.id].some(value => value?.toLowerCase().includes(text)))
  const sections = [
    ...Object.entries(promptLabels).map(([kind, label]) => [label, tasks.filter(t => promptKind(t.waiting) === kind)]),
    [t('处理中'), tasks.filter(t => t.status === 'running' && !t.waiting)],
    [t('排队中'), tasks.filter(t => t.status === 'queued')],
    [t('最近结束'), tasks.filter(t => !['queued', 'running'].includes(t.status))],
  ]
  return h(Fragment, null, h('style', null, css),
    h('nav', { className: 'ag-workflow-filters' },
      h('span', null, t('智能体任务') + ' · ' + tasks.length),
      h('div', { className: 'ag-project-filter' }, h(Dropdown, { label: t('筛选项目'),
        options: [['*', t('全部项目')], ['', t('未绑定项目')], ...(data?.projects ?? []).map(p => [p.id, p.name])],
        value: filter, onChange: choose }))),
    h(WorkflowViewport, { tasks: data?.tasks, filter, query }, h('div', null,
      !data ? !error && h('p', null, t('正在加载…')) :
      !tasks.length ? h('p', null, data.tasks.length ? t('没有匹配的任务') : t('暂无工作流任务')) :
      sections.flatMap(([title, items]) => items.length ? [
        h('h2', { key: title }, title + ' · ' + items.length),
        ...items.map(task => h(TaskRow, { key: task.turn, task, shell, controls: true })),
      ] : []))))
}

function IssueTasks({ issue, shell }) {
  useSyncExternalStore(t.subscribe, t.snapshot)
  const { data: tasks, error, retry } = useAgentRead('/tasks/issue', { body: issue })
  useAgentEvents(retry)
  return h('div', null, h('style', null, promptCss + css),
    error ? h('p', { role: 'alert' }, error) : !tasks ? h('p', null, t('正在读取任务…')) :
      !tasks.length ? h('p', null, t('此事项暂未关联智能体任务。')) :
        tasks.map(task => h(TaskRow, { key: task.turn, task, shell })))
}

export function mountIssueTasks(node, issue, shell) {
  const root = createRoot(node)
  root.render(h(IssueTasks, { issue, shell }))
  return () => root.unmount()
}
