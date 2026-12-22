import { dropdown } from '@flowx/client-modules/dropdown'
import { nodeDisplayTitle } from '../model/graph.js'
import { ancestors } from '../model/variables.js'
import { h } from '../ui/dom.js'
import { apiRequest } from '../api.js'
import { changed, picker } from './picker.js'

export function actionFields(value) {
  const data = h('input', { type: 'hidden', 'data-config-key': 'actions', 'data-config-kind': 'smart' })
  const rows = h('div', { class: 'fx-output-rows' })
  const error = h('div', { class: 'fx-field-error' })
  const add = h('button', { type: 'button', class: 'fx-btn fx-btn-sm', text: '＋ 添加按钮', onclick() {
    const ids = new Set(values().map(item => item.id))
    let n = 1
    while (ids.has('action' + n)) n++
    const label = append({ id: 'action' + n, label: '按钮 ' + n })
    save()
    label.select()
  } })
  function values() {
    return Array.from(rows.children, row => {
      const [label, id] = row.querySelectorAll('input')
      return { id: id.value, label: label.value }
    })
  }
  function validate(items) {
    add.disabled = items.length >= 4
    error.textContent = items.some(a => !a.label.trim()) ? '请填写按钮文字'
      : items.some(a => !/^[a-z][a-z0-9_-]{0,23}$/.test(a.id)) ? 'ID 用小写字母开头，可含数字、-、_，最多 24 位'
      : new Set(items.map(a => a.id)).size !== items.length ? '按钮 ID 不能重复' : ''
  }
  function save(event) {
    const items = values()
    validate(items)
    data.value = items.length ? JSON.stringify(items) : ''
    if (event?.type === 'input') data.dispatchEvent(new data.ownerDocument.defaultView.Event('input', { bubbles: true }))
    else changed(data)
  }
  function append(item) {
    const attrs = { class: 'fx-input', oninput: save, onchange: save }
    const label = h('input', { ...attrs, 'aria-label': '按钮文字', placeholder: '按钮文字', maxlength: 20, value: item.label })
    const id = h('input', { ...attrs, 'aria-label': '按钮 ID', placeholder: '按钮 ID', maxlength: 24, value: item.id })
    rows.append(h('div', { class: 'fx-field-row' }, label, id,
      h('button', { type: 'button', class: 'fx-mini', text: '移除', onclick() { label.parentElement.remove(); save() } })))
    return label
  }
  if (Array.isArray(value)) for (const item of value) append(item || {})
  validate(values())
  return [rows, data, error, add]
}

export function replyField(state, current, value) {
  const options = [['', '不关联，等待新消息']]
  const upstream = ancestors(state.draft, current)
  const names = new Map()
  for (const { node } of upstream) {
    if (!['tmm.send', 'tmm.card'].includes(node.type)) continue
    const caption = node.type === 'tmm.card' ? node.config?.title : node.config?.text
    const captionText = [nodeDisplayTitle(state, node), node.fieldLabels?.chatId?.label, caption?.slice?.(0, 24)]
      .filter(Boolean).join(' · ')
    const n = (names.get(captionText) || 0) + 1
    names.set(captionText, n)
    const name = captionText + (n > 1 ? ' (' + n + ')' : '') + ' · '
    const message = '{{' + node.id + '}}'
    const actions = node.type === 'tmm.card' ? node.config?.actions : undefined
    options.push([JSON.stringify({ message }), name + (actions?.length ? '任意按钮' : '引用回复')])
    if (Array.isArray(actions)) for (const item of actions) {
      if (item?.id) options.push([JSON.stringify({ message, action: item.id }), name + item.label])
    }
  }
  const selected = value ? JSON.stringify({ message: value.message, action: value.action }) : ''
  if (selected && !options.some(([id]) => id === selected)) options.push([selected, '关联已失效，请重新选择', true])
  const control = dropdown({ label: '关联发送', options, value: selected, onChange(next) {
    const chat = control.closest('.fx-fields')?.querySelector('[data-config-key="chatId"]')?.closest('.fx-field')
    if (chat) chat.style.display = next ? 'none' : ''
  } })
  control.dataset.configKey = 'replyTo'
  control.dataset.configKind = 'smart'
  return control
}

export function memberField(node, value, field) {
  const selected = new Set(Array.isArray(value) ? value : [])
  const labels = new Map()
  const data = h('input', { type: 'hidden', 'data-config-key': 'members', 'data-config-kind': 'smart' })
  const rows = h('div', { class: 'fx-output-rows' })
  function save() {
    data.value = selected.size ? JSON.stringify([...selected]) : ''
    render()
    changed(data)
  }
  function render() {
    rows.replaceChildren(...Array.from(selected, id => h('div', { class: 'fx-field-row' },
      h('span', { text: labels.get(id) || '已选择的成员' }),
      h('button', { type: 'button', class: 'fx-mini', text: '移除', onclick() { selected.delete(id); save() } }))))
  }
  async function load() {
    if (!node.config?.chatId) throw new Error('请先选择会话')
    const page = await apiRequest('/apps/tmm/options', { method: 'POST', headers: { 'x-flowx-apps': '1' },
      body: { field: 'members', chatId: node.config.chatId } })
    for (const item of page.items) labels.set(item.value, item.label)
    render()
    return { items: page.items.filter(item => !selected.has(item.value)) }
  }
  const add = h('button', { type: 'button', class: 'fx-btn fx-btn-sm', text: '＋ 选择成员', onclick() {
    picker(field, add, '搜索成员', load, item => { selected.add(item.value); save() }, false, true)
  } })
  render()
  if (selected.size) void load().catch(() => {})
  return [rows, data, add]
}
