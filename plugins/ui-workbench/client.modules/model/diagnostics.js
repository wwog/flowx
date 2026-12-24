import { nodeDisplayTitle, nodeMetaFor, triggerMetaFor } from './graph.js'
import { fieldMode, sameValue } from './values.js'

// Preview required fields immediately, then add the host's schema and machine checks
// only when their input still matches this draft.
export function nodeWarnings(state, node) {
  const meta = nodeMetaFor(state, node.type)
  const schema = triggerMetaFor(state, node.type)?.configSchema || meta?.inputSchema
  const warnings = []
  const add = (message, className = 'fx-local-issue') => {
    if (!warnings.some(w => w.message === message)) warnings.push({ message, className })
  }
  if (typeof node.title === 'string' && !node.title.trim()) add('请填写「节点标题」')
  if (meta?.unavailable) add(meta.unavailable)
  if (!meta && !triggerMetaFor(state, node.type) && !['trigger.manual', 'trigger.schedule'].includes(node.type)) {
    add(state.disabledNodes.has(node.type) ? '缺少运行插件，请启用' : '缺少运行插件', 'fx-missing-plugin')
  }
  const required = new Set(schema?.required || [])
  for (const key of Object.keys(meta?.fieldRules || {})) {
    if (fieldMode(meta, node.config, key) === 'required') required.add(key)
  }
  for (const key of required) {
    const value = node.config?.[key]
    if (value == null || (Array.isArray(value) && !value.length && meta?.fieldRules?.[key]) ||
        (typeof value === 'string' && !value.trim())) add(`请填写「${schema?.properties?.[key]?.title || key}」`)
  }
  const workflow = state.workflow
  for (const issue of workflow?.check?.issues || []) {
    if (issue.nodeId !== node.id || issue.kind === 'plugin' || issue.field === '$title') continue
    const saved = workflow.graph.nodes.find(n => n.id === node.id)
    if (saved?.type !== node.type) continue
    if (issue.kind === 'graph') {
      if (workflow.edit?.pending || !sameValue(workflow.graph.edges, state.draft.edges)) continue
    } else if (!sameValue(saved.config, node.config)) continue
    add(issue.message)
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
  if (state.workflow.check?.incompleteReason) return '请先补全工作流连线'
}
