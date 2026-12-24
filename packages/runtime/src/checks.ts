import { hasGraphTemplate, type WorkflowDefinition } from '@flowx/sdk'
import { missingNodeError, type NodesService } from './nodes.ts'

interface NodeIssue {
  nodeId: string
  kind: 'plugin' | 'input' | 'local'
  message: string
  field?: string
}

// Diagnostics describe the current machine, never the saved graph or a pinned run.
export function checkWorkflow(nodes: NodesService, definition: WorkflowDefinition) {
  const issues: NodeIssue[] = []
  for (const { id: nodeId, type, config = {} } of definition.graph.nodes) {
    if (type.startsWith('trigger.')) {
      if (type === 'trigger.schedule' && !(typeof config.cron === 'string' && config.cron.trim())) {
        issues.push({ nodeId, kind: 'input', field: 'cron', message: '请填写定时触发的 cron 表达式' })
      }
      continue
    }
    const node = nodes.get(type)
    if (!node) {
      issues.push({ nodeId, kind: 'plugin', message: missingNodeError(nodes, type).message })
      continue
    }
    try {
      const dynamic = new Set(Object.keys(config).filter(key => !node.graphContext && hasGraphTemplate(config[key])))
      const result = node.input.safeParse(structuredClone(config))
      if (!result.success) {
        for (const issue of result.error.issues) {
          const field = issue.path.length ? String(issue.path[0]) : undefined
          if (field ? dynamic.has(field) : dynamic.size) continue
          const label = issue.path.join('.') || '节点配置'
          const message = field && (config[field] == null || config[field] === '')
            ? `请填写「${label}」` : `「${label}」配置无效：${issue.message}`
          issues.push({ nodeId, kind: 'input', field, message })
          break
        }
      }
      const message = node.checkConfig?.(structuredClone(config), dynamic)
      if (message) issues.push({ nodeId, kind: 'local', message })
    } catch {
      // A broken plugin checker must not prevent opening or fixing the canvas.
      issues.push({ nodeId, kind: 'local', message: '无法检查节点配置，请检查提供该节点的插件' })
    }
  }
  const { incompleteReason } = definition
  return { issues, incompleteReason }
}
