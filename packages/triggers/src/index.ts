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

export interface TriggersService {
  register(descriptor: TriggerDescriptor): Disposer
  get(name: string): TriggerDescriptor | undefined
  list(): TriggerDescriptor[]
}

export class TriggersRegistry implements TriggersService {
  private readonly ctx: Context
  private readonly registry = new Map<string, TriggerDescriptor>()

  constructor(ctx: Context) {
    this.ctx = ctx
  }

  register(descriptor: TriggerDescriptor): Disposer {
    if (!descriptor || typeof descriptor !== 'object') {
      throw new TypeError('trigger descriptor must be an object')
    }
    if (typeof descriptor.name !== 'string' || descriptor.name.length === 0) {
      throw new TypeError('trigger descriptor needs a non-empty name')
    }
    if (this.registry.has(descriptor.name)) {
      throw new Error(`trigger "${descriptor.name}" is already registered`)
    }
    const caller = this.ctx.kernel.currentFiber
    if (!caller || caller.state !== 'applying') {
      throw new Error('ctx.triggers.register must be called from a plugin apply()')
    }
    return caller.ctx.effect(() => {
      this.registry.set(descriptor.name, descriptor)
      return () => {
        if (this.registry.get(descriptor.name) === descriptor) {
          this.registry.delete(descriptor.name)
        }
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
