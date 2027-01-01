import type { Approve, SessionOptions } from '@flowx/discovery'
import { safeText } from '@flowx/discovery/privacy'
import { briefingPlan, content, invalid, timing, nextTime, type Plan } from './organizer.ts'
import { goalTarget, visibleGoal, type Goal, type GoalPlan } from './goals.ts'
import { pageKey } from './wiki.ts'
import { channelDetailLimit } from './channel-dialog.ts'
import { digest } from './dispatches.ts'
import { HttpError } from '@flowx/server'
import type { AgentPolicy, AgentProvider, TurnSink } from './provider.ts'
import type { agentStore, Chat, TurnInput } from './store.ts'
import { waitingFor, type Active } from './turns.ts'
import type { DispatchReport, DispatchSource } from './dispatches.ts'
import type { Destination } from './watches.ts'

interface Runtime {
  store: ReturnType<typeof agentStore>
  active: Map<string, Active>
  syncing: Map<string, Promise<unknown>>
  agent: AgentProvider
  liveReport(report: DispatchReport): DispatchReport
  changed(home: Chat): void
  message?: string
  ask?: TurnSink['ask']
  pausedWorkflows: string[]
  memoryMode: 'manual' | 'local' | 'auto'
  memoryAttempt?(): void
  updated(schedule: boolean): void
  goalChanged(goal: Goal): void
  create(project: string, mode: string, text: string, source: DispatchSource): unknown
  launch(target: Chat, input: TurnInput, source: DispatchSource): Promise<unknown>
  track(job: Active, source: DispatchSource): void
}

function expired(): never {
  throw new HttpError(409, 'EXPIRED', '目标会话已变化，请重新确认')
}

const titles = new Map([['stop', '停止任务'], ['steer', '追加指令'], ['retry', '重试任务'], ['continue', '继续执行']])

