import { Cron } from 'croner'
import { FlowxError, hasGraphTemplate, z, type WorkflowDefinition, type WorkflowGraph } from '@flowx/sdk'
import { missingNodeError, type AnyNodeDefinition, type NodesService } from './nodes.ts'

export interface NodeIssue {
  nodeId: string
  kind: 'plugin' | 'input' | 'local' | 'graph'
  message: string
  field?: string
}

type InputSchema = {
  properties?: Record<string, { title?: string; default?: unknown }>
  required?: string[]
}

const schemas = new WeakMap<AnyNodeDefinition, InputSchema | null>()

// The editor and the host use the same input labels, defaults and required fields.
export function inputSchema(node: AnyNodeDefinition) {
  if (!schemas.has(node)) {
    try {
      schemas.set(node, node.input.toJSONSchema({ io: 'input' }) as InputSchema)
    } catch {
      schemas.set(node, null)
    }
  }
  return schemas.get(node)!
}

type Locale = 'zh' | 'en'

function checkSchedule({ cron, timezone }: Record<string, unknown>, locale: Locale) {
  if (typeof cron !== 'string' || !cron.trim()) return { field: 'cron', message: locale === 'en' ? 'Provide a cron expression' : '请填写「cron 表达式」' }
  if (timezone !== undefined && timezone !== '') {
    try {
      if (typeof timezone !== 'string') throw new TypeError()
      new Intl.DateTimeFormat('zh-CN', { timeZone: timezone })
    } catch {
      return { field: 'timezone', message: locale === 'en' ? 'Invalid time zone' : '时区无效，请重新选择时区' }
    }
  }
  try {
    new Cron(cron, { paused: true, timezone: typeof timezone === 'string' && timezone ? timezone : undefined })
  } catch {
    return { field: 'cron', message: locale === 'en' ? 'Invalid cron expression. Check the time and frequency.' : '定时触发的 cron 表达式无效，请检查时间和频率' }
  }
}

const inputErrors = { zh: z.locales.zhCN().localeError, en: z.locales.en().localeError }

// Canvas configs are JSON. A flat record needs only one copy to isolate a
// plugin's parser. Nested data still requires a deep copy.
function parserInput(config: Record<string, unknown>) {
  for (const key in config) {
    const value = config[key]
    if (value !== null && typeof value === 'object') return structuredClone(config)
  }
  return { ...config }
}

function checkInput(node: AnyNodeDefinition, config: Record<string, unknown>, dynamic: Set<string>, locale: Locale) {
  const schema = inputSchema(node)
  const fields = schema?.properties
  const required = new Set(schema?.required)
  const errors = new Map<string | undefined, string>()
  for (const [key, rule] of Object.entries(node.fieldRules ?? {})) {
    if (dynamic.has(rule.selector)) continue
    const selector = config[rule.selector] ?? fields?.[rule.selector]?.default
    if (rule.cases[String(selector)] === 'required') required.add(key)
  }
  for (const key of required) {
    const value = config[key]
    if (value == null || (typeof value === 'string' && !value.trim()) ||
        (node.fieldRules?.[key] && Array.isArray(value) && !value.length)) {
      errors.set(key, locale === 'en' ? `Provide ${key}` : `请填写「${fields?.[key]?.title || key}」`)
    }
  }
  const result = node.input.safeParse(parserInput(config), { error: inputErrors[locale] })
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path.length ? String(issue.path[0]) : undefined
      if (errors.has(field) || (field ? dynamic.has(field) : dynamic.size)) continue
      if (locale === 'en') {
        errors.set(field, (issue.path.join('.') || 'config') + ' — ' + issue.message)
        continue
      }
      const label = field ? fields?.[field]?.title || issue.path.join('.') : '节点配置'
      if (issue.code === 'too_small' && issue.origin === 'number') {
        errors.set(field, `「${label}」须大于${issue.inclusive ? '或等于' : ''} ${issue.minimum}`)
      } else if (issue.code === 'too_big' && issue.origin === 'number') {
        errors.set(field, `「${label}」须小于${issue.inclusive ? '或等于' : ''} ${issue.maximum}`)
      } else {
        errors.set(field, `「${label}」配置无效：${issue.message}`)
      }
    }
  }
  return errors
}

function dynamicFields(node: AnyNodeDefinition, config: Record<string, unknown>) {
  return new Set(Object.keys(config).filter(key => !node.graphContext && hasGraphTemplate(config[key])))
}

