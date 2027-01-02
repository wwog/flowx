import { createElement as h, useState } from 'react'
import { t } from './locale.js'
import { button, icon } from './ui.js'

export const personalNameLimit = 15
const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Count visible characters, including emoji and accented letters, without
// splitting a composed character at the limit.
export function limitPersonalName(value) {
  let count = 0
  for (const { index } of characters.segment(value)) {
    if (count++ === personalNameLimit) return value.slice(0, index)
  }
  return value
}

function displayName(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim()
  if (name.length > 256 || /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(name)) return ''
  return limitPersonalName(name).trimEnd()
}

// A display name belongs to the workbench, not to the channel used to find
// the shared conversation on restart. Storage serializes reads and writes.
export function personalProfile(ctx) {
  const key = 'personalName'
  const listeners = new Set()
  // Do not offer first-time naming while the saved preference is loading.
  let name
  function update(next) {
    if (next === name) return
    name = next
    for (const notify of listeners) notify()
  }
  async function read(changed) {
    if (changed && changed !== key) return
    let value
    try { value = await ctx.storage.get(key) }
    catch { return } // Keep the last known label until the next storage sync.
    update(displayName(value))
  }
  ctx.storage.onChange(read)
  read()
  return {
    snapshot: () => name,
    subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify) },
    async rename(value) {
      const next = displayName(value)
      if (value && !next) throw new Error(t('请换一个简短的单行名字。'))
      if (next) await ctx.storage.set(key, next)
      else await ctx.storage.delete(key)
      update(next)
    },
  }
}

// Shorter variants leave room for long names in the two-line mobile composer.
const prompts = [
  ['{name} 在呢，今天想一起做点什么？', '{name} 在呢。'],
  ['慢慢说，{name} 在听。', '{name} 在听。'],
  ['有个小想法？和 {name} 一起试试吧。', '{name} 陪你试试。'],
  ['今天有点忙？交给 {name} 一件事吧。', '{name} 来帮忙。'],
  ['哪怕只有个大概，也可以先和 {name} 聊聊。', '{name} 陪你想想。'],
  ['试试让 {name} 每天早上 9 点整理待办。', '{name} 帮你理一理。'],
]

export function randomPrompt(previous) {
  const choices = prompts.filter(pair => pair !== previous)
  return choices[Math.floor(Math.random() * choices.length)]
}

export function personalPrompt([full, short], name) {
  return t(name.length > 14 ? short : full, { name })
}

export function PersonalWelcome({ name, startNaming, draft, busy, choose }) {
  const [preview, show] = useState()
  const [replay, play] = useState(0)
  const examples = [
    ['plugin', t('创建插件'), t('帮我做一个图片压缩插件，能把一批图片压到每张 1 MB 以内。')],
    ['extend', t('扩展功能'), t('帮我在现有的报表页面加一个按钮，把筛选结果导出成 Excel。')],
    ['app', t('制作应用'), t('帮我做个记账应用，能快速记录开销，月底按类别汇总。')],
    ['tasks', t('汇总任务'), t('帮我汇总各项目的任务进展和待处理事项。')],
    ['chat', t('委托智能体'), t('请挑选合适的项目会话，必要时新建会话，帮我')],
  ]
  const disabled = busy || (!!draft.text && !draft.example)
  const active = !draft.text && !busy && preview
  return h('div', { className: 'ag-welcome' },
    h('span', { className: 'ag-avatar' },
      h('span', { key: replay, className: 'ag-mascot', 'aria-hidden': true }),
      button(t('重播问候动画'), () => play(n => n + 1), h('span', { 'aria-hidden': true }))),
    h('h1', null, t('你好，我是 {name}', { name })),
    h('div', { className: 'ag-welcome-hint' },
      h('span', { 'aria-hidden': !!active }, startNaming
        ? [button(t('给我起个名字'), startNaming, undefined, { key: 'name' }), t('，或直接告诉我想在 Flowx 里做什么。')]
        : t('想在 Flowx 里做什么？直接告诉我就好。')),
      examples.map(([id, , text]) => h('span', { key: id, 'aria-hidden': true, className: active === id ? 'visible' : '' },
        '“' + text + (id === 'chat' ? '…' : '') + '”'))),
    h('div', { className: 'ag-welcome-actions' },
      examples.map(([id, label, text]) => button(label, () => {
        show()
        choose(id, text)
      }, [icon(id, 15), label], {
        key: id, disabled, 'data-example': id, 'data-tooltip': undefined,
        'aria-description': text, 'aria-pressed': draft.example === id,
        onPointerEnter: e => { if (e.pointerType !== 'touch') show(id) },
        onPointerLeave: () => show(), onFocus: () => show(id), onBlur: () => show(),
      }))))
}
