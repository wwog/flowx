import { createElement as h, useRef, useState } from 'react'
import { api, button, icon, Menu, useAgentRead } from './ui.js'
import { t } from './locale.js'

function Remove({ submit, busy }) {
  const [confirm, set] = useState(false)
  return confirm ? h('div', null,
    button(t('取消'), () => set(false)),
    button(t('确认删除'), submit, undefined, { disabled: busy }))
    : button(t('删除'), () => set(true))
}

function Notes({ items, submit, busy }) {
  const [note, edit] = useState({})
  return h('section', null,
    h('form', { onSubmit: e => {
      e.preventDefault()
      submit({ operation: 'remember', key: note.key, value: note.value, revision: note.revision ?? null }, () => edit({}))
    } },
    h('input', { maxLength: 60, required: true, disabled: busy || !!note.revision, value: note.key ?? '',
      'aria-label': t('记忆名称'), placeholder: t('记忆名称'), onChange: e => edit({ ...note, key: e.target.value }) }),
    h('textarea', { maxLength: 4000, rows: 2, required: true, disabled: busy, value: note.value ?? '',
      'aria-label': t('记忆内容'), placeholder: t('只保存偏好和背景，请勿填写凭据'), onChange: e => edit({ ...note, value: e.target.value }) }),
    h('div', null, note.revision && button(t('取消'), () => edit({})),
      h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !note.key?.trim() || !note.value?.trim() }, t('保存')))),
    items.map(item => h('article', { key: item.key },
      h('strong', null, item.key), h('p', null, item.value),
      h('div', null, button(t('编辑'), () => edit(item), undefined, { disabled: busy }),
        h(Remove, { busy, submit: () => submit({ operation: 'forget', key: item.key, revision: item.revision },
          () => { if (note.key === item.key) edit({}) }) })))))
}

function Plans({ items, submit, busy, chats, disabled }) {
  const [times, set] = useState(['09:00', '18:00', '22:00', '08:00'])
  const [chat, select] = useState('')
  const [daily, repeat] = useState(true)
  const [time, change] = useState('09:00')
  const [text, edit] = useState('')
  const brief = chat === 'briefing'
  const pausedFlow = kind => disabled.includes('builtin:pa:' + (kind === 'dispatch' ? 'delegate' : 'briefing'))
  function create(e) {
    e.preventDefault()
    if (brief) return submit({ operation: 'schedule', kind: 'briefing', morning: times[0], evening: times[1],
      quiet: times[2] + '-' + times[3], timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
    const [hour, minute] = time.split(':')
    submit({ operation: 'schedule', kind: chat ? 'dispatch' : 'summary',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...daily ? { cron: Number(minute) + ' ' + Number(hour) + ' * * *' } : { at: new Date(time).toISOString() },
      ...chat ? { chat, text } : {} }, () => edit(''))
  }
  return h('section', null,
    h('form', { onSubmit: create },
      h('select', { value: chat, 'aria-label': t('委托目标'), disabled: busy, onChange: e => select(e.target.value) },
        h('option', { value: '' }, t('会话进展汇总')),
        h('option', { value: 'briefing' }, t('早晚简报')),
        chats.map(c => h('option', { key: c.id, value: c.id }, c.title))),
      pausedFlow(chat && !brief ? 'dispatch' : 'briefing') && h('small', null, t('内置工作流已停用，请在 Personal Agent 设置中开启。')),
      brief && h('div', { className: 'ag-hours' },
        [t('早报'), t('晚报'), t('免打扰开始'), t('免打扰结束')].map((label, i) =>
          h('label', { key: i }, label, h('input', { type: 'time', value: times[i], required: true,
            'aria-label': label, disabled: busy, onChange: e => set(times.map((v, j) => i === j ? e.target.value : v)) })))),
      chat && !brief && h('textarea', { value: text, disabled: busy, required: true, maxLength: 2000, 'aria-label': t('任务内容'),
        placeholder: t('任务内容'), onChange: e => edit(e.target.value) }),
      h('div', null,
        brief ? h('small', null, t('仅在进度有变化时发送')) : h('select', { 'aria-label': t('执行频率'), disabled: busy, value: daily ? 'daily' : 'once', onChange: e => {
          const daily = e.target.value === 'daily'
          repeat(daily)
          change(daily ? '09:00' : '')
        } }, h('option', { value: 'daily' }, t('每天')), h('option', { value: 'once' }, t('仅一次'))),
        !brief && h('input', { type: daily ? 'time' : 'datetime-local', value: time, required: true,
          'aria-label': t('执行时间'), disabled: busy, onChange: e => change(e.target.value) }),
        h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !brief && (!time || !!chat && !text.trim()) }, t('创建')))),
    items.map(item => {
      const apply = action => submit({ operation: 'scheduleControl', id: item.id, action })
      const paused = item.state === 'paused'
      const date = ms => new Date(ms).toLocaleString(t.tag, { timeZone: item.timezone })
      return h('article', { key: item.id },
        h('strong', null, item.kind === 'summary' ? t('会话进展汇总') : item.title),
        item.kind === 'briefing' && h('p', null, [item.morning, item.evening, t('免打扰') + ' ' + item.quiet].join(' · ')),
        item.text && h('p', null, item.text),
        h('small', null, [item.cron, item.timezone, paused || pausedFlow(item.kind) ? t('已暂停') : item.next ? t('下次执行') + ' ' + date(item.next) : t('已结束')].filter(Boolean).join(' · ')),
        item.last && h('details', null, h('summary', null, t('上次结果') + ' · ' + date(item.last)), h('p', null, item.result)),
        h('div', null, item.state !== 'done' && button(paused ? t('恢复') : t('暂停'), () => apply(paused ? 'resume' : 'pause'), undefined, { disabled: busy }),
          h(Remove, { busy, submit: () => apply('delete') })))
    }))
}

