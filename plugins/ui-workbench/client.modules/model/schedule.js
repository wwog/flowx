import { t } from '../locale.js'
export const weekdays = () => t.language === 'en' ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : [...'一二三四五六日']

// Cron steps restart at the next hour or day. Only offer evenly spaced intervals.
export const intervals = () => new Map([
  ['* * * * *', t('每分钟')],
  ...[2, 3, 4, 5, 6, 10, 12, 15, 20, 30].map(n => [`*/${n} * * * *`, t('每 {n} 分钟', { n })]),
  ['0 * * * *', t('每小时')],
  ...[2, 3, 4, 6, 8, 12].map(n => [`0 */${n} * * *`, t('每 {n} 小时', { n })]),
])

// Recognize only schedules the panel can represent without losing constraints.
export function parseSchedule(cron) {
  if (typeof cron !== 'string') return null
  const fields = cron.trim().split(/\s+/)
  if (fields.length === 6 && fields[0] === '0') fields.shift()
  if (fields.length !== 5) return null
  const interval = fields.join(' ')
  if (intervals().has(interval)) return { kind: 'interval', interval }

  const [minute, hour, day, month, week] = fields
  if (month !== '*' || !/^[0-5]?\d$/.test(minute) || !/^([01]?\d|2[0-3])$/.test(hour)) return null
  const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (day !== '*') {
    if (week !== '*' || !/^(L|[1-9]|[12]\d|3[01])$/.test(day)) return null
    return { kind: 'monthly', day, time }
  }
  if (week === '*') return { kind: 'daily', time }
  if (week === '1-5') return { kind: 'weekdays', time }
  if (!/^[0-7](,[0-7])*$/.test(week)) return null
  const days = [...new Set(week.split(',').map(d => Number(d) || 7))].sort()
  return { kind: 'weekly', days, time }
}

export function scheduleCron(schedule) {
  if (schedule.kind === 'interval') return schedule.interval
  const [hour, minute] = schedule.time.split(':').map(Number)
  const day = schedule.kind === 'monthly' ? schedule.day : '*'
  const week = schedule.kind === 'weekly' ? schedule.days.join(',') : schedule.kind === 'weekdays' ? '1-5' : '*'
  return `${minute} ${hour} ${day} * ${week}`
}

export function scheduleSummary(cron) {
  const schedule = parseSchedule(cron)
  if (!schedule) return `cron  ${cron}`
  const { kind, time, interval, days, day } = schedule
  if (kind === 'interval') return intervals().get(interval)
  if (kind === 'weekly') return t('周{days} {time}', { days: days.map(d => weekdays()[d - 1]).join(t.language === 'en' ? ', ' : '、'), time })
  if (kind === 'monthly') return t('每月{day} {time}', { day: day === 'L' ? t('最后一天') : t(' {day} 日', { day }), time })
  return `${kind === 'weekdays' ? t('周一至周五') : t('每天')} ${time}`
}