export function requiredApp(node: AnyNodeDefinition, config: Record<string, unknown>, dynamic?: ReadonlySet<string>) {
  const resolve = node.requiresApp
  if (typeof resolve !== 'function') return resolve
  const id = resolve(structuredClone(config), dynamic ?? dynamicFields(node, config))
  if (id !== undefined && (typeof id !== 'string' || !id.trim())) throw new TypeError('invalid app ID')
  return id
}

export function nextStep(graph: WorkflowGraph, nodeId: string) {
  const edge = graph.edges.find(e => e.from === nodeId && !e.fromPort)
  const node = edge && graph.nodes.find(n => n.id === edge.to)
  return node && { id: node.id, type: node.type, config: structuredClone(node.config) }
}

// Diagnostics describe the current machine, never the saved graph or a pinned run.
export function checkWorkflow(nodes: NodesService, definition: WorkflowDefinition, { stepsOnly = false, dependencies, locale = 'zh' }: {
  locale?: Locale
  stepsOnly?: boolean
  dependencies?: { app: Set<string>; plugin: Set<string> }
} = {}) {
  const issues: NodeIssue[] = []
  let connected: Set<string> | undefined
  for (const { id: nodeId, type, title, config = {} } of definition.graph.nodes) {
    const trigger = type.startsWith('trigger.')
    if (stepsOnly && trigger) continue
    if (typeof title === 'string' && !title.trim()) {
      issues.push({ nodeId, kind: 'input', field: '$title', message: locale === 'en' ? 'Provide a node title' : '请填写「节点标题」' })
    }
    if (type === 'trigger.manual' || type === 'trigger.schedule') {
      const issue = type === 'trigger.schedule' && checkSchedule(config, locale)
      if (issue) issues.push({ nodeId, kind: 'input', ...issue })
      continue
    }
    const entry = nodes.entry(type)
    if (!entry) {
      issues.push({ nodeId, kind: 'plugin', message: missingNodeError(nodes, type).message })
      continue
    }
    const node = entry.definition
    if (trigger) {
      connected ??= new Set(definition.graph.edges.map(edge => edge.from))
      if (!connected.has(nodeId)) issues.push({ nodeId, kind: 'graph', message: locale === 'en' ? 'Connect this trigger to the first step' : '请将自动触发入口连接到首步骤' })
    }
    dependencies?.plugin.add(entry.plugin)
    try {
      const dynamic = trigger ? new Set<string>() : dynamicFields(node, config)
      let dependency = entry.unavailable?.message
      if (!dependency && node.requiresApp) {
        const app = requiredApp(node, config, dynamic)
        if (app) {
          dependencies?.app.add(app)
          dependency = nodes.checkBinding(app, structuredClone(config), dynamic)
        }
      }
      if (dependency !== undefined && typeof dependency !== 'string') throw new TypeError()
      if (dependency) issues.push({ nodeId, kind: 'local', message: dependency })
      const errors = checkInput(node, config, dynamic, locale)
      for (const [field, message] of errors) issues.push({ nodeId, kind: 'input', field, message })
      const message = node.checkConfig?.(structuredClone(config), dynamic, {
        definitionId: definition.id, nodeId, nextStep: () => nextStep(definition.graph, nodeId),
      })
      if (message !== undefined && typeof message !== 'string') throw new TypeError()
      if (message) issues.push({ nodeId, kind: 'local', message })
    } catch {
      // A broken plugin checker must not prevent opening or fixing the canvas.
      issues.push({ nodeId, kind: 'local', message: locale === 'en' ? 'Cannot validate node configuration. Check its plugin.' : '无法检查节点配置，请检查提供该节点的插件' })
    }
  }
  const { incompleteReason, incompleteNodes } = definition
  if (incompleteNodes) {
    for (const nodeId of incompleteNodes.ids) issues.push({ nodeId, kind: 'graph', message: incompleteNodes.message })
  }
  return { issues, incompleteReason }
}

export function canvasTriggerError(nodes: NodesService, definition: WorkflowDefinition) {
  if (!definition.triggers.some(t => t.type !== 'manual')) return
  const { issues, incompleteReason } = checkWorkflow(nodes, definition)
  const issue = issues[0]
  if (!issue && !incompleteReason) return
  const node = definition.graph.nodes.find(n => n.id === issue?.nodeId)
  const reason = issue ? `「${node?.title || issue.nodeId}」${issue.message}` : incompleteReason
  const kind = definition.triggers.some(t => t.type === 'schedule') ? '定时' : '自动'
  return new FlowxError(issue?.kind === 'plugin' ? 'NODE_NOT_FOUND' : 'INVALID_GRAPH', `无法开启${kind}触发：${reason}`)
}
