import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { dropdown } from '@flowx/client-modules/dropdown'
import { formatSmartValue } from '../model/values.js'
import { choiceField, changed, picker, variableButton } from './picker.js'
import { nodeDisplayTitle, nodeView } from '../model/graph.js'
import { ancestors } from '../model/variables.js'
import { scheduleField } from './schedule.js'

function outputFields(key, value) {
  const data = h('input', { type: 'hidden', 'data-config-key': key, 'data-config-kind': 'smart' })
  const rows = h('div', { class: 'fx-output-rows' })
  const error = h('div', { class: 'fx-field-error' })
  function save() {
    const names = new Map()
    for (const row of rows.children) {
      const [name, description] = row.querySelectorAll('input')
      const path = name.value.trim()
      if (!path && !description.value) continue
      if (!path || /[{}]|^\.|\.$|\.\./.test(path) || names.has(path)) {
        error.textContent = t('请填写不重复的变量路径，如 comment 或 result.title')
        return
      }
      names.set(path, description.value.trim())
    }
    error.textContent = ''
    data.value = names.size ? JSON.stringify(Object.fromEntries(names)) : ''
    changed(data)
  }
  function add(name = '', description = '') {
    const path = h('input', { class: 'fx-input', value: name, placeholder: t('变量名'), 'aria-label': t('变量名'), onchange: save })
    rows.append(h('div', { class: 'fx-field-row' }, path,
      h('input', { class: 'fx-input', value: description, placeholder: t('说明'), 'aria-label': t('变量说明'), onchange: save }),
      h('button', { type: 'button', class: 'fx-mini', text: t('移除'), onclick() { path.parentElement.remove(); save() } })))
    return path
  }
  for (const [name, description] of Object.entries(value || {})) add(name, description)
  return [rows, data, error, h('button', { type: 'button', class: 'fx-btn fx-btn-sm', text: t('＋ 添加输出变量'), onclick: () => add().focus() })]
}

let nextFieldId = 0

export function fieldElement(node, key, property, required, value, state) {
  if (node.type === 'trigger.schedule' && key === 'cron') return scheduleField(value, property.description)
  const view = nodeView(state, node.type)
  const type = property.type
  const caption = h('label', { text: property.title || key })
  const label = h('div', { class: 'fx-field-label' },
    caption,
    required ? h('span', { class: 'fx-field-req', 'aria-hidden': 'true', text: '*' }) : null,
    !view?.hideFieldKeys && !node.type.startsWith('weixin.') && property.title && property.title !== key ? h('span', { class: 'fx-small fx-muted', text: key }) : null)
  const field = h('div', { class: 'fx-field' }, label,
    property.description ? h('div', { class: 'fx-field-desc', text: property.description }) : null)
  const upstream = () => ancestors(state.draft, node).map(({ node }) => ({ node, title: nodeDisplayTitle(state, node) }))
  const controls = view?.field?.({ node, key, property, value, field, changed, picker, upstream })
  if (controls) {
    field.append(...controls)
    return field
  }
  if (property.editor === 'outputs') {
    field.append(...outputFields(key, value))
    return field
  }
  const choice = property.appOptions || property.agentOptions
  const javascript = property.editor === 'javascript'
  const id = caption.htmlFor = 'fx-config-' + ++nextFieldId
  const attrs = { id, 'data-config-key': key, 'aria-label': property.title || key }
  const fixed = Array.isArray(property.enum) || ['boolean', 'number', 'integer'].includes(type)
  const template = fixed && typeof value === 'string' && value.includes('{{')
  const text = String(value ?? '')
  let control
  function replace(next) {
    const replacement = fieldElement(node, key, property, required, next, state)
    field.replaceWith(replacement)
    const input = replacement.querySelector('[data-config-key]')
    changed(input)
    input.focus()
  }
  if (state && !node.type.startsWith('trigger.') && !property.literal) {
    label.append(variableButton(state, node, field, javascript, token => {
      if (fixed) return replace(token)
      const smart = control.dataset.configKind === 'smart'
      if (choice || smart) control.value = token
      else control.setRangeText(token, control.selectionStart, control.selectionEnd, 'end')
      changed(control)
      control.focus()
    }))
  }
  if (template) {
    control = h('input', { ...attrs, required, class: 'fx-input', 'data-config-kind': 'string', value: text })
    field.append(h('button', { type: 'button', class: 'fx-mini', text: t('改用固定值'), onclick: () =>
      replace(property.default ?? property.enum?.[0] ?? (type === 'boolean' ? false : undefined)) }))
  } else if (Array.isArray(property.enum)) {
    const options = property.enum.map(option => [option, property.enumLabels?.[option] ?? String(option)])
    if (!required && property.default === undefined) options.unshift(['', t('（未设置）')])
    control = dropdown({ label: property.title || key, options, value: value ?? property.default })
    control.id = id
    if (required) control.setAttribute('aria-required', 'true')
    control.dataset.configKey = key
    control.dataset.configKind = 'enum'
  } else if (type === 'boolean') {
    control = h('input', { ...attrs, type: 'checkbox', checked: value === true, 'data-config-kind': 'boolean' })
    field.append(h('label', { class: 'fx-check' }, control, h('span', { text: value === true ? t('是') : t('否'), 'data-check-label': '' })))
    return field
  } else if (type === 'number' || type === 'integer') {
    control = h('input', { ...attrs, class: 'fx-input', type: 'number', step: type === 'integer' ? '1' : 'any',
      'data-config-kind': 'number', value: text, required })
  } else if (type === 'string') {
    const props = { ...attrs, required, 'data-config-kind': 'string', placeholder: property.description || '' }
    if (javascript || property.editor === 'multiline') {
      control = h('textarea', { ...props, class: 'fx-textarea', rows: javascript ? 10 : 4, text,
        placeholder: javascript ? 'return { comment: ctx.prev.title }' : t('输入文字或添加变量') })
    } else {
      control = h('input', { ...props, class: 'fx-input', type: 'text', value: text,
        placeholder: choice?.selectOnly ? '' : choice ? t('选择或输入') + property.title : props.placeholder })
    }
  } else {
    control = h('textarea', { ...attrs, required, class: 'fx-textarea', 'data-config-kind': 'smart',
      placeholder: t('{{node.path}} 或 JSON 值'), text: formatSmartValue(value) })
    field.append(control, h('div', { class: 'fx-field-error', 'data-field-error': '' }))
    return field
  }
  field.append(choice ? choiceField(node, key, property, control, field, state, upstream) : control)
  return field
}