function Goals({ items, busy, submit, chats, disabled }) {
  const [chat, select] = useState('')
  const [title, change] = useState('')
  const [verify, check] = useState('')
  const request = useRef(null)
  return h('section', null,
    h('small', null, disabled.includes('builtin:pa:goal') ? t('内置工作流已停用，请在 Personal Agent 设置中开启。') :
      t('可直接告诉 PA 多步目标。暂停或取消仅停止后续步骤。')),
    h('form', { onSubmit: e => {
      e.preventDefault()
      const key = JSON.stringify([chat, title, verify])
      if (key !== request.current?.key) request.current = { key, id: crypto.getRandomValues(new Uint32Array(4)).join('-') }
      submit({ operation: 'goal', title, steps: [{ chat, text: title }], verify, requestId: request.current.id },
        () => { request.current = null; change(''); check('') })
    } },
    h('select', { value: chat, 'aria-label': t('委托目标'), required: true, disabled: busy, onChange: e => select(e.target.value) },
      h('option', { value: '' }, t('委托目标')),
      chats.map(c => h('option', { key: c.id, value: c.id }, c.title))),
    h('input', { required: true, maxLength: 120, value: title, disabled: busy, 'aria-label': t('目标'),
      placeholder: t('目标'), onChange: e => change(e.target.value) }),
    h('input', { required: true, maxLength: 800, value: verify, disabled: busy, 'aria-label': t('验收条件'),
      placeholder: t('验收条件'), onChange: e => check(e.target.value) }),
    h('div', null, h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !chat || !title.trim() || !verify.trim() }, t('创建')))),
    items.map(item => h(GoalRow, { key: item.id, item, busy, submit })))
}

