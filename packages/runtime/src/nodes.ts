import type { Context, Disposer } from '@flowx/kernel'
import type { NodeDefinition, NodeEffect } from '@flowx/sdk'

export type AnyNodeDefinition = NodeDefinition<any, any>

const EFFECTS: readonly NodeEffect[] = ['pure', 'idempotent', 'external']

export interface NodesService {
  /** Effect-owned by the calling plugin; unregisters when that plugin unloads. */
  register(definition: AnyNodeDefinition): Disposer
  get(name: string): AnyNodeDefinition | undefined
  list(): AnyNodeDefinition[]
}

export class NodesRegistry implements NodesService {
  private readonly ctx: Context
  private readonly registry = new Map<string, AnyNodeDefinition>()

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

    const caller = this.ctx.kernel.currentFiber
    if (!caller || caller.state !== 'applying') {
      throw new Error(`ctx.nodes.register must be called from a plugin apply()`)
    }
    if (this.registry.has(definition.name)) {
      throw new Error(`node type "${definition.name}" is already registered`)
    }

    return caller.ctx.effect(() => {
      this.registry.set(definition.name, definition)
      return () => {
        if (this.registry.get(definition.name) === definition) {
          this.registry.delete(definition.name)
        }
      }
    })
  }

  get(name: string): AnyNodeDefinition | undefined {
    return this.registry.get(name)
  }

  list(): AnyNodeDefinition[] {
    return [...this.registry.values()]
  }
}

declare module '@flowx/kernel' {
  interface Context {
    nodes: NodesService
  }
}
