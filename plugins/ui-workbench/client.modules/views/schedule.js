import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { dropdown } from '@flowx/client-modules/dropdown'
import { intervals, parseSchedule, scheduleCron, weekdays } from '../model/schedule.js'

const frequencies = () => [
  ['interval', t('固定间隔')], ['daily', t('每天')], ['weekdays', t('工作日（周一至周五）')],
  ['weekly', t('每周')], ['monthly', t('每月')],
]
const monthDays = () => [['L', t('最后一天')], ...Array.from({ length: 31 }, (_, i) => [String(i + 1), t('{day} 日', { day: i + 1 })])]
let editorId = 0

function field(label, control) {
  return h('label', { class: 'fx-field' }, h('span', { class: 'fx-field-label', text: label }), control)
}

function select(label, choices, current, change) {
  return field(label, dropdown({
    label, value: current, onChange: change,
    options: Array.from(choices, ([value, text]) => [value, text, !value]),
  }))
}

function weekPicker(schedule, save) {
  const buttons = weekdays().map((name, i) => {
    const day = i + 1
    return h('button', {
      type: 'button', text: name, 'aria-label': t('周{name}', { name }),
      onClick() {
        const selected = schedule.days.includes(day)
        if (selected && schedule.days.length === 1) return
        schedule.days = selected ? schedule.days.filter(d => d !== day) : [...schedule.days, day].sort()
        update()
        save()
      },
    })
  })
  function update() {
    buttons.forEach((button, i) => {
      const selected = schedule.days.includes(i + 1)
      button.setAttribute('aria-pressed', String(selected))
      button.setAttribute('aria-disabled', String(selected && schedule.days.length === 1))
    })
  }
  update()
  return h('div', { class: 'fx-field' },
    h('span', { class: 'fx-field-label', text: t('执行日（至少选一天）') }),
    h('div', { class: 'fx-schedule-days', role: 'group', 'aria-label': t('执行日') }, buttons))
}

function renderPanel(input) {
  const parsed = parseSchedule(input.value)
  const schedule = { interval: '*/5 * * * *', time: '09:00', day: '1', days: [1], ...parsed }
  const details = h('div', { class: 'fx-schedule-details' })

  // Send both editing modes through the normal config field and autosave path.
  function save() {
    input.value = scheduleCron(schedule)
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  }

  function renderDetails() {
    details.replaceChildren()
    if (!schedule.kind) {
      if (input.value) details.append(h('div', { class: 'fx-inspector-note' },
        h('code', { text: input.value }), h('br'), t('选择频率将替换此表达式。')))
      return
    }
    if (schedule.kind === 'interval') {
      details.append(select(t('执行间隔'), intervals(), schedule.interval, value => {
        schedule.interval = value
        save()
      }))
      return
    }
    const time = field(t('执行时间'), h('input', {
      type: 'time', class: 'fx-input', 'aria-label': t('执行时间'), value: schedule.time, required: true,
      onChange({ target }) {
        if (!target.value) {
          target.value = schedule.time
          return
        }
        schedule.time = target.value
        save()
      },
    }))
    if (schedule.kind === 'weekly') details.append(weekPicker(schedule, save))
    if (schedule.kind === 'monthly') {
      const note = h('div', { class: 'fx-small fx-muted', text: t('没有该日期的月份将跳过。'), hidden: !(Number(schedule.day) > 28) })
      const day = select(t('执行日'), monthDays(), schedule.day, value => {
        schedule.day = value
        note.hidden = !(Number(value) > 28)
        save()
      })
      details.append(h('div', { class: 'fx-schedule-row' }, day, time), note)
    } else {
      details.append(time)
    }
  }

  const options = parsed ? frequencies() : [['', input.value ? t('自定义 Cron 表达式') : t('选择频率')], ...frequencies()]
  const frequency = select(t('触发频率'), options, schedule.kind || '', kind => {
    schedule.kind = kind
    renderDetails()
    save()
  })
  renderDetails()
  return [frequency, details]
}

export function scheduleField(value, description) {
  const id = `fx-schedule-${++editorId}`
  const input = h('input', {
    type: 'text', class: 'fx-input fx-mono', value: value ?? '', 'aria-label': t('Cron 表达式'),
    'data-config-key': 'cron', 'data-config-kind': 'string', placeholder: '0 9 * * 1-5',
  })
  const panels = [0, 1].map(i => h('div', {
    id: `${id}-panel-${i}`, class: 'fx-schedule-panel', role: 'tabpanel', 'aria-labelledby': `${id}-tab-${i}`,
  }))
  panels[1].append(input, h('div', { class: 'fx-small fx-muted', text: description }))
  const tabs = [t('面板选择'), t('Cron 表达式')].map((text, index) => h('button', {
    type: 'button', role: 'tab', id: `${id}-tab-${index}`, text, 'aria-controls': panels[index].id,
    onClick: () => activate(index),
    onKeyDown(event) {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index
      activate(next)
      tabs[next].focus()
    },
  }))
  function activate(index) {
    if (tabs[index].getAttribute('aria-selected') === 'true') return
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index))
      tab.tabIndex = i === index ? 0 : -1
      panels[i].hidden = i !== index
    })
    if (index === 0) panels[0].replaceChildren(...renderPanel(input))
  }
  activate(0)
  return h('div', { class: 'fx-field' },
    h('div', { class: 'fx-schedule-tabs', role: 'tablist', 'aria-label': t('定时设置') }, tabs), panels)
}
