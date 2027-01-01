import { randomUUID } from 'node:crypto'
import { Cron } from 'croner'
import { hidden, safeText } from '@flowx/discovery/privacy'
import { HttpError } from '@flowx/server'
import type { FlowxDatabase } from '@flowx/sqlite'
import type { Destination } from './watches.ts'

export function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_AGENT_INPUT', message)
}

export function content(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0')) invalid('请检查文字内容和长度')
  if (safeText(value) !== value || value.includes(hidden) ||
      /密码|私钥|密钥|口令|验证码|令牌|\b(?:password|passwd|authorization|cookie|secret|token|api[-_ ]?key|credential|private[-_ ]?key)\b/i.test(value)) {
    invalid('请勿在长期记忆或定时委托中保存凭据')
  }
  return value.trim()
}

export interface Timing {
  cron?: string
  at?: string
  timezone: string
}

export interface Plan extends Timing {
  kind: 'summary' | 'dispatch' | 'briefing'
  morning?: string
  evening?: string
  quiet?: string
  title: string
  target?: string
  project?: string
  mode?: string
  text?: string
}

export interface Schedule {
  id: string
  chat: string
  plan: Plan
  routes: string[]
  local: boolean
  state: 'enabled' | 'paused' | 'done'
  next: number | null
  last: number | null
  result: string
}

export function timing(args: Record<string, unknown>): Timing {
  if ((args.at === undefined) === (args.cron === undefined)) invalid('请选择具体时间或重复规则')
  const timezone = args.timezone === undefined ? Intl.DateTimeFormat().resolvedOptions().timeZone : content(args.timezone, 80)
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }) } catch { invalid('请检查时区') }
  if (args.at !== undefined) {
    const at = content(args.at, 48)
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(at) ||
        !Number.isFinite(Date.parse(at)) || new Date(at.slice(0, 10)).toISOString().slice(0, 10) !== at.slice(0, 10)) {
      invalid('请使用带时区的 ISO 时间')
    }
    return { timezone, at }
  }
  const cron = content(args.cron, 128)
  if (cron.split(/\s+/).length !== 5 || !/^[\d*?,/ A-Za-z-]+$/.test(cron)) invalid('请使用五段 cron 规则')
  return { timezone, cron }
}

function clockTime(value: unknown) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid('请使用 24 小时制时间')
  return value
}

export function briefingPlan(args: Record<string, unknown>): Plan {
  if (args.cron !== undefined || args.at !== undefined || args.chat !== undefined || args.text !== undefined) {
    invalid('早晚简报只需设置时间、时区和免打扰时段')
  }
  const morning = clockTime(args.morning ?? '09:00')
  const evening = clockTime(args.evening ?? '18:00')
  if (morning >= evening) invalid('早报应早于晚报')
  const quiet = content(args.quiet ?? '22:00-08:00', 11)
  const times = quiet.split('-').map(clockTime)
  if (times.length !== 2) invalid('请设置免打扰时段')
  const { timezone } = timing({ cron: '0 0 * * *', timezone: args.timezone })
  return { kind: 'briefing', title: '早晚简报', morning, evening, quiet, timezone }
}

function inQuiet(time: string, start: string, end: string) {
  return start > end ? time >= start || time < end : time >= start && time < end
}

export function nextTime(plan: Timing & Partial<Plan>, now = Date.now()): number {
  if (plan.kind === 'briefing') {
    const [start, end] = plan.quiet!.split('-')
    const daily = [plan.morning!, plan.evening!].map(time => {
      // Move quiet deliveries to the first local minute after quiet hours.
      // Calculate in the configured zone so DST and midnight are respected.
      const [h, m] = (inQuiet(time, start, end) ? end : time).split(':')
      return nextTime({ cron: Number(m) + ' ' + Number(h) + ' * * *', timezone: plan.timezone }, now)
    })
    return Math.min(...daily)
  }
  if (plan.at) {
    const at = Date.parse(plan.at)
    if (at <= now) invalid('请指定未来时间')
    return at
  }
  try {
    const cron = new Cron(plan.cron!, { paused: true, timezone: plan.timezone })
    const next = cron.nextRun(new Date(now))
    if (next && next.getTime() > now) return next.getTime()
  } catch { /* invalid calendar expression */ }
  invalid('定时规则无效或没有下一次执行时间')
}

