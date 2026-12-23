/**
 * The flowx kernel: a deliberately small, self-written, Cordis-flavoured
 * context container.
 *
 * It knows about Context, services, inject, fibers/effects, events and plugin
 * config.  It knows nothing about workflows, nodes or the HTTP world.
 */

export type Disposer = () => void

export interface SafeParseResult {
  success: boolean
  data?: unknown
  error?: unknown
}

export interface ConfigSchemaLike {
  safeParse(value: unknown): SafeParseResult
}

export interface PluginLike {
  name?: string
  inject?: readonly string[]
  Config?: ConfigSchemaLike
  apply(ctx: Context, config: unknown): void
}

export interface FiberError {
  fiberId: string
  pluginName: string
  error: unknown
}

type FiberState = 'pending' | 'applying' | 'active' | 'failed' | 'disposed'
type Listener = (...args: any[]) => void

interface ServiceRecord {
  name: string
  value: unknown
  fiber: Fiber
}

let nextFiberId = 1

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

function normalizePlugin(plugin: PluginLike): PluginLike {
  if (!plugin || typeof plugin.apply !== 'function') {
    throw new TypeError('plugin must export an apply(ctx, config) function')
  }
  const inject = Array.isArray(plugin.inject) ? [...plugin.inject] : []
  for (const name of inject) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new TypeError('plugin inject entries must be non-empty service names')
    }
  }
  return { ...plugin, inject }
}

export class Fiber {
  readonly id: string
  readonly kernel: Kernel
  readonly parent: Fiber | undefined
  readonly plugin: PluginLike
  readonly inject: readonly string[]
  readonly config: unknown
  private context: Context

  get ctx(): Context {
    return this.context
  }

  state: FiberState = 'pending'
  error: unknown = undefined
  /** A failed cleanup can leave resources alive after disposal. */
  cleanupFailed = false

  private cleanups: Disposer[] = []

  constructor(kernel: Kernel, parent: Fiber | undefined, plugin: PluginLike, config: unknown) {
    this.id = `fiber-${nextFiberId++}`
    this.kernel = kernel
    this.parent = parent
    this.plugin = plugin
    this.inject = [...(plugin.inject ?? [])]
    this.config = config
    this.context = new Context(kernel, this)
  }

  get name(): string {
    return this.plugin.name ?? 'anonymous-plugin'
  }

  assertActive(owner: Context = this.ctx): void {
    if (owner !== this.ctx || (this.state !== 'applying' && this.state !== 'active')) {
      throw new Error(`cannot add an effect to an inactive fiber (${this.id})`)
    }
  }

  addCleanup(cleanup: Disposer): void {
    this.assertActive()
    this.cleanups.push(cleanup)
  }

  effect<T extends void | Disposer>(setup: () => T): Disposer {
    this.assertActive()
    const owner = this.ctx
    let result: void | Disposer
    try {
      result = setup()
    } catch (error) {
      this.kernel.reportError(this, error)
      throw error
    }
    const teardown: Disposer =
      typeof result === 'function' ? (result as Disposer) : () => undefined
    let done = false
    const disposer: Disposer = () => {
      if (done) return
      done = true
      teardown()
    }
    // Setup may synchronously cause its own scope to unload.
    if (this.ctx !== owner || this.state !== 'active' && this.state !== 'applying') disposer()
    else this.cleanups.push(disposer)
    return disposer
  }

  /** Unload this fiber's effects but keep it registered so it can re-apply. */
  stop(): void {
    if (this.state !== 'active' && this.state !== 'applying') return
    this.state = 'pending'
    this.runCleanups()
    // Old callbacks must not acquire resources in the next activation.
    this.context = new Context(this.kernel, this)
    this.kernel.requestResolve()
  }

  /** Permanently remove this fiber. */
  dispose(): void {
    if (this.state === 'disposed') return
    this.state = 'disposed'
    this.kernel.forgetFiber(this)
    this.runCleanups()
    this.kernel.requestResolve()
  }

  private runCleanups(): void {
    const cleanups = this.cleanups
    this.cleanups = []
    for (let index = cleanups.length - 1; index >= 0; index -= 1) {
      try {
        cleanups[index]!()
      } catch (error) {
        this.cleanupFailed = true
        this.kernel.reportError(this, error)
      }
    }
  }

