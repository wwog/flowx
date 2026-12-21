import { flushAutosave, scheduleAutosave } from '../actions/autosave.js'
import { switchHistoryRun } from '../actions/history.js'
import { historySelectStep, scheduleHistoryTick } from '../actions/playback.js'
import { selectedNode } from '../model/graph.js'
import { parseSmartValue } from '../model/values.js'
import { refreshNodeCard } from '../views/node-card.js'
import { renderPaletteListOnly } from '../views/palette.js'

function parseConfigInput(app, target, node) {
  const key = target.dataset.configKey
  const kind = target.dataset.configKind
  if (!key || !node) return
  if (!node.config || typeof node.config !== 'object') node.config = {}
  const config = node.config
  const previous = config[key]
  if (kind === 'boolean') {
    config[key] = Boolean(target.checked)
    const label = target.closest('.fx-check')?.querySelector('[data-check-label]')
    if (label) label.textContent = target.checked ? '是' : '否'
  } else if (kind === 'number') {
    if (target.value === '') delete config[key]
    else {
      const value = Number(target.value)
      if (Number.isFinite(value)) config[key] = value
    }
  } else if (kind === 'enum') {
    if (target.value === '') delete config[key]
    else config[key] = target.value
  } else if (kind === 'json' || kind === 'smart') {
    const errorLabel = target.parentElement?.querySelector('[data-field-error]')
    const parsed = parseSmartValue(target.value)
    if (parsed.remove) {
      delete config[key]
      target.classList.remove('invalid')
      if (errorLabel) errorLabel.textContent = ''
    } else if ('error' in parsed) {
      target.classList.add('invalid')
      if (errorLabel) {
        errorLabel.textContent = `请输入 {{node.path}} 模板或有效 JSON：${parsed.error instanceof Error ? parsed.error.message : String(parsed.error)}`
      }
      return
    } else {
      config[key] = parsed.value
      target.classList.remove('invalid')
      if (errorLabel) errorLabel.textContent = ''
    }
  } else {
    config[key] = target.value
  }
  if (previous === config[key] || (kind === 'smart' && JSON.stringify(previous) === JSON.stringify(config[key]))) return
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
    state.resumeText = target.value
    return
  }
  if (target.matches('[data-run-input]')) {
    state.runInputText = target.value
    return
  }
  const node = selectedNode(state)
  if (!node || event.isComposing) return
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
    const errorLabel = target.parentElement?.querySelector('[data-field-error]')
    try {
      const parsed = JSON.parse(target.value || '{}')
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('config 必须是一个 JSON 对象')
      }
      target.classList.remove('invalid')
      if (errorLabel) errorLabel.textContent = ''
      if (JSON.stringify(node.config) === JSON.stringify(parsed)) return
      node.config = parsed
      refreshNodeCard(app, node.id)
      scheduleAutosave(app, { defer: true })
    } catch (error) {
      target.classList.add('invalid')
      if (errorLabel) errorLabel.textContent = `JSON 无效：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

export function onChange(app, event) {
  const { state } = app
  const target = event.target
  if (!(target instanceof Element) || !('value' in target) || typeof target.value !== 'string') return
  if (target.matches('[data-history-run-select]')) {
    void switchHistoryRun(app, target.value)
    return
  }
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
  if (target.matches('[data-config-key], [data-config-json], [data-node-title]')) {
    onInput(app, event)
    void flushAutosave(app)
  }
}
