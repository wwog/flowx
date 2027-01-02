/** Plugin lifetimes, injected services and events shared by the host. */
export type Disposer = () => void

/** A wall-clock deadline can outlive a single Node timer or a clock adjustment. */
export function atDeadline(deadline: number, wake: () => void): Disposer {
  if (!Number.isFinite(deadline)) throw new RangeError('invalid deadline')
  let timer: NodeJS.Timeout
  function arm() {
    timer = setTimeout(() => {
      if (Date.now() < deadline) arm()
      else wake()
    }, Math.min(2_147_483_647, Math.max(1, deadline - Date.now()))).unref()
  }
  arm()
  return () => clearTimeout(timer)
}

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

type FiberState = 'pending' | 'applying' | 'active' | 'stopping' | 'failed' | 'disposed'
type Listener = (...args: any[]) => void

interface ServiceRecord {
  value: unknown
  fiber: Fiber
}

let nextFiberId = 1

/** Host imports and direct registrations must agree on what can be scheduled. */
export function pluginEntry(name: string | undefined, entry: { apply?: unknown; inject?: unknown }): PluginLike {
  if (typeof entry?.apply !== 'function') throw new TypeError(`plugin "${name}" must export apply(ctx, config)`)
  const { inject = [] } = entry
  const names = Array.isArray(inject) && [...inject]
  if (!names || names.some(key => typeof key !== 'string' || !key)) {
    throw new TypeError(`plugin "${name}" inject must be an array of service names`)
  }
  return { name, apply: entry.apply as PluginLike['apply'], inject: Object.freeze(names) }
}

export class Fiber {
  readonly order = nextFiberId++
  readonly id = `fiber-${this.order}`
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

  private readonly cleanups = new Set<Disposer>()

