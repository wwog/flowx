import type { Context } from '@flowx/kernel'
import { nodeCatalog } from '@flowx/runtime'
import { id } from './helpers.ts'

export function nodes(ctx: Context) {
  if (!ctx.nodes) return []
  const catalog = nodeCatalog(ctx.nodes)
  return [
    ...catalog.triggers.map(trigger => ({
      id: 'trigger:' + trigger.type, description: trigger.title, plugin: trigger.plugin, builtin: trigger.builtin,
      available: trigger.type !== 'trigger.schedule' || ctx.kernel.hasService('schedule'),
      read: () => trigger,
    })),
    ...[...catalog.nodes, ...catalog.unavailableNodes].filter(node => !node.builtinWorkflow).map(node => ({
      id: (node.name.startsWith('trigger.') ? 'trigger:' : 'node:') + node.name,
      description: [node.title, node.description].filter(Boolean).join(' · '),
      plugin: node.plugin, builtin: node.builtin, available: !node.unavailable, effect: node.effect,
      app: node.requiresApp ? 'app:' + node.requiresApp : undefined,
      read: () => node,
    })),
  ]
}

// Keep the app index small. Full schemas, conditional rules and help stay on node:<type>.
export function appNodes(ctx: Context, app: string, plugin?: string) {
  return nodes(ctx).flatMap(row => {
    if (!row.id.startsWith('node:') || !('app' in row) ||
        (row.app ? row.app !== app : row.plugin !== plugin)) return []
    const node = row.read()
    const schema = node.inputSchema
    const required = new Set(schema?.required)
    const configKeys = schema?.properties && Object.keys(schema.properties)
      .map(key => required.has(key) ? key : key + '?')
    return [{
      id: row.id, description: row.description, effect: node.effect,
      ...row.plugin !== plugin && { plugin: row.plugin },
      ...node.unavailable ? { unavailable: node.unavailable } : { configKeys },
    }]
  })
}

// Only walk schema positions. Property names, literals, defaults and enum values
// are data, even when they happen to be named "title" or "description".
function compactSchema(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value).flatMap(([key, child]): [string, unknown][] => {
    if (['$schema', 'title', 'description', 'enumLabels'].includes(key)) return []
    if (['properties', 'patternProperties', '$defs', 'dependentSchemas'].includes(key)) {
      return [[key, Object.fromEntries(Object.entries(child).map(([k, v]) => [k, compactSchema(v)]))]]
    }
    if (['anyOf', 'oneOf', 'allOf', 'prefixItems'].includes(key)) return [[key, child.map(compactSchema)]]
    if (['items', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else'].includes(key)) return [[key, compactSchema(child)]]
    return [[key, child]]
  })
  return Object.fromEntries(entries)
}

export function workflowSchemas(available: ReturnType<typeof nodes>, requested: unknown) {
  if (!Array.isArray(requested) || requested.length > 12) throw new Error('Pass up to 12 types in nodes')
  const byType = new Map(available.map(entry => [entry.id.slice(entry.id.indexOf(':') + 1), entry]))
  // Short names are lookup hints only. Graphs still require exact registered types.
  const types = requested.map(value => {
    const type = id(value, 'nodes').replace(/^(node|trigger):/, '')
    if (byType.has(type) || type.includes('.')) return type
    const matches = [...byType.keys()].filter(name => name.endsWith('.' + type))
    return matches.length === 1 ? matches[0] : type
  })
  return [...new Set(types)].map(type => {
    const entry = byType.get(type)
    if (!entry) return { type, available: false }
    const detail = entry.read()
    const schema = (value: unknown) => entry.builtin ? compactSchema(value) : value
    return 'configSchema' in detail
      ? { type, plugin: entry.plugin, configSchema: schema(detail.configSchema) }
      : { type, plugin: entry.plugin, effect: detail.effect, fieldRules: detail.fieldRules,
        inputSchema: schema(detail.inputSchema), outputSchema: schema(detail.outputSchema) }
  })
}
