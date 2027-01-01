import { t } from './locale.js'
import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { button, icon, Menu } from './ui.js'

const levels = { get none() { return t('无') }, get minimal() { return t('最小') }, get low() { return t('低') }, get medium() { return t('中') }, get high() { return t('高') }, get xhigh() { return t('极高') }, get max() { return t('最高') }, get ultra() { return t('超高') }, get persistent() { return t('持续') } }
const label = value => levels[value] || value
const name = model => model.name.replace(/^GPT-([0-9.]+)-/, 'GPT-$1 ')
const advanced = value => ['max', 'ultra', 'persistent'].includes(value)

function EffortSlider({ steps, effort, speed, change }) {
  const [drag, setDrag] = useState(null)
  const pointer = useRef(null)
  const last = steps.length - 1
  const index = Math.max(0, steps.indexOf(effort))
  const position = drag ?? index
  function select(value) {
    const next = steps[Math.min(last, Math.max(0, Math.round(value)))]
    if (next !== effort) change({ effort: next })
  }
  function keydown(e) {
    const keys = { Home: 0, End: last, ArrowLeft: index - 1, ArrowDown: index - 1,
      ArrowRight: index + 1, ArrowUp: index + 1, PageDown: index - 1, PageUp: index + 1 }
    if (!Object.hasOwn(keys, e.key)) return
    e.preventDefault()
    settle()
    select(keys[e.key])
  }
  function move(e) {
    const grip = pointer.current
    if (!grip || grip.id !== e.pointerId) return
    const value = Math.max(0, Math.min(last, (e.clientX - grip.start) * last / grip.width))
    setDrag(value)
    select(value)
  }
  function settle(e) {
    if (e?.pointerId != null && pointer.current?.id !== e.pointerId) return
    pointer.current = null
    setDrag(null)
  }
  return h('div', { className: 'ag-effort' + (drag === null ? '' : ' dragging'), style: { '--level': position / last } },
    h('span', { className: 'ag-effort-fill', 'aria-hidden': true, 'data-speed': speed }),
    h('div', { 'aria-hidden': true }, steps.map((v, i) => h('i', { key: v, className: i < position ? 'lit' : '' }))),
    h('input', { type: 'range', min: 0, max: last, step: 'any', value: position,
      'aria-label': t('推理强度'), 'aria-valuetext': label(steps[index]), onKeyDown: keydown,
      onPointerDown: e => {
        if (e.button !== 0 || pointer.current) return
        const input = e.currentTarget
        const { left, width, height } = input.getBoundingClientRect()
        // The thumb is square. Keep the point grabbed on it under the pointer.
        const travel = width - height
        if (travel <= 0) return
        e.preventDefault()
        input.focus({ preventScroll: true })
        input.setPointerCapture(e.pointerId)
        const start = left + height / 2
        const offset = e.clientX - (start + travel * index / last)
        pointer.current = { id: e.pointerId, width: travel,
          start: start + (Math.abs(offset) <= height / 2 ? offset : 0) }
        move(e)
      },
      onPointerMove: move,
      onChange: e => { if (!pointer.current) select(e.currentTarget.valueAsNumber) },
      onPointerUp: settle, onPointerCancel: settle, onLostPointerCapture: settle, onBlur: settle,
    }))
}

const speedTitle = () => t('1.5 倍速度')
const speedUsage = () => t('用量更多')