// The UI and the Personal Agent tool share the same eligibility and stale-turn checks.
// No callback accepts an owner, permission mode or delivery route from the client/model.
export function personalActions(home: Chat, policy: AgentPolicy, destination: Destination, runtime: Runtime):
  NonNullable<SessionOptions['personal']> {
  const { store, active, syncing, agent } = runtime
  const counts = { running: 0, queued: 0, approval: 0, input: 0, asyncInput: 0, stalled: 0 }
  for (const job of active.values()) {
    if (job.entry.channel || job.entry.owner !== home.owner || job.entry.provider !== home.provider) continue
    const state = waitingFor(job) ?? (job.stalled ? 'stalled' : job.turn.status === 'queued' ? 'queued' : 'running')
    counts[state]++
  }
  function list(target?: string) {
    const projects = new Map(store.projects().map(p => [p.id, p.name]))
    const questions = store.questionChats()
    const watched = new Set(store.watches.list(home.id).map(w => w.scope + ':' + w.target))
    return store.chats(false, undefined, undefined, home, target).map(row => {
      const job = active.get(row.id)
      const waiting = waitingFor(job) ?? (questions.has(row.id) ? 'asyncInput' : undefined)
      const mode = agent.modes.find(m => m.id === row.mode)
      const status = String(waiting ?? (job?.stalled ? 'stalled' : job?.turn.status) ?? row.lastStatus ?? 'idle')
      const ordinary = !row.workflowRun && !job?.origin
      const allowed = ordinary && !!mode && !syncing.has(row.id) &&
        (!mode.confirmation || policy === 'full-access' && mode.policy === 'full-access')
      const dispatchable = allowed && !waiting && !job
      const controls: string[] = []
      if (allowed && job && !job.controller.signal.aborted) {
        controls.push('stop')
        if (job.steer && !waiting) controls.push('steer')
      }
      if (dispatchable && row.lastTurn && !row.managed) {
        if (status === 'failed' || status === 'interrupted') controls.push('retry')
        controls.push('continue')
      }
      return { chat: row.id, turn: job?.turn.id ?? row.lastTurn, title: safeText(row.title),
        project: safeText(projects.get(row.project) ?? '未绑定项目'), projectId: row.project,
        status, unread: !!row.unreadTurn, updated: row.updated, dispatchable, controls, watchable: ordinary,
        watched: ordinary && (watched.has('chat:' + row.id) || watched.has('project:' + row.project)) }
    })
  }
  function inspect(id: string) {
    const row = list(id)[0]
    const entry = row && store.chat(id)
    if (!row || !entry || !row.watchable || entry.worktreeTurn || !store.ordinary(id)) invalid('请选择可用的普通会话')
    return { row, entry, job: active.get(id) }
  }
  function worker(project: string, title: string) {
    const name = title.trim()
    if (!name || name.length > 48 || /[\r\n\0]/.test(name) || safeText(name) !== name) invalid('请使用简短且不含敏感信息的会话名')
    const target = project && store.projects(project)[0]
    if (!target) invalid('请选择可见项目')
    const mode = agent.modes.find(m => m.policy === 'ask' && !m.confirmation)
      ?? agent.modes.find(m => m.policy === 'auto' && !m.confirmation)
    if (!mode) invalid('当前智能体没有可用的普通权限模式')
    return { name, target, mode }
  }
  async function perform(id: string, expected: string | undefined, action: string, text: string | undefined,
    approve: Approve, signal: AbortSignal) {
    const dispatch = action === 'dispatch' && expected === undefined
    const title = dispatch ? '调度 Agent 会话' : titles.get(action)
    if (!title) invalid('不支持此任务操作')
    if (text !== undefined && (!text.trim() || text.length > 200000 || action === 'stop' || action === 'retry')) {
      invalid('请检查任务文字和长度')
    }
    if ((dispatch || action === 'steer') && !text) invalid('请输入任务内容')
    const { row, entry, job } = inspect(id)
    if (!dispatch && expected !== row.turn) expired()
    function allowed(target: typeof row) {
      return dispatch ? target.dispatchable : target.controls.includes(action)
    }
    if (!allowed(row)) invalid('当前会话状态或权限不支持此操作')
    const retry = action === 'retry' ? store.editInput(id, row.turn!).input : undefined
    const detail = [row.project + ' · ' + row.title + '（' + entry.mode + '）',
      retry && '将重新提交本轮原始输入，可能重复已执行的操作。', text && safeText(text)].filter(Boolean).join('\n')
    await approve(title, detail, detail)
    signal.throwIfAborted()
    const next = inspect(id)
    if (!allowed(next.row) || next.row.turn !== row.turn || next.row.title !== row.title || next.row.project !== row.project ||
        next.entry.mode !== entry.mode || next.entry.session !== entry.session || next.job !== job) expired()
    const source = { ...destination, title: row.title, project: row.project }
    if (job) {
      if (action === 'stop') {
        job.controller.abort()
        return { chat: id, turn: row.turn, status: 'stopping' }
      }
      await job.steer!({ text: text!, images: [] })
      if (active.get(id) === job && !job.delegation) runtime.track(job, source)
      return { chat: id, turn: row.turn, status: 'steered' }
    }
    return runtime.launch(next.entry, retry ?? { text: text ?? '请继续上次任务，先核对已有进展，避免重复执行已完成的操作。', images: [] }, source)
  }
  return {
    list,
    summary(scope) {
      return scope === 'sessions' ? digest(list(), true) : digest(store.dispatches.recent(home.id).map(runtime.liveReport))
    },
    async organize(action, args, approve, signal) {
      const db = store.organizer
      const chat = home.id
      function page<T>(items: T[]) {
        const start = args.offset ?? 0
        if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) invalid('无效的分页位置')
        return { items: items.slice(start, start + 10), total: items.length,
          nextOffset: items.length > start + 10 ? start + 10 : undefined }
      }
      const confirm = async (title: string, detail: string, channelDetail = detail) => {
        await approve(title, detail, channelDetail)
        signal.throwIfAborted()
      }
      if (action === 'memories') {
        const query = args.query === undefined ? '' : content(args.query, 80).toLowerCase()
        const pages = store.wiki.wiki(chat).entries
        if (args.key !== undefined) {
          const page = pages.find(page => page.key === pageKey(args.key))
          if (!page) invalid('找不到这篇主题页')
          return page
        }
        const items = pages.filter(m => (m.key + ' ' + m.value).toLowerCase().includes(query))
        const result = page(items)
        return { ...result, items: result.items.map(p => ({ ...p, value: p.value.slice(0, 180) })) }
      }
      if (!destination.source && (action === 'restoreMemory' || action === 'resolveMemory')) {
        const key = pageKey(args.key)
        const current = store.wiki.wiki(chat).byKey.get(key)
        if (!current || args.revision !== current.revision) expired()
        if (action === 'resolveMemory' && typeof args.accept !== 'boolean') invalid('请确认是否采用新内容')
        const revision = action === 'restoreMemory'
          ? store.wiki.restore(chat, key, content(args.version, 64))
          : store.wiki.resolve(chat, key, content(args.id, 64), args.accept === true)
        runtime.updated(false)
        return { key, revision }
      }
      if (action === 'remember' || action === 'forget') {
        runtime.memoryAttempt?.()
        const key = pageKey(args.key)
        const value = action === 'remember' ? content(args.value, 4000) : undefined
        const find = () => store.wiki.wiki(chat).byKey.get(key)
        const before = find()
        if (args.revision !== undefined && args.revision !== (before?.revision ?? null)) expired()
        if (!before && !value) invalid('找不到这篇主题页')
        if (before?.value === value) return { key, saved: true, unchanged: true }
        if (destination.source && before && value && !args.revision) invalid('请先读取主题页，合并已有内容并提供 revision')
        const message = runtime.message?.trim()
        const excerpt = destination.source && value ? content(args.evidence ?? message, 800) : value ?? ''
        if (destination.source && value && !message?.includes(excerpt)) invalid('来源必须摘自当前用户消息')
        const detail = [key, before && '原文\n' + before.value, value && '更新为\n' + value,
          value && destination.source && '依据\n' + excerpt].filter(Boolean).join('\n')
        await confirm(value ? '保存长期记忆' : '删除长期记忆', detail)
        if (find()?.revision !== before?.revision) expired()
        const revision = store.wiki.save(chat, key, value, destination.source, excerpt)
        runtime.updated(false)
        return { key, saved: !!value, revision }
      }
      const goals = store.goals
      if (action === 'goals') return page(goals.list(chat).map(visibleGoal))
      if (action === 'goal') {
        const { steps } = args
        if (!Array.isArray(steps) || !steps.length || steps.length > 8) invalid('请安排 1 到 8 个顺序步骤')
        const repairs = args.repairs === undefined ? 1 : args.repairs
        if (typeof repairs !== 'number' || !Number.isInteger(repairs) || repairs < 0 || repairs > 2) invalid('修正次数限 0 到 2 次')
        const key = args.requestId === undefined ? undefined : content(args.requestId, 100)
        function plan(): GoalPlan {
          const planned: GoalPlan['steps'] = []
          for (const step of steps as unknown[]) {
            if (!step || typeof step !== 'object' || !('text' in step)) invalid('请指定执行会话和步骤内容')
            const text = content(step.text, 1600)
            const fields = Object.keys(step).length
            if (fields === 1) {
              const previous = planned.at(-1)
              if (!previous) invalid('第一步需要指定会话或项目')
              planned.push({ ...previous, text })
            } else if ('chat' in step) {
              if (typeof step.chat !== 'string' || fields !== 2) invalid('请只指定一个执行会话')
              const { row, entry } = inspect(step.chat)
              const mode = agent.modes.find(m => m.id === entry.mode)
              if (!mode || mode.confirmation || mode.policy === 'full-access') invalid('请为目标选择常规权限的普通会话')
              planned.push({ chat: row.chat, project: row.projectId, title: row.project + ' · ' + row.title, mode: entry.mode, text })
            } else {
              if (!('project' in step) || typeof step.project !== 'string' || !('title' in step) ||
                  typeof step.title !== 'string' || fields !== 3) invalid('请指定项目和新会话名称')
              const { name, target, mode } = worker(step.project, step.title)
              planned.push({ chat: '', name, project: target.id, title: safeText(target.name) + ' · ' + name, mode: mode.id, text })
            }
          }
          return { title: content(args.title, 120), verify: content(args.verify, 800), repairs: Number(repairs),
            finalize: args.finalize === undefined ? undefined : content(args.finalize, 1600),
            model: home.model, effort: home.effort, steps: planned }
        }
        const value = plan()
        const previous = goals.existing(destination, value, key)
        if (previous) return visibleGoal(previous)
        const tasks = value.steps.map((s, i) => (i + 1) + '. ' + (s.name ? '按需新建 · ' : '') +
          s.title + '（' + s.mode + '）\n' + s.text)
        const verify = '末步项目内独立只读验收 · ' + value.verify
        const repairsNote = '仅在原步骤内修正或重新规划，最多 ' + repairs + ' 轮。步骤之间传递简短结果。'
        const finalize = value.finalize && '通过后由末步会话执行 · ' + value.finalize
        const detail = [value.title, ...tasks, verify, repairsNote, finalize].filter(Boolean).join('\n')
        // A long first step must not push a later commit or publish out of the mobile prompt.
        const mobile = detail.length <= channelDetailLimit ? detail :
          [value.title, finalize, verify, repairsNote, ...tasks].filter(Boolean).join('\n')
        await confirm('创建持续目标', detail, mobile)
        if (JSON.stringify(value) !== JSON.stringify(plan())) expired()
        const existing = goals.existing(destination, value, key)
        if (existing) return visibleGoal(existing)
        const goal = goals.create(destination, value, key)
        runtime.goalChanged(goal)
        return visibleGoal(goal)
      }
      if (action === 'goalControl') {
        const row = typeof args.id === 'string' && goals.get(args.id)
        if (!row || row.chat !== chat) invalid('找不到目标')
        if (row.revision !== args.revision) expired()
        const label = args.action === 'pause' ? '暂停' : args.action === 'resume' ? '恢复'
          : args.action === 'retry' ? '重试' : args.action === 'cancel' ? '取消' : args.action === 'confirm' ? '确认已完成' : ''
        if (!label) invalid('不支持此目标操作')
        const evidence = args.action === 'confirm' ? content(args.evidence, 600) : undefined
        if (evidence && destination.source && !runtime.message?.includes(evidence)) invalid('请引用本次用户核对结果的原文')
        const step = goalTarget(row)
        const task = row.phase === 'verify' ? row.verify : row.phase === 'finalize' ? row.finalize : step.text
        const title = label + '持续目标'
        const warning = evidence ? '采纳核对结果，不再执行此步骤。' : args.action === 'retry' ? '将重新提交当前步骤，可能重复已有操作。'
          : '暂停和取消仅影响后续步骤。'
        const detail = [row.title, warning, evidence, step.title, task, row.repair?.feedback].filter(Boolean).join('\n')
        // An uncertain write needs a human decision even if PA normally auto-approves actions.
        if (destination.source && row.uncertain && (evidence || args.action === 'retry')) {
          const answer = await runtime.ask?.({ kind: 'permissions', manual: true, title, detail, channelDetail: detail }, signal)
          signal.throwIfAborted()
          if (!answer?.accept) invalid('未确认本次操作')
        } else await confirm(title, detail)
        const result = goals.control(row, String(args.action), evidence)
        runtime.goalChanged(result)
        return visibleGoal(result)
      }
      if (action === 'schedules') return page(db.schedules(chat))
      if (action === 'schedule') {
        function resolve(): Plan {
          if (args.kind === 'briefing') return briefingPlan(args)
          const when = timing(args)
          if (args.kind === 'summary') {
            if (args.chat !== undefined || args.text !== undefined) invalid('汇总无需指定会话或指令')
            return { ...when, kind: 'summary', title: '会话进展汇总' }
          }
          if (args.kind !== 'dispatch' || typeof args.chat !== 'string') invalid('请选择定时委托类型和会话')
          const { row, entry } = inspect(args.chat)
          const mode = agent.modes.find(m => m.id === entry.mode)
          if (!mode || mode.confirmation || mode.policy === 'full-access') invalid('请先为目标会话选择常规权限')
          return { ...when, kind: 'dispatch', target: row.chat, project: row.projectId, mode: entry.mode,
            title: row.project + ' · ' + row.title, text: content(args.text, 2000) }
        }
        const plan = resolve()
        const next = nextTime(plan)
        const detail = [plan.title, plan.kind === 'briefing' &&
          '每天 ' + plan.morning + '、' + plan.evening + '，免打扰 ' + plan.quiet + '，仅在有变化时发送', plan.mode, plan.text, plan.cron, plan.timezone,
          '下次执行 ' + new Date(next).toLocaleString('zh-CN', { timeZone: plan.timezone })].filter(Boolean).join('\n')
        await confirm('创建定时委托', detail)
        if (JSON.stringify(plan) !== JSON.stringify(resolve())) expired()
        const result = db.add(destination, plan)
        runtime.updated(true)
        return result
      }
      if (action === 'scheduleControl') {
        const find = () => db.schedules(chat).find(item => item.id === args.id)
        const row = find()
        const label = args.action === 'pause' ? '暂停' : args.action === 'resume' ? '恢复' : args.action === 'delete' ? '删除' : ''
        if (!row || !label) invalid('请检查定时委托和操作')
        await confirm(label + '定时委托', [row.title, row.text, row.cron ?? row.at ?? [row.morning, row.evening, row.quiet].join(' '), row.timezone].filter(Boolean).join('\n'))
        if (JSON.stringify(row) !== JSON.stringify(find())) expired()
        const result = db.control(chat, row.id, String(args.action))
        runtime.updated(true)
        return result
      }
      invalid('不支持此操作')
    },
    memoryMode: runtime.memoryMode,
    overview: { ...counts, ...store.attention(home), watches: store.watches.list(home.id).length,
      pausedWorkflows: runtime.pausedWorkflows.length ? runtime.pausedWorkflows : undefined },
    reports(offset) {
      const rows = store.dispatches.list(home.id, offset)
      return { items: rows.slice(0, 10).map(row => {
        const { target: chat, title, project, status, turn, current, summary, updated, watch } = runtime.liveReport(row)
        return { chat, title, project, status, turn, current, summary, updated, watched: !!watch }
      }), nextOffset: rows.length > 10 ? offset + 10 : undefined }
    },
    watches() {
      return { items: store.watches.list(home.id).map(({ scope, target, title }) => ({ scope, target, title })),
        projects: store.projects().map(p => ({ project: p.id, title: safeText(p.name) })) }
    },
    async watch(scope, target, enabled, approve, signal) {
      const existing = () => store.watches.list(home.id).find(w => w.scope === scope && w.target === target)
      const before = existing()
      function name() {
        if (scope === 'chat') return inspect(target).row.title
        const project = store.projects(target)[0]
        if (!project) invalid('请选择可见项目')
        return safeText(project.name)
      }
      const title = enabled ? name() : before?.title
      if (enabled !== !!before) {
        const detail = (scope === 'project' ? '项目及后续新增的普通会话' : '会话') + ' · ' + title +
          (enabled ? '\n持续接收审批、提问、无进展提醒和任务结果。' : '\n停止提醒，保留正在运行的任务。')
        await approve(enabled ? '关注 Agent 动态' : '取消关注 Agent 动态', detail, detail)
        signal.throwIfAborted()
        if (existing() !== before || enabled && name() !== title) expired()
        if (before) store.watches.remove(before)
        else store.watches.add(home, destination, scope, target, title!)
        runtime.changed(home)
      }
      return { scope, target, enabled, title }
    },
    projects: () => store.projects().map(p => ({ project: p.id, title: safeText(p.name), current: p.id === home.project })),
    async create(project, title, text, approve, signal) {
      const { name, target, mode } = worker(project, title)
      const label = safeText(target.name)
      const detail = [label + ' · ' + name + '（' + agent.name + ' / ' + mode.name + '）', safeText(text)].join('\n')
      await approve('新建并调度 Agent 会话', detail, detail)
      signal.throwIfAborted()
      const current = store.projects(project)[0]
      if (!current || current.cwd !== target.cwd || current.name !== target.name) expired()
      return runtime.create(project, mode.id, text, { ...destination, title: name, project: label })
    },
    dispatch: (id, text, approve, signal) => perform(id, undefined, 'dispatch', text, approve, signal),
    control: perform,
  }
}