  constructor(kernel: Kernel, parent: Fiber | undefined, plugin: PluginLike, config: unknown) {
    this.kernel = kernel
    this.parent = parent
    this.plugin = plugin
    this.inject = plugin.inject ?? []
    parent?.cleanups.add(this.dispose)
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

  effect<T extends void | Disposer>(setup: () => T, owner = this.ctx): Disposer {
    this.assertActive(owner)
    const teardown = setup()
    if (typeof teardown !== 'function') return () => {}
    // A setup may synchronously dispose its own context.
    if (this.ctx !== owner || this.state !== 'active' && this.state !== 'applying') {
      teardown()
      return () => {}
    }
    const release = () => {
      if (this.cleanups.delete(release)) teardown()
    }
    this.cleanups.add(release)
    return release
  }

  /** Unload this fiber's effects but keep it registered so it can re-apply. */
  stop(): void {
    if (this.state !== 'active' && this.state !== 'applying') return
    // Removing a service may synchronously call resolve during teardown.
    this.state = 'stopping'
    this.runCleanups()
    if (this.state !== 'stopping') return
    this.context = new Context(this.kernel, this)
    this.state = 'pending'
    this.kernel.resolve([this])
  }

  /** Permanently remove this fiber. */
  readonly dispose = (): void => {
    if (this.state === 'disposed') return
    this.parent?.cleanups.delete(this.dispose)
    this.state = 'disposed'
    this.kernel.forgetFiber(this)
    this.runCleanups()
  }

  private runCleanups(): void {
    for (const release of [...this.cleanups].reverse()) {
      try {
        release()
      } catch (error) {
        this.cleanupFailed = true
        this.kernel.reportError(this, error)
      }
    }
  }

  private fail(error: unknown) {
    // apply() may already have disposed the fiber or stopped it for reactivation.
    if (this.state !== 'disposed') this.state = 'failed'
    this.error = error
    this.runCleanups()
    this.kernel.reportError(this, error)
  }

  start(): void {
    if (this.state !== 'pending') return
    this.state = 'applying'
    const previous = this.kernel.currentFiber
    this.kernel.currentFiber = this
    try {
      const result: unknown = this.plugin.apply(this.ctx, this.config)
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => {})
        throw new TypeError('plugin apply() must be synchronous; use ctx.effect for async resources')
      }
      if (this.state === 'applying') this.state = 'active'
    } catch (error) {
      this.fail(error)
    } finally {
      this.kernel.currentFiber = previous
    }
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
        if (typeof property === 'symbol' || property in target) return Reflect.get(target, property, receiver)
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
    return this.fiber.effect(setup, this)
  }

  on(event: string, listener: Listener): Disposer {
    return this.effect(() => this.kernel.on(event, listener))
  }

  emit(event: string, ...args: unknown[]): void {
    this.kernel.emit(event, ...args)
  }

  plugin(plugin: PluginLike, config?: unknown): Fiber {
    this.fiber.assertActive(this)
    return this.kernel.createFiber(this, plugin, config)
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
  private readonly listeners = new Map<string, Map<Disposer, Listener>>()
  private readonly consumers = new Map<string, Set<Fiber>>()
  private readonly queue = new Set<Fiber>()
  private readonly withdrawals = new Set<Fiber>()
  private resolving = false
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
    const byFiber = new Map([...this.fibers].map(fiber => [fiber, {
      name: fiber.name, state: fiber.state, requires: [...fiber.inject],
      provides: [] as string[], dependents: [] as string[],
    }]))
    for (const [name, { fiber }] of this.services) byFiber.get(fiber)?.provides.push(name)
    for (const [fiber, plugin] of byFiber) {
      const providers = new Set(plugin.requires.map(name => this.services.get(name)?.fiber))
      for (const owner of providers) {
        if (owner && owner !== fiber) byFiber.get(owner)?.dependents.push(plugin.name)
      }
    }
    return [...byFiber.values()]
  }

  provide<T>(fiber: Fiber, name: string, value: T): void {
    if (this.services.has(name)) {
      throw new Error(`service "${name}" is already provided`)
    }
    const record = { value, fiber }
    fiber.effect(() => () => {
      if (this.services.get(name) === record) {
        this.services.delete(name)
        this.resolve(this.consumers.get(name) ?? [], true)
      }
    })
    this.services.set(name, record)
    this.resolve(this.consumers.get(name) ?? [])
  }

  createFiber(owner: Context, plugin: PluginLike, config: unknown): Fiber {
    const normalized = { ...plugin, ...pluginEntry(plugin?.name, plugin) }
    let parsedConfig = config
    if (normalized.Config && typeof normalized.Config.safeParse === 'function') {
      const result = normalized.Config.safeParse(config)
      if (!result.success) {
        throw new Error(
          `invalid config for plugin "${normalized.name ?? 'anonymous'}": ${result.error instanceof Error ? result.error.message : String(result.error)}`,
        )
      }
      parsedConfig = result.data
    }

    owner.fiber.assertActive(owner)
    const fiber = new Fiber(this, owner.fiber, normalized, parsedConfig)
    this.fibers.add(fiber)
    for (const name of fiber.inject) {
      if (!this.consumers.has(name)) this.consumers.set(name, new Set())
      this.consumers.get(name)!.add(fiber)
    }
    this.resolve([fiber])
    return fiber
  }

  forgetFiber(fiber: Fiber): void {
    this.fibers.delete(fiber)
    this.queue.delete(fiber)
    this.withdrawals.delete(fiber)
    for (const name of fiber.inject) {
      const consumers = this.consumers.get(name)
      if (consumers?.delete(fiber) && !consumers.size) this.consumers.delete(name)
    }
  }

  on(event: string, listener: Listener): Disposer {
    // Each owner releases only its own registration. Dispatch still deduplicates callbacks.
    const subscriptions = this.listeners.get(event) ?? new Map<Disposer, Listener>()
    const off = () => {
      if (subscriptions.delete(off) && !subscriptions.size && this.listeners.get(event) === subscriptions) {
        this.listeners.delete(event)
      }
    }
    subscriptions.set(off, listener)
    this.listeners.set(event, subscriptions)
    return off
  }

  emit(event: string, ...args: unknown[]): void {
    const subscriptions = this.listeners.get(event)
    if (!subscriptions) return
    for (const listener of new Set(subscriptions.values())) {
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

  applyingFiber(action: string): Fiber {
    if (this.currentFiber?.state !== 'applying') {
      throw new Error(action + ' must be called from a plugin apply()')
    }
    return this.currentFiber
  }

  // A withdrawal invalidates the current activation even if a replacement
  // arrives before its turn. Each batch preserves plugin registration order.
  resolve(changed: Iterable<Fiber> = this.fibers, withdrawn = false): void {
    if (this.shuttingDown) return
    for (const fiber of changed) {
      this.queue.add(fiber)
      if (withdrawn && (fiber.state === 'active' || fiber.state === 'applying')) this.withdrawals.add(fiber)
    }
    if (this.resolving || !this.queue.size) return
    this.resolving = true
    // A finite chain of first activations always converges. Only batches
    // that restart instances or create more plugins can extend it indefinitely.
    const started = new Set<Fiber>()
    let extensions = 0
    try {
      while (this.queue.size) {
        const before = nextFiberId
        let restarted = false
        // Stopping a provider can withdraw another service. Drain that entire
        // chain before an earlier-registered consumer can run against stale data.
        while (this.withdrawals.size) {
          const batch = [...this.withdrawals].sort((a, b) => a.order - b.order)
          this.withdrawals.clear()
          for (const fiber of batch) fiber.stop()
        }
        for (const fiber of [...this.queue].sort((a, b) => a.order - b.order)) {
          if (this.withdrawals.size) break
          this.queue.delete(fiber)
          if (fiber.state === 'pending' && fiber.inject.every(name => this.services.has(name))) {
            if (started.has(fiber)) restarted = true
            started.add(fiber)
            fiber.start()
          }
        }
        if ((restarted || nextFiberId !== before) && ++extensions > 1000) {
          throw new Error('kernel resolve loop did not converge')
        }
      }
    } finally {
      this.queue.clear()
      this.withdrawals.clear()
      this.resolving = false
    }
  }

  shutdown(): void {
    this.shuttingDown = true
    for (const fiber of [...this.fibers, this.rootFiber]) fiber.dispose()
    this.services.clear()
    this.listeners.clear()
    this.shuttingDown = false
  }
}

export function createKernel(storageFor?: StorageFactory): Kernel {
  return new Kernel(storageFor)
}