  start(): void {
    if (this.state !== 'pending') return
    this.state = 'applying'
    const previous = this.kernel.currentFiber
    this.kernel.currentFiber = this
    try {
      const result = this.plugin.apply(this.ctx, this.config)
      if (isPromiseLike(result)) {
        throw new TypeError('plugin apply() must be synchronous; use ctx.effect for async resources')
      }
      if (this.state === 'applying') this.state = 'active'
    } catch (error) {
      this.state = 'failed'
      this.error = error
      this.runCleanups()
      this.kernel.reportError(this, error)
    } finally {
      this.kernel.currentFiber = previous
    }
    this.kernel.requestResolve()
  }
}

export interface PluginStorage {
  get(key: string): unknown
  set(key: string, value: unknown): void
  delete(key: string): void
  entries(prefix?: string): Array<[string, unknown]>
}

type StorageFactory = (ctx: Context) => PluginStorage
const storageInstance = Symbol('plugin storage')

export class Context {
  private [storageInstance]?: PluginStorage

  get storage(): PluginStorage {
    if (!this.kernel.storageFor) throw new Error('Plugin storage is unavailable in this kernel')
    return this[storageInstance] ??= this.kernel.storageFor(this)
  }

  readonly kernel: Kernel
  readonly fiber: Fiber
  readonly config: unknown

  constructor(kernel: Kernel, fiber: Fiber) {
    this.kernel = kernel
    this.fiber = fiber
    this.config = fiber.config

    // Service names are dynamic (ctx.nodes, ctx.workflows, ...), so resolve
    // unknown properties from the kernel service table.
    return new Proxy(this, {
      get(target, property, receiver) {
        if (typeof property === 'symbol') {
          return Reflect.get(target, property, receiver)
        }
        if (property in target) {
          return Reflect.get(target, property, receiver)
        }
        return kernel.getService(property)
      },
    })
  }

  get<T = unknown>(name: string): T | undefined {
    return this.kernel.getService<T>(name)
  }

  provide<T>(name: string, value: T): void {
    this.fiber.assertActive(this)
    this.kernel.provide(this.fiber, name, value)
  }

  effect<T extends void | Disposer>(setup: () => T): Disposer {
    this.fiber.assertActive(this)
    return this.fiber.effect(setup)
  }

  on(event: string, listener: Listener): Disposer {
    this.fiber.assertActive(this)
    const off = this.kernel.on(event, listener)
    this.fiber.addCleanup(off)
    return off
  }

  emit(event: string, ...args: unknown[]): void {
    this.kernel.emit(event, ...args)
  }

  plugin(plugin: PluginLike, config?: unknown): Fiber {
    this.fiber.assertActive(this)
    return this.kernel.createFiber(this.fiber, plugin, config, this)
  }

  dispose(): void {
    if (this.fiber.ctx === this) this.fiber.dispose()
  }
}

export class Kernel {
  readonly rootFiber: Fiber
  readonly rootContext: Context
  readonly errors: FiberError[] = []
  /**
   * The fiber whose apply() is on the stack.  Services use it so that a call
   * such as ctx.nodes.register() from a plugin's apply() is owned by that
   * plugin's fiber, not by the service provider's fiber.
   */
  currentFiber: Fiber | undefined = undefined

  private readonly services = new Map<string, ServiceRecord>()
  private readonly fibers = new Set<Fiber>()
  private readonly listeners = new Map<string, Set<Listener>>()
  private resolving = false
  private needsResolve = false
  private shuttingDown = false

  readonly storageFor?: StorageFactory

  constructor(storageFor?: StorageFactory) {
    this.storageFor = storageFor
    const rootPlugin: PluginLike = { name: 'root', inject: [], apply() {} }
    this.rootFiber = new Fiber(this, undefined, rootPlugin, undefined)
    this.rootFiber.state = 'active'
    this.rootContext = this.rootFiber.ctx
  }

  getService<T = unknown>(name: string): T | undefined {
    return this.services.get(name)?.value as T | undefined
  }

