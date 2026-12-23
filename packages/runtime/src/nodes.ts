import type { Context, Disposer } from '@flowx/kernel'
import { z, type NodeDefinition, type NodeEffect } from '@flowx/sdk'

export type AnyNodeDefinition = NodeDefinition<any, any>

const EFFECTS: readonly NodeEffect[] = ['pure', 'idempotent', 'external']

export interface NodesService {
  readonly z: typeof z
  /** Effect-owned by the calling plugin; unregisters when that plugin unloads. */
  register(definition: AnyNodeDefinition): Disposer
  get(name: string): AnyNodeDefinition | undefined
  list(): AnyNodeDefinition[]
  /** Registered definitions together with their source plugin and built-in flag. */
  entries(): RegisteredNode[]
}

export interface RegisteredNode {
  definition: AnyNodeDefinition
  plugin: string
  builtin: boolean
}

export class NodesRegistry implements NodesService {
  readonly z = z
  private readonly ctx: Context
  private readonly registry = new Map<string, RegisteredNode>()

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

  get(name: string): AnyNodeDefinition | undefined {
    return this.registry.get(name)?.definition
  }

  list(): AnyNodeDefinition[] {
    return Array.from(this.registry.values(), entry => entry.definition)
  }

  entries(): RegisteredNode[] {
    return Array.from(this.registry.values(), entry => ({ ...entry }))
  }
}

declare module '@flowx/kernel' {
  interface Context {
    nodes: NodesService
  }
}
