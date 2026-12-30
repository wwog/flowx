import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { isLoopNodeType } from '../model/graph.js'

const labels = { get maxAttempts() { return t('最多尝试次数') }, get initialDelayMs() { return t('首次等待（毫秒）') }, get backoff() { return t('退避倍数') } }

export function updateRetrySummary(container, node, schema) {
  const maximum = node.retry?.maxAttempts ?? schema.properties.maxAttempts.default
  container.querySelector('summary').textContent = maximum === 1
    ? t('重试策略 · 不自动重试')
    : t('重试策略 · 最多尝试 {maximum} 次', { maximum })
  container.querySelector('[data-action="reset-retry"]').disabled = !node.retry
}

export function retryFields(schema, node, meta) {
  if (!schema?.properties || !meta || isLoopNodeType(node.type) || node.type.startsWith('trigger.')) return null
  if (meta.effect === 'external') {
    return h('div', { class: 'fx-field-desc', text: t('外部操作不会自动重试。结果未知时需人工核实。') })
  }
  const fields = Object.entries(labels).map(([key, label]) => {
    const spec = schema.properties[key]
    return h('label', { class: 'fx-field' },
      h('span', { class: 'fx-field-label', text: label }),
      h('input', {
        class: 'fx-input', type: 'number', 'aria-label': label, 'data-retry-key': key,
        min: spec.minimum, max: spec.maximum, step: spec.type === 'integer' ? 1 : 'any',
        value: node.retry?.[key] ?? '', placeholder: String(spec.default),
      }),
      h('span', { class: 'fx-field-error', 'data-field-error': '', role: 'alert' }))
  })
  const panel = h('details', { 'data-retry-policy': '', open: !!node.retry },
    h('summary'),
    h('div', { class: 'fx-fields', style: { marginTop: '10px' } },
      h('div', { class: 'fx-field-desc', text: t('次数包含首次执行。填 1 关闭自动重试，留空使用默认值。') }),
      fields,
      h('button', { type: 'button', class: 'fx-btn fx-btn-sm', 'data-action': 'reset-retry', text: t('恢复默认策略') })))
  updateRetrySummary(panel, node, schema)
  return panel
}