function SpeedButton({ tiers, selected, change, show }) {
  const toggle = tiers.length === 1 && tiers[0].kind === 'fast'
  const trigger = useRef(null)
  const tip = useRef(null)
  const id = useId()
  const [hint, display] = useState(false)
  useLayoutEffect(() => {
    if (!hint || !toggle) return
    const { top, bottom, left, width } = trigger.current.getBoundingClientRect()
    const node = tip.current
    const x = left + (width - node.offsetWidth) / 2
    const y = top - node.offsetHeight - 5
    node.style.left = Math.max(8, Math.min(x, window.innerWidth - node.offsetWidth - 8)) + 'px'
    node.style.top = (y >= 8 ? y : bottom + 5) + 'px'
    const hide = () => display(false)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [hint, toggle])
  const props = { ref: trigger, className: 'ag-speed', 'data-active': !!selected }
  if (!toggle) return button(t('选择速度'), () => show('speed'), icon('bolt', 16), props)
  return button(t('快速模式'), () => change({ serviceTier: selected ? 'default' : tiers[0].id }), [
    icon('bolt', 16),
    hint && createPortal(h('div', { ref: tip, role: 'tooltip', id, className: 'ag-resource-tip ag-speed-tip' },
      speedTitle(), h('div', null, speedUsage())), document.body),
  ], { ...props, 'data-tooltip': undefined, 'aria-pressed': !!selected, 'aria-describedby': hint ? id : undefined,
    onPointerEnter: e => { if (e.pointerType !== 'touch') display(true) },
    onPointerLeave: () => display(false),
    onFocus: () => { if (document.documentElement.hasAttribute('data-fx-keyboard')) display(true) },
    onBlur: () => display(false),
  })
}

function ModelPanel({ models, model, effort, serviceTier, tiers, selected, change, automatic }) {
  const [list, show] = useState(null)
  // Keep the same scale while dragging from an extended effort back to a standard one.
  const [expanded, expand] = useState(advanced(effort))
  const extended = model.efforts.filter(advanced)
  const steps = expanded ? model.efforts : model.efforts.filter(v => !advanced(v))
  function choose(m, reset = false) {
    const effort = m.defaultEffort || m.efforts[0]
    let speed = serviceTier
    if (reset) speed = null
    else if (speed && speed !== 'default') {
      speed = m.serviceTiers?.find(t => t.id === speed || (selected?.kind && t.kind === selected.kind))?.id ?? null
    }
    change({ model: m.id, effort, serviceTier: speed })
    expand(advanced(effort))
    show(null)
  }
  if (list === 'speed') return h('div', { className: 'ag-model-list ag-speed-list' },
    button(t('返回推理强度'), () => show(null), [icon('left', 13), t('速度')]),
    [{ id: 'default', name: t('标准'), description: t('默认速度') }, ...tiers].map(tier => {
      const active = tier.id === (selected?.id ?? 'default')
      const title = tier.kind === 'fast' ? t('快速') : tier.kind === 'ultrafast' ? t('极速') : tier.name
      const detail = tier.kind === 'fast' ? speedTitle() + t('，') + speedUsage() : tier.description
      return button(title, () => { change({ serviceTier: tier.id }); show(null) },
        [h('span', null, title, detail && h('small', null, detail)), active && icon('check', 15)],
        { key: tier.id, 'aria-pressed': active, 'data-tooltip': undefined })
    }))
  if (list) return h('div', { className: 'ag-model-list' },
    button(t('返回推理强度'), () => show(null), [icon('left', 13), t('模型')]),
    models.map(m => button(name(m), () => choose(m), [name(m), m.id === model.id && icon('check', 15)],
      { key: m.id, 'aria-pressed': model.id === m.id })),
    !!extended.length && h('small', null, t('更多推理强度')),
    extended.map(v => button(label(v), () => { expand(true); change({ effort: v }); show(null) },
      [label(v), v === effort && icon('check', 15)], { key: v })))
  return h('div', { className: 'ag-tuning' },
    h('div', { className: 'ag-tuning-head' },
      tiers.length > 0 && h(SpeedButton, { tiers, selected, change, show }),
      h('strong', { 'aria-live': 'polite' }, label(effort) || t('模型')),
      button(t('恢复默认设置'), () => {
        if (automatic) {
          change({ model: null, effort: null, serviceTier: null })
          expand(advanced(models.find(m => m.default)?.defaultEffort))
        }
        else choose(models.find(m => m.default) || models[0], true)
      }, icon('reset', 15))),
    button(t('选择模型'), () => show('model'), [h('span', null, name(model)), icon('right', 10)], { className: 'ag-model-name' }),
    steps.length > 1 && h(EffortSlider, { steps, effort, speed: selected?.kind, change }))
}

export function ModelPicker(props) {
  const { model, effort, serviceTier } = props
  const tiers = model.serviceTiers ?? []
  const speedId = serviceTier ?? model.defaultServiceTier
  const selected = tiers.find(t => t.id === speedId) ??
    (['fast', 'priority'].includes(speedId) ? tiers.find(t => t.kind === 'fast') : undefined)
  const speed = selected?.kind
  const title = (speed === 'ultrafast' ? t('极速模式，') : speed ? t('快速模式，') : '') + t('模型与推理强度')
  return h(Menu, { title, className: 'ag-model', closeOnSelect: false, trigger: [
    tiers.some(t => t.kind) && h('span', { className: 'ag-model-speed', 'aria-hidden': true }, speed && icon('bolt', 14)),
    h('span', null, name(model)), effort && h('small', null, label(effort)), icon('tune', 16)] },
    h(ModelPanel, { ...props, tiers, selected }))
}

const accessScopes = () => [
  ['folder', t('文件和文件夹'), t('读取、创建、修改或删除工作区内外的文件')],
  ['terminal', t('终端命令'), t('运行命令和工作流、安装软件或插件')],
  ['web', t('网络和应用'), t('访问网络、发送数据、调用应用和插件')],
]

export function ModeConfirmation({ option, channel, workflow, running, trigger, close, change }) {
  const full = option.policy === 'full-access'
  const [accepted, accept] = useState(false)
  const ref = useRef(null)
  const id = useId()
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => {
      dialog.close()
      trigger.current?.focus({ preventScroll: true })
    }
  }, [trigger])
  function enable() {
    if (full && !accepted) return
    change({ mode: option.id, confirmed: true })
  }
  const scope = channel && h('p', null, t('授权也适用于从') + channel + t('私聊发来的任务。请确认只有你能使用该账号。'))
  const props = { ref, className: 'ag-dialog', 'aria-labelledby': id, onCancel: close }
  if (!full) return h('dialog', props,
    h('header', { id }, t('允许{mode}', { mode: t(option.name) }) + t('？')), scope, h('p', null, option.confirmation),
    h('footer', null, button(t('取消'), close), button(t('允许{mode}', { mode: t(option.name) }), enable, undefined, { className: 'ag-primary' })))

  return h('dialog', { ...props, className: 'ag-dialog ag-access', 'aria-describedby': id + '-intro' },
    h('header', { id }, icon('warning', 20), t('要启用') + t(option.name) + t('吗？')),
    h('div', { className: 'ag-access-body' },
      h('p', { id: id + '-intro' }, t('启用后，Flowx 可以在这台电脑上直接执行以下操作，无需逐次确认。')),
      running && h('p', { className: 'ag-access-next' }, t('当前任务的权限保持不变，完全访问从下一轮生效。')),
      scope,
      workflow && h('p', { className: 'ag-access-next' },
        '「' + workflow.title + t('」中的「') + workflow.node + t('」以后每次运行都将免审批，包括自动触发。仍会拦截已知的极高风险命令。')),
      h('ul', null, accessScopes().map(([symbol, title, description]) =>
        h('li', { key: symbol }, icon(symbol, 22), h('div', null, h('strong', null, title), h('span', null, description))))),
      h('p', { className: 'ag-access-risk' }, t('这些操作可能导致数据丢失或泄露。请仅在信任任务内容时启用。')),
      h('label', null, h('input', { type: 'checkbox', checked: accepted, onChange: e => accept(e.target.checked) }),
        t('我已了解并接受上述风险'))),
    h('footer', null, button(t('取消'), close),
      button(t('确认启用') + t(option.name), enable, [icon('warning', 15), t('确认启用')], { disabled: !accepted })))
}

