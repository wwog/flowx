import { formatSmartValue } from '../model/values.js'
import { h } from '../ui/dom.js'
import { scheduleField } from './schedule.js'

export function fieldElement(node, key, property, required, value) {
  if (node.type === 'trigger.schedule' && key === 'cron') return scheduleField(value, property.description)
  const type = property.type
  const label = h(
    'div',
    { class: 'fx-field-label' },
    h('span', { text: property.title || key }),
    required ? h('span', { class: 'fx-field-req', text: '*' }) : null,
    h('span', { class: 'fx-small fx-muted', text: property.title && property.title !== key ? key : '', style: { fontFamily: 'var(--fx-mono)', fontWeight: 400 } }),
  )
  const children = [label]
  if (property.description) children.push(h('div', { class: 'fx-field-desc', text: property.description }))
  if (Array.isArray(property.enum)) {
    const select = h(
      'select',
      { class: 'fx-input', 'data-config-key': key, 'data-config-kind': 'enum' },
      required ? null : h('option', { value: '', text: '（未设置）' }),
      property.enum.map((option) =>
        h('option', { value: String(option), selected: value === option }, String(option)),
      ),
    )
    children.push(select)
  } else if (type === 'boolean') {
    const checkbox = h('input', {
      type: 'checkbox',
      checked: value === true,
      'data-config-key': key,
      'data-config-kind': 'boolean',
    })
    children.push(h('label', { class: 'fx-check' }, checkbox, h('span', { text: value === true ? '是' : '否', 'data-check-label': '' })))
  } else if (type === 'number' || type === 'integer') {
    children.push(
      h('input', {
        class: 'fx-input',
        type: 'number',
        step: type === 'integer' ? '1' : 'any',
        'data-config-key': key,
        'data-config-kind': 'number',
        value: value === undefined || value === null ? '' : String(value),
      }),
    )
  } else if (type === 'object' || type === 'array') {
    children.push(
      h('textarea', {
        class: 'fx-textarea',
        'data-config-key': key,
        'data-config-kind': 'smart',
        placeholder: '{{node.path}} 或 JSON 值',
        text: formatSmartValue(value),
      }),
      h('div', { class: 'fx-field-error', 'data-field-error': '' }),
    )
  } else if (type === 'string') {
    children.push(
      h('input', {
        class: 'fx-input',
        type: 'text',
        'data-config-key': key,
        'data-config-kind': 'string',
        value: value === undefined || value === null ? '' : String(value),
        placeholder: property.description || '',
      }),
    )
  } else {
    children.push(
      h('textarea', {
        class: 'fx-textarea',
        'data-config-key': key,
        'data-config-kind': 'smart',
        placeholder: '{{node.path}} 或 JSON 值',
        text: formatSmartValue(value),
      }),
      h('div', { class: 'fx-field-error', 'data-field-error': '' }),
    )
  }
  return h('div', { class: 'fx-field' }, children)
}