export function GoalRow({ item, busy, submit, open }) {
  const [confirm, ask] = useState('')
  const [proof, edit] = useState(null)
  const labels = { ready: t('待推进'), running: t('执行中'), paused: t('已暂停'), blocked: t('待处理'),
    completed: t('已完成'), cancelled: t('已取消') }
  const apply = action => submit({ operation: 'goalControl', id: item.id, revision: item.revision, action,
    evidence: action === 'confirm' ? proof.value.trim() : undefined }, () => { ask(''); edit(null) })
  const command = (label, action) => button(label, () => apply(action), undefined, { disabled: busy })
  const active = ['ready', 'running'].includes(item.state)
  const ended = ['completed', 'cancelled'].includes(item.state)
  const stage = item.repair ? (item.repair.remaining ? t('重新规划') : t('定向修正')) + ' · ' +
    [item.repair.index, ...item.repair.remaining ?? []].map(i => i + 1).join(' → ')
    : item.phase === 'verify' ? t('独立验收') : item.phase === 'finalize' ? t('验收后操作') : ''
  return h('article', { className: 'ag-goal' },
    h('strong', null, item.title), open,
    h('small', null, [labels[item.state], item.position + '/' + item.steps.length, !ended && stage,
      item.attempts > 0 && t('修正次数') + ' ' + item.attempts + '/' + item.repairs].filter(Boolean).join(' · ')),
    item.notification && h('small', null, item.notification === 'remind' ? t('未能确认手机收到通知，请核对收件情况。') : t('手机通知待送达')),
    item.note && h('p', null, item.note),
    item.repair && item.note !== item.repair.feedback && h('p', null, item.repair.feedback),
    h('details', null, h('summary', null, t('步骤与验收')),
      item.steps.map((step, i) => h('p', { key: i }, [i + 1 + '. ' + step.title, step.text, step.evidence].filter(Boolean).join('\n'))),
      h('p', null, t('验收条件') + ' · ' + item.verify),
      item.approved > 0 && h('p', null, t('PA 已代批') + ' · ' + item.approved),
      item.checks > 0 && h('p', null, t('实际检查次数') + ' · ' + item.checks),
      item.verification && h('p', null, t('验收依据') + ' · ' + item.verification),
      item.finalize && h('p', null, t('验收后操作') + ' · ' + item.finalize)),
    item.uncertain && h('small', null, t('执行结果不确定，请先核对。确认已完成后不会重复执行这一步。')),
    proof?.revision === item.revision ? h('form', { onSubmit: e => {
      e.preventDefault()
      if (proof.value.trim() && !busy) apply('confirm')
    } },
      h('input', { required: true, maxLength: 600, value: proof.value, disabled: busy,
        'aria-label': t('核对依据'), placeholder: t('核对依据'), onChange: e => edit({ ...proof, value: e.target.value }) }),
      h('div', null, button(t('取消'), () => edit(null)),
        h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !proof.value.trim() }, t('确认此步已完成')))) :
    confirm === item.revision ? h('div', null,
      h('small', null, t('重新提交原始输入，可能重复执行已有操作。')),
      button(t('取消'), () => ask('')), command(t('确认重试'), 'retry')) :
      h('div', null, active && command(t('暂停'), 'pause'),
        item.state === 'paused' && command(t('恢复'), 'resume'),
        item.state === 'blocked' && item.uncertain && button(t('已核对结果'), () => edit({ revision: item.revision, value: '' })),
        item.state === 'blocked' && button(t('重试'), () => ask(item.revision)),
        !ended && command(t('取消目标'), 'cancel')))
}

function Panel({ home, version, chats }) {
  const [tab, select] = useState(0)
  const [busy, wait] = useState(false)
  const [problem, fail] = useState('')
  const path = '/chats/' + home.id + '/organizer'
  const { data, error, retry } = useAgentRead(path, { version })
  async function submit(body, done) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await api(path, body)
      done?.()
      await retry()
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  const targets = chats.filter(c => c.provider === home.provider && !c.workflowRun && c.available)
  return h('div', { className: 'ag-organizer-body' },
    h('nav', null, [t('任务汇总'), t('长期记忆'), t('定时委托'), t('持续目标')].map((label, index) =>
      button(label, () => { select(index); fail('') }, undefined, { key: index, 'aria-pressed': index === tab }))),
    (problem || error) && h('small', { role: 'alert' }, problem || error),
    !data ? !error && h('small', null, t('正在加载…')) :
      tab === 0 ? h('section', null, h('small', null, t('最近 30 项及全部未结束任务')), h('p', null, data.summary.text)) :
        tab === 1 ? h(Notes, { items: data.memories, busy, submit }) :
          tab === 2 ? h(Plans, { items: data.schedules, busy, submit, chats: targets, disabled: data.paused ?? [] }) :
            h(Goals, { items: data.goals ?? [], busy, submit, chats: targets, disabled: data.paused ?? [] }))
}

export function Organizer({ home, data }) {
  return h(Menu, { title: t('汇总、记忆与定时委托'), className: 'ag-organizer', closeOnSelect: false, trigger: icon('clock') },
    h(Panel, { home, version: data.cursor, chats: data.chats }))
}