export function organizerStore(db: FlowxDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_schedules (
    id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES agent_channels(chat), plan TEXT NOT NULL,
    routes TEXT NOT NULL, local INTEGER NOT NULL, state TEXT NOT NULL, next INTEGER, last INTEGER, result TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS agent_briefings (
    schedule TEXT PRIMARY KEY REFERENCES agent_schedules(id) ON DELETE CASCADE, snapshot TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_schedule_home ON agent_schedules(chat);
  CREATE INDEX IF NOT EXISTS agent_schedule_due ON agent_schedules(next) WHERE next IS NOT NULL;`)
  function schedules(chat: string) {
    return db.prepare('SELECT id,state,next,last,result,plan FROM agent_schedules WHERE chat=? ORDER BY rowid DESC')
      .all(chat).map(({ id, state, next, last, result, plan }) =>
        ({ id: String(id), state, next, last, result, ...JSON.parse(String(plan)) as Plan }))
  }
  const first = db.prepare(`SELECT * FROM agent_schedules WHERE next IS NOT NULL
    AND CASE json_extract(plan,'$.kind') WHEN 'dispatch' THEN ? ELSE ? END ORDER BY next LIMIT 1`)
  return {
    schedules,
    changes(id: string, items: { id: string; stamp: string; title: string; project: string; status: string }[]) {
      const old = db.prepare('SELECT snapshot FROM agent_briefings WHERE schedule=?').get(id)
      const before = new Map<string, string>(old ? JSON.parse(String(old.snapshot)) : [])
      const changed = items.filter(item => before.get(item.id) !== item.stamp)
      if (changed.length || before.size !== items.length) {
        db.prepare('INSERT OR REPLACE INTO agent_briefings(schedule,snapshot) VALUES (?,?)')
          .run(id, JSON.stringify(items.map(item => [item.id, item.stamp])))
      }
      return changed
    },
    add({ chat, routes, local }: Destination, plan: Plan) {
      const id = randomUUID()
      const next = nextTime(plan)
      if (schedules(chat).length >= 48) invalid('最多保留 48 条定时委托，请先清理')
      db.prepare("INSERT INTO agent_schedules(id,chat,plan,routes,local,state,next) VALUES (?,?,?,?,?,'enabled',?)")
        .run(id, chat, JSON.stringify(plan), JSON.stringify(routes), Number(local), next)
      return { id, ...plan, next, state: 'enabled' }
    },
    control(chat: string, id: string, action: string) {
      const row = schedules(chat).find(s => s.id === id)
      if (!row) invalid('定时委托不存在')
      if (action === 'delete') db.prepare('DELETE FROM agent_schedules WHERE id=?').run(id)
      else {
        if (!(action === 'pause' && row.state === 'enabled' || action === 'resume' && row.state === 'paused')) invalid('请检查委托状态')
        const next = action === 'resume' ? nextTime(row) : null
        db.prepare('UPDATE agent_schedules SET state=?,next=? WHERE id=?').run(next ? 'enabled' : 'paused', next, id)
      }
      return { id, action }
    },
    earliest(delegate = true, briefing = true): Schedule | undefined {
      if (!delegate && !briefing) return
      const row = first.get(Number(delegate), Number(briefing))
      if (row) return { ...row, local: !!row.local, routes: JSON.parse(String(row.routes)), plan: JSON.parse(String(row.plan)) } as Schedule
    },
    skipPaused(key: 'briefing' | 'delegate', now: number) {
      for (;;) {
        const row = this.earliest(key === 'delegate', key === 'briefing')
        if (!row || row.next! > now || !this.claim(row, now)) return
        this.record(row.id, now, '工作流停用期间未执行，不补跑')
      }
    },
    claim(row: Schedule, now: number) {
      let next: number | null = null
      if (row.plan.cron || row.plan.kind === 'briefing') {
        try { next = nextTime(row.plan, now) } catch { /* no further occurrences */ }
      }
      // A crash after claiming cannot submit the same external operation twice.
      return db.prepare("UPDATE agent_schedules SET next=?,state=?,last=?,result=? WHERE id=? AND next=? AND state='enabled'")
        .run(next, next ? 'enabled' : 'done', now, '执行状态未知，请检查任务记录', row.id, row.next).changes
    },
    record(id: string, last: number, result: string) {
      db.prepare('UPDATE agent_schedules SET result=? WHERE id=? AND last=?').run(result, id, last)
    },
  }
}

// All homes share one wakeup. No timer when empty, no catch-up loop after sleep.
export interface DeadlineClock {
  at(deadline: number, wake: () => void): () => void
}

export function scheduleClock(store: ReturnType<typeof organizerStore>, signal: AbortSignal,
  execute: (row: Schedule) => string | Promise<string>, changed: () => void,
  enabled: (key: 'briefing' | 'delegate') => boolean = () => true, clock?: () => DeadlineClock | undefined) {
  let cancel: (() => void) | undefined
  const earliest = () => store.earliest(enabled('delegate'), enabled('briefing'))
  function arm() {
    cancel?.()
    if (signal.aborted) return
    const row = earliest()
    if (!row) return
    const scheduler = clock?.()
    if (scheduler) cancel = scheduler.at(row.next!, tick)
    else {
      const timer = setTimeout(tick, Math.min(2_147_483_647, Math.max(1, row.next! - Date.now())))
      timer.unref()
      cancel = () => clearTimeout(timer)
    }
  }
  function tick() {
    if (signal.aborted) return
    const row = earliest()
    const now = Date.now()
    if (row && row.next! <= now && store.claim(row, now)) {
      const finish = (result: string) => {
        if (signal.aborted) return
        store.record(row.id, now, result)
        changed()
      }
      const skip = () => finish('已跳过，来源或目标会话不可用')
      if (now - row.next! >= 60_000) finish('已错过执行时间，未补跑')
      else {
        try {
          const result = execute(row)
          if (typeof result === 'string') finish(result)
          else void result.then(finish, skip)
        } catch { skip() }
      }
    }
    arm()
  }
  signal.addEventListener('abort', () => cancel?.(), { once: true })
  return arm
}