  hasService(name: string): boolean {
    return this.services.has(name)
  }

  serviceNames(): string[] {
    return [...this.services.keys()]
  }

  /** Metadata only. Do not expose plugin configuration or live service values. */
  pluginServices() {
    const services = [...this.services.values()]
    return [...this.fibers].map(fiber => ({
      name: fiber.name,
      state: fiber.state,
      requires: [...fiber.inject],
      provides: services.filter(service => service.fiber === fiber).map(service => service.name),
    }))
  }

  provide<T>(fiber: Fiber, name: string, value: T): void {
    if (this.services.has(name)) {
      throw new Error(`service "${name}" is already provided`)
    }
    const record: ServiceRecord = { name, value, fiber }
    fiber.addCleanup(() => {
      if (this.services.get(name) === record) {
        this.services.delete(name)
        this.requestResolve()
      }
    })
    this.services.set(name, record)
    this.requestResolve()
  }

  createFiber(parent: Fiber | undefined, plugin: PluginLike, config: unknown, owner = parent?.ctx): Fiber {
    const normalized = normalizePlugin(plugin)
    let parsedConfig = config
    if (normalized.Config && typeof normalized.Config.safeParse === 'function') {
      const result = normalized.Config.safeParse(config)
      if (!result.success) {
        throw new Error(
          `invalid config for plugin "${normalized.name ?? 'anonymous'}": ${errorMessage(result.error)}`,
        )
      }
      parsedConfig = result.data
    }

    parent?.assertActive(owner)
    const fiber = new Fiber(this, parent, normalized, parsedConfig)
    this.fibers.add(fiber)
    if (parent) {
      parent.addCleanup(() => fiber.dispose())
    }
    this.requestResolve()
    return fiber
  }

  forgetFiber(fiber: Fiber): void {
    this.fibers.delete(fiber)
  }

  on(event: string, listener: Listener): Disposer {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(event)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.listeners.delete(event)
    }
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event)
    if (!set) return
    for (const listener of [...set]) {
      try {
        listener(...args)
      } catch (error) {
        console.error(`[flowx] listener for "${event}" threw:`, error)
      }
    }
  }

  reportError(fiber: Fiber, error: unknown): void {
    this.errors.push({ fiberId: fiber.id, pluginName: fiber.name, error })
    console.error(`[flowx] plugin "${fiber.name}" (${fiber.id}) failed:`, error)
  }

  requestResolve(): void {
    if (this.shuttingDown) return
    if (this.resolving) {
      this.needsResolve = true
      return
    }
    this.resolve()
  }

  private dependenciesReady(fiber: Fiber): boolean {
    for (const name of fiber.inject) {
      if (!this.services.has(name)) return false
    }
    return true
  }

  /**
   * Reconcile fibers until stable.  Providers that appear make consumers
   * start; a missing dependency stops the consumer and cascades to its own
   * services.  When the dependency comes back the same fiber re-applies.
   */
  resolve(): void {
    if (this.resolving) {
      this.needsResolve = true
      return
    }
    this.resolving = true
    try {
      let guard = 0
      do {
        this.needsResolve = false
        for (const fiber of [...this.fibers]) {
          if (fiber.state === 'pending') {
            if (this.dependenciesReady(fiber)) fiber.start()
          } else if (fiber.state === 'active') {
            if (!this.dependenciesReady(fiber)) fiber.stop()
          }
        }
        guard += 1
        if (guard > 1000) {
          throw new Error('kernel resolve loop did not converge')
        }
      } while (this.needsResolve)
    } finally {
      this.resolving = false
    }
  }

  shutdown(): void {
    this.shuttingDown = true
    for (const fiber of [...this.fibers]) {
      try {
        fiber.dispose()
      } catch (error) {
        console.error('[flowx] error while disposing plugin:', error)
      }
    }
    try {
      this.rootFiber.dispose()
    } catch (error) {
      console.error('[flowx] error while disposing root context:', error)
    }
    this.services.clear()
    this.listeners.clear()
    this.shuttingDown = false
  }
}

export function createKernel(storageFor?: StorageFactory): Kernel {
  return new Kernel(storageFor)
}
