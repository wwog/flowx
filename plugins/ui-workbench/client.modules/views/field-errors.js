import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'

// Keep unfinished text with the open workflow, outside the serializable graph.
// An empty key denotes the whole-config editor for nodes without a schema.
let nextErrorId = 0

function displayError(input, message) {
  input.classList.toggle('invalid', !!message)
  input.setAttribute('aria-invalid', String(!!message))
  const error = input.parentElement.querySelector('[data-field-error]')
  if (!error) return
  error.id ||= 'fx-field-error-' + ++nextErrorId
  input.setAttribute('aria-describedby', error.id)
  error.textContent = message
}

export function clearFieldError(workflow, nodeId, key) {
  const fields = workflow.invalidFields?.get(nodeId)
  if (fields?.delete(key) && !fields.size) workflow.invalidFields.delete(nodeId)
}

export function setJsonError(workflow, nodeId, input, message = '') {
  const key = input.dataset.configKey ?? ''
  if (message) {
    const nodes = workflow.invalidFields ??= new Map()
    if (!nodes.has(nodeId)) nodes.set(nodeId, new Map())
    nodes.get(nodeId).set(key, { text: input.value, message })
  } else clearFieldError(workflow, nodeId, key)
  displayError(input, message)
}

export function restoreJsonErrors(workflow, nodeId, panel) {
  const fields = workflow.invalidFields?.get(nodeId)
  if (!fields) return
  const inputs = new Map([...panel.querySelectorAll('[data-config-json], [data-config-kind="smart"], [data-config-kind="json"]')]
    .map(input => [input.dataset.configKey ?? '', input]))
  for (const [key, saved] of fields) {
    let input = inputs.get(key)
    // A hot-reloaded plugin can remove or change the editor for this field.
    // Leave the user a way to recover the text and resolve the blocking error.
    if (!input) {
      input = h('textarea', { class: 'fx-textarea', readonly: true, 'aria-label': key || 'config' })
      const recovery = h('div', { class: 'fx-field' },
        h('div', { class: 'fx-field-label', text: (key || 'config') + t(' 的编辑方式已变更，请复制未完成的内容。') }),
        input, h('div', { class: 'fx-field-error', 'data-field-error': '' }),
        h('button', { type: 'button', class: 'fx-btn fx-btn-sm', text: t('放弃此处未完成的输入'), onclick() {
          clearFieldError(workflow, nodeId, key)
          recovery.remove()
          panel.querySelector('[data-node-title]').focus({ preventScroll: true })
        } }))
      panel.querySelector('.fx-fields').prepend(recovery)
    }
    input.value = saved.text
    displayError(input, saved.message)
  }
}
