import { t } from '../locale.js'
import { nodeDisplayTitle, nodeMetaFor, triggerMetaFor } from './graph.js'
import { fieldMode, sameValue } from './values.js'

// The host stores no localized text in a graph. Only adapt known diagnostic
// templates here, preserving identifiers, values and messages from other plugins.
export function issueText(issue, schema) {
  const { field, message } = issue
  if (t.language !== 'en' || !message) return message
  const label = schema?.properties?.[field]?.title || field
  if (issue.kind === 'input') {
    if (field === '$title') return t('请填写「节点标题」')
    if (label && /^请填写「.*」$/.test(message)) return t('请填写「{field}」', { field: label })
    const range = /^「(.+)」须(大|小)于(或等于)? (.+)$/.exec(message)
    if (range) {
      const operator = (range[2] === '大' ? '>' : '<') + (range[3] ? '=' : '')
      return t('「{field}」须满足 {operator} {limit}', { field: label || range[1], operator, limit: range[4] })
    }
    const invalid = /^「.+」配置无效：(.+)$/s.exec(message)
    if (label && invalid) return t('请检查「{field}」的配置', { field: label }) + ' · ' + invalid[1]
  }
  if (issue.kind === 'graph') {
    const loop = /^请将每个分支连回循环「(.+)」$/.exec(message)
    if (loop) return t('请将每个分支连回循环「{id}」', { id: loop[1] })
    const path = /^无法返回循环「(.+)」，请检查连线$/.exec(message)
    if (path) return t('无法返回循环「{id}」，请检查连线', { id: path[1] })
  }
  return t(message)
}

// Preview required fields immediately, then add the host's schema and machine checks
// only when their input still matches this draft.
export function nodeWarnings(state, node) {
  const meta = nodeMetaFor(state, node.type)
  const schema = triggerMetaFor(state, node.type)?.configSchema || meta?.inputSchema
  const warnings = []
  const add = (message, className = 'fx-local-issue') => {
    if (!warnings.some(w => w.message === message)) warnings.push({ message, className })
  }
  if (typeof node.title === 'string' && !node.title.trim()) add(t('请填写「节点标题」'))
  if (meta?.unavailable) add(meta.unavailable)
  if (!meta && !triggerMetaFor(state, node.type) && !['trigger.manual', 'trigger.schedule'].includes(node.type)) {
    add(state.disabledNodes.has(node.type) ? t('缺少运行插件，请启用') : t('缺少运行插件'), 'fx-missing-plugin')
  }
  const required = new Set(schema?.required || [])
  for (const key of Object.keys(meta?.fieldRules || {})) {
    if (fieldMode(meta, node.config, key) === 'required') required.add(key)
  }
  for (const key of required) {
    const value = node.config?.[key]
    if (value == null || (Array.isArray(value) && !value.length && meta?.fieldRules?.[key]) ||
        (typeof value === 'string' && !value.trim())) add(t('请填写「{field}」', { field: schema?.properties?.[key]?.title || key }))
  }
  const workflow = state.workflow
  for (const issue of workflow?.check?.issues || []) {
    if (issue.nodeId !== node.id || issue.kind === 'plugin' || issue.field === '$title') continue
    const saved = workflow.graph.nodes.find(n => n.id === node.id)
    if (saved?.type !== node.type) continue
    if (issue.kind === 'graph') {
      if (workflow.edit?.pending || !sameValue(workflow.graph.edges, state.draft.edges)) continue
    } else if (!sameValue(saved.config, node.config)) continue
    add(issueText(issue, schema))
  }
  return warnings
}

export function hasCanvasAutomation(draft) {
  return draft?.nodes.some(node => node.type.startsWith('trigger.') && node.type !== 'trigger.manual')
}

export function scheduleProblem(state) {
  if (!hasCanvasAutomation(state.draft)) return
  for (const node of state.draft.nodes) {
    const [issue] = nodeWarnings(state, node)
    if (issue) return `「${nodeDisplayTitle(state, node)}」${issue.message}`
  }
  if (state.workflow.check?.incompleteReason) return t('请先补全工作流连线')
}
