import { createElement as h, useEffect, useRef, useState } from 'react'
import { button, icon, Menu } from './ui.js'

const levels = { none: '无', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '超高', persistent: '持续' }
const label = value => levels[value] || value
const name = model => model.name.replace(/^GPT-([0-9.]+)-/, 'GPT-$1 ')
const advanced = value => ['max', 'ultra', 'persistent'].includes(value)

function EffortSlider({ steps, effort, change }) {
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
    h('div', { 'aria-hidden': true }, steps.map((v, i) => h('i', { key: v, className: i < position ? 'lit' : '' }))),
    h('input', { type: 'range', min: 0, max: last, step: 'any', value: position,
      'aria-label': '推理强度', 'aria-valuetext': label(steps[index]), onKeyDown: keydown,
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

function ModelPanel({ models, model, effort, change, automatic }) {
  const [list, show] = useState(false)
  // Keep the same scale while dragging from an extended effort back to a standard one.
  const [expanded, expand] = useState(advanced(effort))
  const extended = model.efforts.filter(advanced)
  const steps = expanded ? model.efforts : model.efforts.filter(v => !advanced(v))
  function choose(m) {
    const effort = m.defaultEffort || m.efforts[0]
    change({ model: m.id, effort })
    expand(advanced(effort))
    show(false)
  }
  if (list) return h('div', { className: 'ag-model-list' },
    button('返回推理强度', () => show(false), [icon('left', 13), '模型']),
    models.map(m => button(name(m), () => choose(m), [name(m), m.id === model.id && icon('check', 15)],
      { key: m.id, 'aria-pressed': model.id === m.id })),
    !!extended.length && h('small', null, '更多推理强度'),
    extended.map(v => button(label(v), () => { expand(true); change({ effort: v }); show(false) },
      [label(v), v === effort && icon('check', 15)], { key: v })))
  return h('div', { className: 'ag-tuning' },
    h('div', { className: 'ag-tuning-head' },
      h('strong', { 'aria-live': 'polite' }, label(effort) || '模型'),
      button('恢复默认设置', () => {
        if (automatic) { change({ model: null, effort: null }); expand(false) }
        else choose(models.find(m => m.default) || models[0])
      }, icon('reset', 15))),
    button('选择模型', () => show(true), [h('span', null, name(model)), icon('right', 10)], { className: 'ag-model-name' }),
    steps.length > 1 && h(EffortSlider, { steps, effort, change }))
}

export function ModelPicker(props) {
  const { model, effort } = props
  return h(Menu, { title: '模型与推理强度', className: 'ag-model', closeOnSelect: false, trigger: [
    h('span', null, name(model)), effort && h('small', null, label(effort))] },
    h(ModelPanel, props))
}

export function ModePicker({ mode, provider, change }) {
  const [pending, confirm] = useState(null)
  const ref = useRef(null)
  useEffect(() => {
    if (!pending) return
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [pending])
  function select(option) {
    if (option.id !== mode.id && option.confirmation) confirm(option)
    else change({ mode: option.id })
  }
  return h('div', { className: mode.confirmation ? 'ag-mode ag-unrestricted' : 'ag-mode' },
    h(Menu, { title: '权限模式', trigger: [mode.confirmation && icon('shield', 14), mode.name] },
      provider.modes.map(m => button(m.name, () => select(m), [
        h('span', null, m.name, m.hint && h('small', null, m.hint)), m.id === mode.id && icon('check', 15)],
      { key: m.id, 'aria-pressed': m.id === mode.id }))),
    pending && h('dialog', { ref, className: 'ag-dialog', 'aria-label': '权限确认', onCancel: () => confirm(null) },
      h('header', null, '允许' + pending.name + '？'),
      h('p', null, pending.confirmation),
      h('footer', null, button('取消', () => confirm(null)),
        button('允许' + pending.name, () => { change({ mode: pending.id }); confirm(null) }, undefined,
          { className: 'ag-primary' }))))
}
