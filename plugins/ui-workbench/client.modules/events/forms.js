import { t } from '../locale.js'
import { renderSidebarOnly } from '../views/inspector.js'
import { editNode, flushAutosave, scheduleAutosave } from '../actions/autosave.js'
import { historySelectStep, scheduleHistoryTick } from '../actions/playback.js'
import { nodeMetaFor, nodeView, selectedNode } from '../model/graph.js'
import { fieldMode, parseSmartValue, sameValue } from '../model/values.js'
import { refreshNodeCard } from '../views/node-card.js'
import { renderPaletteListOnly } from '../views/palette.js'
import { updateRetrySummary } from '../views/retry.js'
import { clearFieldError, setJsonError } from '../views/field-errors.js'

function editField(app, apply) {
  return editNode(app, apply, { cancel: () => renderSidebarOnly(app) })
}

function editRetry(app, target, node) {
  const key = target.dataset.retryKey
  const schema = app.state.retrySchema
  const spec = schema.properties[key]
  const error = target.parentElement.querySelector('[data-field-error]')
  const valid = target.validity.valid
  target.classList.toggle('invalid', !valid)
  target.setAttribute('aria-invalid', String(!valid))
  error.textContent = valid ? '' : t('请输入 {min} 到 {max} 的{type}', { min: spec.minimum, max: spec.maximum, type: spec.type === 'integer' ? t('整数') : t('数值') })
  if (!valid) return
  const value = target.value === '' ? undefined : Number(target.value)
  if (value === node.retry?.[key]) return
  return editField(app, () => {
    const retry = { ...node.retry }
    if (value === undefined) delete retry[key]
    else retry[key] = value
    if (Object.keys(retry).length) node.retry = retry
    else delete node.retry
    updateRetrySummary(target.closest('[data-retry-policy]'), node, schema)
    scheduleAutosave(app, { defer: true })
  })
}

function parseConfigInput(app, target, node) {
  const key = target.dataset.configKey
  const kind = target.dataset.configKind
  if (!key || !node) return
  const previous = node.config?.[key]
  let value = target.value
  if (kind === 'boolean') {
    value = Boolean(target.checked)
    const label = target.closest('.fx-check')?.querySelector('[data-check-label]')
    if (label) label.textContent = target.checked ? t('是') : t('否')
  } else if (kind === 'number') {
    value = target.value === '' ? undefined : Number(target.value)
    if (value !== undefined && !Number.isFinite(value)) return
  } else if (kind === 'enum' || kind === 'optional-string') {
    value = target.value || undefined
  } else if (kind === 'json' || kind === 'smart') {
    const parsed = parseSmartValue(target.value)
    if ('error' in parsed) {
      return setJsonError(app.state.workflow, node.id, target,
        t('请输入 {{node.path}} 模板或有效 JSON：{message}', { message: parsed.error instanceof Error ? parsed.error.message : String(parsed.error) }))
    }
    value = parsed.value
    setJsonError(app.state.workflow, node.id, target)
  }
  const label = target.dataset.optionLabel
  const renamed = label && node.fieldLabels?.[key]?.label !== label
  const changed = !sameValue(previous, value) || (node.type === 'agent.call' && key === 'mode' &&
    node.config?.accessGrant !== target.dataset.accessGrant)
  if (!changed && !renamed) return
  const apply = () => updateConfig(app, target, node, { key, value, previous, label, kind, changed })
  if (!changed) return apply()
  return editField(app, apply)
}

