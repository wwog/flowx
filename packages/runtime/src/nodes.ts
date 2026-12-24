import type { Context, Disposer } from '@flowx/kernel'
import { FlowxError, z, type NodeDefinition, type NodeEffect, type NodeUnavailable } from '@flowx/sdk'

export type AnyNodeDefinition = NodeDefinition<any, any>

const EFFECTS: readonly NodeEffect[] = ['pure', 'idempotent', 'external']
const fieldRules = z.record(z.string().min(1), z.strictObject({
  selector: z.string().min(1),
  cases: z.record(z.string(), z.enum(['required', 'optional'])),
  resetOn: z.array(z.string().min(1)).optional(),
}))

export interface NodesService {
  readonly z: typeof z
  /** Effect-owned by the calling plugin; unregisters when that plugin unloads. */
  register(definition: AnyNodeDefinition): Disposer
  get(name: string): AnyNodeDefinition | undefined
  list(): AnyNodeDefinition[]
  /** Registered definitions together with their source plugin and built-in flag. */
  entry(name: string): RegisteredNode | undefined
  entries(includeUnavailable?: boolean): RegisteredNode[]
  checkBinding(id: string, config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>): string | undefined
  pluginTypes(plugin: string): Set<string>
  setPluginState(plugin: string, state: 'enabled' | 'disabled' | 'removed', names?: string[]): void
  disabledNodes(): { name: string; plugin: string }[]
}

export interface RegisteredNode {
  definition: AnyNodeDefinition
  plugin: string
  builtin: boolean
  unavailable?: NodeUnavailable
}

export class NodesRegistry implements NodesService {
  readonly z = z
  private readonly ctx: Context
  private readonly registry = new Map<string, RegisteredNode>()
  // Ordinary host plugins can remain loaded until restart. Hide their registrations immediately.
  private readonly unavailable = new Map<string, string[]>()

  constructor(ctx: Context) {
    this.ctx = ctx
  }

  register(definition: AnyNodeDefinition): Disposer {
    if (!definition || typeof definition !== 'object') {
      throw new TypeError('node definition must be an object')
    }
    if (typeof definition.name !== 'string' || definition.name.length === 0) {
      throw new TypeError('node definition needs a non-empty name')
    }
    if (typeof definition.execute !== 'function') {
      throw new TypeError(`node "${definition.name}" needs an execute function`)
    }
    if (['trigger.', 'trigger.manual', 'trigger.schedule', 'trigger.workflow'].includes(definition.name)) {
      throw new TypeError('reserved trigger type: ' + definition.name)
    }
    for (const hook of ['checkConfig', 'unavailable'] as const) {
      if (definition[hook] !== undefined && typeof definition[hook] !== 'function') {
        throw new TypeError(`node "${definition.name}" needs a function for ${hook}`)
      }
    }
    const app = definition.requiresApp
    if (app !== undefined && typeof app !== 'function' && (typeof app !== 'string' || !app.trim())) {
      throw new TypeError(`node "${definition.name}" needs an app ID or a function for requiresApp`)
    }
    if (definition.fieldRules !== undefined && !fieldRules.safeParse(definition.fieldRules).success) {
      throw new TypeError(`node "${definition.name}" has invalid fieldRules`)
    }
    if (!EFFECTS.includes(definition.effect)) {
      throw new TypeError(`node "${definition.name}" has an invalid effect: ${String(definition.effect)}`)
    }
    for (const key of ['input', 'output'] as const) {
      const schema = definition[key] as { safeParse?: unknown } | undefined
      if (!schema || typeof schema.safeParse !== 'function') {
        throw new TypeError(`node "${definition.name}" needs a Zod-like ${key} schema`)
      }
    }

    const caller = this.ctx.kernel.applyingFiber('ctx.nodes.register')
    if (this.registry.has(definition.name)) {
      throw new Error(`node type "${definition.name}" is already registered`)
    }
    const name = definition.name
    const entry = { definition, plugin: caller.name, builtin: definition.builtin === true }
    return caller.ctx.effect(() => {
      this.registry.set(name, entry)
      return () => {
        if (this.registry.get(name) === entry) this.registry.delete(name)
      }
    })
  }

  entry(name: string): RegisteredNode | undefined {
    const entry = this.registry.get(name)
    if (!entry || this.unavailable.has(entry.plugin)) return
    try {
      const unavailable = entry.definition.unavailable?.()
      if (unavailable !== undefined && (typeof unavailable?.message !== 'string' || !unavailable.message.trim())) {
        throw new TypeError('invalid node availability')
      }
      return unavailable ? { ...entry, unavailable } : { ...entry }
    } catch {
      return { ...entry, unavailable: { message: '无法检查节点状态，请检查提供该节点的插件' } }
    }
  }

  get(name: string): AnyNodeDefinition | undefined {
    const entry = this.entry(name)
    if (!entry?.unavailable) return entry?.definition
  }

  list(): AnyNodeDefinition[] {
    return this.entries().map(entry => entry.definition)
  }

  checkBinding(id: string, config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>) {
    if (!this.ctx.apps) return '请先启用 Apps 插件'
    return this.ctx.apps.checkBinding(id, config, dynamic)
  }

  entries(includeUnavailable = false): RegisteredNode[] {
    const entries = []
    for (const name of this.registry.keys()) {
      const entry = this.entry(name)
      if (entry && (includeUnavailable || !entry.unavailable)) entries.push(entry)
    }
    return entries
  }

  pluginTypes(plugin: string) {
    const types = new Set<string>()
    if (!this.unavailable.has(plugin)) {
      for (const [type, entry] of this.registry) if (entry.plugin === plugin) types.add(type)
    }
    return types
  }

  setPluginState(plugin: string, state: 'enabled' | 'disabled' | 'removed', names: string[] = []): void {
    this.unavailable.delete(plugin)
    if (state === 'disabled') this.unavailable.set(plugin, names)
    if (state === 'removed' && this.pluginTypes(plugin).size) this.unavailable.set(plugin, [])
  }

  disabledNodes() {
    return Array.from(this.unavailable).flatMap(([plugin, names]) =>
      names.filter(name => !this.get(name)).map(name => ({ name, plugin })))
  }
}

export function missingNodeError(nodes: NodesService, name: string) {
  const unavailable = nodes.entry(name)?.unavailable
  if (unavailable) return new FlowxError('NODE_UNAVAILABLE', `节点「${name}」${unavailable.message}`)
  const owner = nodes.disabledNodes().find(node => node.name === name)
  return new FlowxError('NODE_NOT_FOUND', owner
    ? `节点「${name}」所需插件「${owner.plugin}」已停用，请启用`
    : `节点「${name}」缺少运行插件`)
}

declare module '@flowx/kernel' {
  interface Context {
    nodes: NodesService
  }
}
