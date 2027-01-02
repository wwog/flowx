import type { Context, Disposer } from '@flowx/kernel'

export interface TriggerDescriptor {
  /** Unique name such as "webhook.bugfix". */
  name: string
  title?: string
  description?: string
  /** Name of the plugin that owns this trigger, when known. */
  plugin?: string
  /** Non-secret description of the trigger configuration for UIs/diagnostics. */
  config?: unknown
}

export type TriggersService = Pick<TriggersRegistry, 'register' | 'get' | 'list'>

export class TriggersRegistry {
  private readonly ctx: Context
  private readonly registry = new Map<string, TriggerDescriptor>()

  constructor(ctx: Context) {
    this.ctx = ctx
  }

  register(descriptor: TriggerDescriptor): Disposer {
    if (!descriptor || typeof descriptor !== 'object') {
      throw new TypeError('trigger descriptor must be an object')
    }
    const registration = Object.freeze({ ...descriptor })
    const { name } = registration
    if (typeof name !== 'string' || !name) throw new TypeError('trigger descriptor needs a non-empty name')
    if (this.registry.has(name)) throw new Error(`trigger "${name}" is already registered`)
    const caller = this.ctx.kernel.applyingFiber('ctx.triggers.register')
    return caller.ctx.effect(() => {
      this.registry.set(name, registration)
      return () => {
        if (this.registry.get(name) === registration) this.registry.delete(name)
      }
    })
  }

  get(name: string): TriggerDescriptor | undefined {
    return this.registry.get(name)
  }

  list(): TriggerDescriptor[] {
    return [...this.registry.values()]
  }
}

declare module '@flowx/kernel' {
  interface Context {
    /** Optional service: only present when flowx-triggers is enabled. */
    triggers?: TriggersService
  }
}

export const inject: string[] = []

export function apply(ctx: Context): void {
  ctx.provide('triggers', new TriggersRegistry(ctx))
}