export function ModePicker({ mode, provider, change, channel, running, runningMode }) {
  const [pending, confirm] = useState(null)
  const current = runningMode && provider.modes.find(m => m.id === runningMode)
  const trigger = useRef(null)
  function select(option) {
    if (option.id === mode.id) return
    if (option.confirmation) confirm(option)
    else change({ mode: option.id, confirmed: undefined })
  }
  return h('div', { className: mode.confirmation ? 'ag-mode ag-unrestricted' : 'ag-mode' },
    h(Menu, { title: t('权限模式'), triggerRef: trigger, trigger: [mode.confirmation && icon('shield', 14),
      current && current.id !== mode.id && t('下轮 · '), t(mode.name), channel && icon('down', 12)] },
      (current || channel) && h('small', { className: 'ag-mode-info' }, current
        ? t('本轮保持「') + t(current.name) + t('」，权限变更从下轮生效。') : t('同时应用于此会话和') + channel + t('私聊。')),
      provider.modes.map(m => button(t(m.name), () => select(m), [
        h('span', null, t(m.name), m.hint && h('small', null, t(m.hint))), m.id === mode.id && icon('check', 15)],
      { key: m.id, 'aria-pressed': m.id === mode.id }))),
    pending && h(ModeConfirmation, { option: pending, channel, running: running || !!current,
      trigger, change: value => { change(value); confirm(null) }, close: () => confirm(null) }))
}