function updateConfig(app, target, node, { key, value, previous, label, kind, changed }) {
  const config = node.config ??= {}
  if (value === undefined) delete config[key]
  else config[key] = value
  if (label) {
    node.fieldLabels ??= {}
    node.fieldLabels[key] = { value: config[key], label }
  } else if (node.fieldLabels) delete node.fieldLabels[key]
  function clear(name) {
    clearFieldError(app.state.workflow, node.id, name)
    delete config[name]
    if (node.fieldLabels) delete node.fieldLabels[name]
  }
  const meta = nodeMetaFor(app.state, node.type)
  const resetFields = nodeView(app.state, node.type)?.resetFields?.({ node, key, value, previous })
  let refresh = Array.isArray(resetFields)
  if (refresh) for (const name of resetFields) clear(name)
  if (node.type === 'agent.call') {
    const field = name => target.closest('.fx-fields')?.querySelector('[data-config-key="' + name + '"]')?.closest('.fx-field')
    function reset(name) {
      clear(name)
      field(name)?.dispatchEvent(new target.ownerDocument.defaultView.Event('reset-option'))
    }
    if (key === 'mode') {
      if (target.dataset.accessGrant) {
        config.accessGrant = target.dataset.accessGrant
        reset('approvalChat')
      } else clear('accessGrant')
    } else if (changed && (key === 'provider' || key === 'project') && config.accessGrant) {
      clear('accessGrant')
      reset('mode')
    }
    if (key === 'mode' || key === 'project' || key === 'provider') {
      field('approvalChat')?.dispatchEvent(new target.ownerDocument.defaultView.Event('permission-change'))
    }
  }
  for (const [name, rule] of Object.entries(meta?.fieldRules || {})) {
    if (rule.selector !== key && !rule.resetOn?.includes(key)) continue
    if (rule.resetOn?.includes(key) || fieldMode(meta, config, name) === 'hidden') clear(name)
    refresh = true
  }
  if (refresh) renderSidebarOnly(app)
  if (changed && label !== undefined) {
    // Clear dependent selections atomically in the same draft update. Preserve expressions.
    for (const field of target.closest('.fx-fields')?.querySelectorAll('[data-depends]') || []) {
      if (!field.dataset.depends.split(' ').includes(key)) continue
      field.dispatchEvent(new target.ownerDocument.defaultView.Event('reset-option'))
      const dependent = field.querySelector('[data-config-key]').dataset.configKey
      if (String(config[dependent]).includes('{{')) continue
      clear(dependent)
    }
  }
  refreshNodeCard(app, node.id)
  scheduleAutosave(app, { defer: kind !== 'boolean' && kind !== 'enum' })
}

export function onInput(app, event) {
  const { state } = app
  const target = event.target
  if (!(target instanceof Element) || !('value' in target) || typeof target.value !== 'string') return
  if (target.matches('[data-palette-search]')) {
    state.paletteQuery = target.value || ''
    renderPaletteListOnly(app)
    return
  }
  if (target.matches('[data-resume-input]')) {
    state.resumeWaitId = target.dataset.resumeInput
    state.resumeText = target.value
    return
  }
  if (target.matches('[data-run-input]')) {
    state.runInputText = target.value
    return
  }
  const node = selectedNode(state)
  if (!node || event.isComposing) return
  if (target.matches('[data-retry-key]')) return editRetry(app, target, node)
  if (target.matches('[data-node-title]')) {
    if (node.title === target.value) return
    node.title = target.value
    refreshNodeCard(app, node.id)
    scheduleAutosave(app, { defer: true })
    return
  }
  if (target.matches('[data-config-key]')) {
    parseConfigInput(app, target, node)
    return
  }
  if (target.matches('[data-config-json]')) {
    try {
      const parsed = JSON.parse(target.value || '{}')
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(t('config 必须是一个 JSON 对象'))
      }
      setJsonError(state.workflow, node.id, target)
      if (sameValue(node.config ?? {}, parsed)) return
      return editField(app, () => {
        node.config = parsed
        refreshNodeCard(app, node.id)
        scheduleAutosave(app, { defer: true })
      })
    } catch (error) {
      setJsonError(state.workflow, node.id, target, t('JSON 无效：{message}', { message: error instanceof Error ? error.message : String(error) }))
    }
  }
}

export function onChange(app, event) {
  const { state } = app
  const target = event.target
  if (!(target instanceof Element) || !('value' in target) || typeof target.value !== 'string') return
  if (target.matches('[data-history-occurrence]')) {
    historySelectStep(app, Number(target.value))
    return
  }
  if (target.matches('[data-history-speed]')) {
    const speed = Number(target.value)
    state.history.speed = Number.isFinite(speed) && speed > 0 ? speed : 1
    if (state.history.playing) scheduleHistoryTick(app)
    return
  }
  if (target.matches('[data-config-key], [data-config-json], [data-node-title], [data-retry-key]')) {
    if (app.confirmingEdit) return
    onInput(app, event)
    void flushAutosave(app)
  }
}
