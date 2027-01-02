/**
 * flowx browser client kernel.
 *
 * This is deliberately a small, dependency-free ES module.  It provides the
 * browser-side context/services/inject/effect layer and the slot registry;
 * all product UI lives in client plugins.
 */

function kernelText(zh, en) {
  return globalThis.document?.documentElement.lang === 'en-US' ? en : zh
}

function disposeViews(disposers) {
  for (const dispose of [...disposers]) {
    try {
      dispose()
    } catch (error) {
      console.error('[flowx client] view dispose failed:', error)
    }
  }
}

function appendView(container, value, entry, mounted, hooks) {
  if (value == null || value === false) return
  if (Array.isArray(value)) {
    for (const item of value) appendView(container, item, entry, mounted, hooks)
  } else if (value instanceof Node) {
    container.appendChild(value)
  } else if (typeof value === 'object' && 'node' in value) {
    // A mount belongs to both the registration and the target container.
    // Unloading either releases just this instance, exactly once.
    const lifecycle = hooks && (value.activate || value.deactivate)
    if (lifecycle) hooks.add(value)
    if (lifecycle || typeof value.dispose === 'function') {
      const dispose = () => {
        if (!mounted.delete(dispose)) return
        entry.disposers.delete(dispose)
        hooks?.delete(value)
        value.dispose?.()
      }
      mounted.add(dispose)
      entry.disposers.add(dispose)
    }
    appendView(container, value.node, entry, mounted, hooks)
  } else {
    container.appendChild(document.createTextNode(String(value)))
  }
}

function cachePolicy(value) {
  return value === 'pinned' || value === 'disposable' ? value : 'default'
}

function notifyViews(entry, method, props) {
  for (const view of entry.hooks) {
    const failed = error => console.error(`[flowx client] slot "${entry.name}" ${method} failed:`, error)
    try {
      const result = view[method]?.(props)
      if (result?.then) Promise.resolve(result).catch(failed)
    } catch (error) {
      failed(error)
    }
  }
}

// Detached scroll containers can lose their offsets in WebKit. Restore them
// synchronously, before activation can request a different destination.
function rememberScroll(roots) {
  const positions = []
  function remember(node) {
    const { scrollTop, scrollLeft } = node
    if (scrollTop || scrollLeft) positions.push([node, scrollTop, scrollLeft])
  }
  for (const root of roots) {
    remember(root)
    root.querySelectorAll('*').forEach(remember)
  }
  return () => {
    for (const [node, top, left] of positions) {
      if (!node.isConnected) continue
      node.scrollTop = top
      node.scrollLeft = left
    }
  }
}

// One cache owns a container. Slot registration still owns each individual
// mount, including views currently parked outside the document.
class ViewCache {
  constructor(slots, container, limit, reserved) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Invalid view cache limit')
    this.slots = slots
    this.container = container
    this.limit = limit
    this.reserved = new Map(reserved)
    this.pinLimit = limit - this.reserved.size - 1
    if (this.pinLimit < 0) throw new RangeError('Reserve one slot for navigation')
    this.entries = new Map()
    this.declarations = new Map()
    this.pinRequests = new Set()
    this.off = slots.onChange(name => this.remove(name))
  }

  // A reservation is bound to both the slot and its defining plugin. Other
  // permanent pins are granted in request order, even before the first visit.
  effective(name, policy) {
    if (policy !== 'pinned' || !this.pinRequests.has(name)) return policy
    let granted = 0
    for (const slot of this.pinRequests) {
      if (granted === this.pinLimit) break
      if (slot === name) return 'pinned'
      granted++
    }
    return 'default'
  }

  syncPin(name, policy) {
    if (policy !== 'pinned') {
      this.pinRequests.delete(name)
      return
    }
    if (this.pinRequests.has(name)) return
    if (this.reserved.has(name) && this.reserved.get(name) === this.slots.records.get(name)?.owner) return
    this.pinRequests.add(name)
    if (this.pinRequests.size > this.pinLimit) {
      console.warn(`[flowx client] slot "${name}" is using default LRU caching until a permanent pin is available`)
    }
  }

  declare(name, value) {
    const policy = cachePolicy(value)
    this.declarations.set(name, policy)
    this.syncPin(name, policy)
    return () => {
      this.declarations.delete(name)
      this.pinRequests.delete(name)
      this.remove(name)
    }
  }

  describeViews() {
    const plugins = new Map()
    for (const { name, views } of this.slots.records.values()) {
      const declared = this.declarations.get(name)
      const requested = this.entries.get(name)?.policy ?? declared
      for (const owner of new Set(views.map(view => view.owner))) {
        if (!plugins.has(owner)) plugins.set(owner, [])
        plugins.get(owner).push({ slot: name, declared, requested, cache: this.effective(name, requested) })
      }
    }
    return plugins
  }

  remove(name) {
    const entry = this.entries.get(name)
    if (!entry) return
    this.entries.delete(name)
    const declared = this.declarations.get(name)
    this.syncPin(name, declared)
    if (this.current === entry) this.detach(entry, false)
    disposeViews(entry.mounted)
    // A late release function may still reference this entry after forced unload.
    entry.fragment.replaceChildren()
    entry.companions.length = 0
    entry.props = entry.restore = undefined
    if (declared && entry.policy !== declared) this.slots.kernel.emit('view-cache-changed')
  }

  // The instance table follows visit order. Only background default pages
  // compete for eviction. Releasing a lock never counts as a visit.
  collect() {
    if (this.switching) return
    for (const entry of this.entries.values()) {
      if (entry !== this.current && entry.page.cache === 'disposable') this.remove(entry.name)
    }
    for (const candidate of this.entries.values()) {
      if (this.entries.size <= this.limit) break
      if (candidate !== this.current && candidate.page.cache === 'default') this.remove(candidate.name)
    }
  }

  create(name, policy) {
    const entry = {
      name, policy: cachePolicy(policy), pins: 0, hooks: new Set(), mounted: new Set(),
      fragment: this.container.ownerDocument.createDocumentFragment(), companions: [],
    }
    this.syncPin(name, entry.policy)
    const cache = this
    entry.page = {
      get active() { return cache.current === entry },
      get cache() { return entry.pins ? 'pinned' : cache.effective(name, entry.policy) },
      setCache(value) {
        if (cache.entries.get(name) !== entry) return
        const next = cachePolicy(value)
        if (entry.policy === next) return
        entry.policy = next
        cache.syncPin(name, next)
        cache.collect()
        if (cache.entries.get(name) === entry) cache.slots.kernel.emit('view-cache-changed')
      },
      pin() {
        entry.pins++
        let released = false
        return () => {
          if (released) return
          released = true
          entry.pins--
          if (cache.entries.get(name) === entry) cache.collect()
        }
      },
    }
    return entry
  }

  activate(entry, target, initial) {
    entry.visit?.abort()
    entry.visit = new AbortController()
    notifyViews(entry, 'activate', { target, initial, signal: entry.visit.signal })
  }

  detach(entry, keep) {
    this.current = undefined
    entry.visit?.abort()
    entry.visit = undefined
    notifyViews(entry, 'deactivate')
    if (keep && entry.page.cache !== 'disposable') {
      entry.restore = rememberScroll([this.container, ...entry.companions.map(item => item.node)])
      while (this.container.firstChild) entry.fragment.appendChild(this.container.firstChild)
    } else this.container.replaceChildren()
    // This scrollport is shared by all views, unlike their detached children.
    this.container.scrollTop = this.container.scrollLeft = 0
    for (const { node } of entry.companions) node.remove()
  }

  show(name, { cache, target, setup } = {}) {
    if (!this.off) throw new Error('View cache is disposed')
    if (this.switching) throw new Error('Cannot switch views during deactivation')
    const previous = this.current
    if (previous?.name === name) {
      if (target !== undefined) this.activate(previous, target, false)
      return previous.props
    }
    // Deactivation may synchronously release a lock on the destination.
    // Defer collection until the new foreground page is protected.
    if (previous) {
      this.switching = true
      try { this.detach(previous, true) }
      finally { this.switching = false }
    }
    const saved = this.entries.get(name)
    const entry = this.current = saved || this.create(name, this.declarations.get(name) ?? cache)
    this.entries.delete(name)
    this.entries.set(name, entry)
    this.collect()
    if (saved) {
      for (const { parent, node } of entry.companions) parent.append(node)
      this.container.append(entry.fragment)
      entry.restore()
      entry.restore = undefined
    } else {
      // Extra roots (e.g. a navigation sidebar) share the primary view's lifetime.
      const attach = (parent, node) => {
        entry.companions.push({ parent, node })
        parent.append(node)
      }
      entry.props = { ...setup?.(attach), page: entry.page }
      this.slots.mount(this.container, name, { ...entry.props, target }, entry.mounted, entry.hooks)
    }
    this.activate(entry, target, !saved)
    return entry.props
  }

  dispose() {
    this.off?.()
    this.off = undefined
    this.declarations.clear()
    this.pinRequests.clear()
    for (const name of this.entries.keys()) this.remove(name)
  }
}

class SlotRegistry {
  constructor(kernel) {
    this.kernel = kernel
    this.records = new Map()
    this.listeners = new Set()
    this.rendered = new WeakMap()
  }

  caller() {
    const context = this.kernel.currentContext
    if (!context) {
      throw new Error('ctx.slots methods must be called from a plugin apply()')
    }
    return context
  }

  define(name) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new TypeError('slot name must be a non-empty string')
    }
    const caller = this.caller()
    if (this.records.has(name)) throw new Error(`slot "${name}" is already defined`)
    const record = { name, views: [], owner: caller.pluginName }
    this.records.set(name, record)
    caller.effect(() => () => {
      if (this.records.get(name) === record) {
        for (const entry of record.views.splice(0)) disposeViews(entry.disposers)
        this.records.delete(name)
        this.notify(name)
      }
    })
    return record
  }

  register(name, view) {
    const caller = this.caller()
    const record = this.records.get(name)
    if (!record) throw new Error(`slot "${name}" is not defined`)
    if (typeof view !== 'function') throw new TypeError('slot view must be a function')
    const entry = { view, owner: caller.pluginName, disposers: new Set() }
    record.views.push(entry)
    this.notify(name)
    caller.effect(() => () => {
      const index = record.views.indexOf(entry)
      if (index >= 0) {
        record.views.splice(index, 1)
        disposeViews(entry.disposers)
        this.notify(name)
      }
    })
    return entry
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  notify(name) {
    for (const listener of [...this.listeners]) {
      try {
        listener(name)
      } catch (error) {
        console.error('[flowx client] slot listener failed:', error)
      }
    }
  }

  // A plugin depends on both the services it injects and the slots it fills.
  dependents() {
    const users = new Map()
    function add(owner, name) {
      if (!owner || owner === name) return
      if (!users.has(owner)) users.set(owner, new Set())
      users.get(owner).add(name)
    }
    for (const [name, plugin] of this.kernel.plugins) {
      for (const service of plugin.inject) add(this.kernel.services.get(service)?.owner, name)
    }
    for (const slot of this.records.values()) {
      for (const view of slot.views) add(slot.owner, view.owner)
    }
    return users
  }

  /** Current browser registrations and direct dependents, without live objects. */
  describePlugin(name) {
    const { plugins, services } = this.kernel
    const plugin = plugins.get(name)
    if (!plugin) return undefined
    const records = [...this.records.values()]
    return {
      requires: [...plugin.inject],
      provides: [...services].filter(([, service]) => service.owner === name).map(([key]) => key),
      views: records.filter(slot => slot.views.some(view => view.owner === name)).map(slot => slot.name),
      slots: records.filter(slot => slot.owner === name).map(slot => slot.name),
      dependents: [...(this.dependents().get(name) ?? [])],
    }
  }

  /** Replace `container` with the views registered for `name`. */
  renderInto(container, name, props) {
    const previous = this.rendered.get(container)
    if (previous) {
      disposeViews(previous)
      this.rendered.delete(container)
    }
    container.replaceChildren()
    const rendered = new Set()
    this.mount(container, name, props, rendered)
    if (rendered.size > 0) this.rendered.set(container, rendered)
  }

  createViewCache(container, limit = 8, reserved = []) {
    return new ViewCache(this, container, limit, reserved)
  }

  mount(container, name, props, rendered, hooks) {
    const record = this.records.get(name)
    if (!record) return
    for (const entry of [...record.views]) {
      try {
        appendView(container, entry.view(props), entry, rendered, hooks)
      } catch (error) {
        console.error(`[flowx client] slot "${name}" view failed:`, error)
        const message = document.createElement('pre')
        message.className = 'flowx-error'
        message.textContent = kernelText('视图渲染失败：', 'Could not render the view: ') + (error instanceof Error ? error.message : String(error))
        container.appendChild(message)
      }
    }
  }

  names() {
    return [...this.records.keys()]
  }
}

// Serialize a plugin's requests so an earlier write cannot overtake a later one.
function clientStorage(plugin, on) {
  const path = '/flowx/storage/' + encodeURIComponent(plugin)
  let pending
  function request(method, key, value) {
    async function run() {
      const url = key === undefined ? path : path + '?key=' + encodeURIComponent(key)
      const response = await fetch(url, {
        method, body,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        keepalive: method !== 'GET' && (!body || new Blob([body]).size < 65536),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error?.message || kernelText('保存或读取插件数据失败', 'Unable to read or save plugin data'))
      return data
    }
    // Take a snapshot before waiting for previous requests, including on pagehide.
    const body = method === 'PUT' ? JSON.stringify({ value }) : undefined
    const result = pending ? pending.then(run) : run()
    const done = () => { if (pending === tail) pending = undefined }
    const tail = result.then(done, done)
    pending = tail
    return result
  }
  function check(key) {
    if (typeof key !== 'string' || !key) throw new TypeError('Storage key must be a non-empty string')
    return key
  }
  return {
    async get(key) { return (await request('GET', check(key))).value },
    async entries() { return (await request('GET')).entries },
    async set(key, value) { await request('PUT', check(key), value) },
    async delete(key) { await request('DELETE', check(key)) },
    onChange(listener) {
      return on('storage', change => {
        if (!change.plugin || change.plugin === plugin) listener(change.key)
      })
    },
  }
}

// A listener without SSE returns batches of named events on the same routes.
// Reconnect from a new snapshot if the poll expired or a response was lost.
class PollEvents extends EventTarget {
  constructor(url) {
    super()
    this.url = url
    this.closed = false
    void this.read()
  }

  async read() {
    let id
    while (!this.closed) {
      // The server flushes within 12s. A stalled tunnel can leave fetch
      // pending even after the server has discarded the subscription.
      const controller = this.controller = new AbortController()
      const { signal } = controller
      this.timeout = setTimeout(() => controller.abort(), 30_000)
      try {
        const response = await fetch(this.url, { signal, headers: id ? { 'x-flowx-events': id } : {} })
        if (response.status === 204) return
        if (!response.ok) throw new Error('Event poll failed')
        const batch = await response.json()
        id = batch.id
        for (const [type, data] of batch.events) {
          if (signal.aborted) return
          this.dispatchEvent(new MessageEvent(type, { data }))
        }
        if (batch.closed) return
      } catch {
        if (!this.closed) {
          this.timer = setTimeout(() => this.read(), 2000)
          this.onerror?.()
        }
        return
      } finally {
        clearTimeout(this.timeout)
      }
    }
  }

  close() {
    this.closed = true
    this.controller.abort()
    clearTimeout(this.timeout)
    clearTimeout(this.timer)
  }
}

// Resolve before importing any views, including plugins that do not use the shell.
function installLocale(kernel) {
  const preferences = kernel.manifest.preferences ??= {}
  let preference, current
  const valid = value => value === 'zh' || value === 'en' || value === 'system'
  function apply(value) {
    const next = valid(value) ? value : 'zh'
    const languages = window.navigator.languages?.length ? window.navigator.languages : [window.navigator.language]
    const language = next === 'system'
      ? languages.map(tag => tag?.toLowerCase().split(/[-_]/)[0]).find(id => id === 'zh' || id === 'en') ?? 'en'
      : next
    if (preference === next && current === language) return
    const previous = current
    preference = next
    current = language
    document.documentElement.lang = language === 'en' ? 'en-US' : 'zh-CN'
    document.getElementById('flowx-splash')?.setAttribute('aria-label', kernelText('跳过开屏动画', 'Skip intro'))
    if (previous) kernel.emit('locale/change', language, previous)
  }
  apply(preferences.locale)
  const storage = clientStorage('ui-shell', kernel.on.bind(kernel))
  const writes = new Set()
  const follow = () => apply(preference)
  window.addEventListener('languagechange', follow)
  kernel.disposeLocale = () => window.removeEventListener('languagechange', follow)
  kernel.on('storage', change => {
    if (!change.preferences) return
    if (change.plugin === 'ui-shell' && change.key === 'locale') {
      // A local change can be echoed before its PUT returns. A later window's
      // change must remain authoritative when that older request completes.
      for (const write of writes) {
        if (write.value === change.preferences.locale) {
          write.echoed = true
          break
        }
      }
    }
    apply(change.preferences.locale)
  })
  const locale = {
    get current() { return current },
    get preference() { return preference },
    get tag() { return document.documentElement.lang },
    translator(plugin) {
      const translate = kernel.plugins.get(plugin)?.module.translate
      return typeof translate === 'function' ? translate : undefined
    },
    resolveText(value) {
      if (typeof value === 'string') return value
      return [value?.[current], value?.zh, value?.en].find(text => typeof text === 'string') ?? ''
    },
    async set(value) {
      if (!valid(value)) throw new RangeError('Unknown language preference')
      const write = { value, echoed: false }
      writes.add(write)
      try {
        await storage.set('locale', value)
        if (!write.echoed) {
          kernel.manifest.preferences.locale = value
          apply(value)
        }
      } finally {
        writes.delete(write)
      }
    },
  }
  kernel.services.set('locale', { value: Object.freeze(locale) })
}

class ClientKernel {
  constructor(manifest, root, load) {
    this.load = load
    this.manifest = manifest
    if (manifest.pollEvents) this.EventSource = PollEvents
    this.root = root
    this.services = new Map()
    this.listeners = new Map()
    this.currentContext = undefined
    this.plugins = new Map()
    this.slots = undefined
    this.generation = 0
    this.eventSource = undefined
    this.reloadQueue = Promise.resolve()
  }

  get(name) {
    return this.services.get(name)?.value
  }

  on(event, listener) {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (!set.size && this.listeners.get(event) === set) this.listeners.delete(event)
    }
  }

  emit(event, ...args) {
    const set = this.listeners.get(event)
    if (!set) return
    for (const listener of [...set]) {
      try {
        listener(...args)
      } catch (error) {
        console.error(`[flowx client] listener for "${event}" failed:`, error)
      }
    }
  }

  createContext(pluginName) {
    const kernel = this
    const cleanups = new Set()
    let active = true
    const base = {
      pluginName,
      manifest: this.manifest,
      root: this.root,
      effect(setup) {
        if (!active) throw new Error(`inactive client plugin "${pluginName}"`)
        const teardown = setup()
        if (typeof teardown !== 'function') return () => {}
        const release = () => {
          if (cleanups.delete(release)) teardown()
        }
        cleanups.add(release)
        if (!active) release()
        return release
      },
      provide(name, value) {
        base.effect(() => {
          if (kernel.services.has(name)) throw new Error(`client service "${name}" is already provided`)
          const record = { owner: pluginName, value }
          kernel.services.set(name, record)
          return () => {
            if (kernel.services.get(name) === record) kernel.services.delete(name)
          }
        })
      },
      get(name) {
        return kernel.get(name)
      },
      on(event, listener) {
        return base.effect(() => kernel.on(event, listener))
      },
      emit(event, ...args) {
        kernel.emit(event, ...args)
      },
      dispose() {
        active = false
        for (const cleanup of [...cleanups].reverse()) {
          try {
            cleanup()
          } catch (error) {
            console.error(`[flowx client] cleanup in "${pluginName}" failed:`, error)
          }
        }
      },
    }
    base.storage = clientStorage(pluginName, base.on)
    return new Proxy(base, {
      get(target, property, receiver) {
        if (typeof property === 'symbol') return Reflect.get(target, property, receiver)
        if (property in target) return Reflect.get(target, property, receiver)
        return kernel.get(property)
      },
    })
  }

  /** Subscribe to the host's client-module revision stream. */
  watch(eventsUrl) {
    const Source = this.EventSource ?? globalThis.EventSource
    if (!eventsUrl || !Source) return
    try {
      const source = new Source(eventsUrl)
      this.eventSource = source
      source.onerror = () => this.emit('events-disconnected')
      const onSnapshot = (event) => {
        try {
          const data = JSON.parse(event.data)
          if (data.activity) {
            this.manifest.activity = data.activity
            this.emit('activity', data.activity)
          }
          if (event.type === 'hello' || event.type === 'invalidate') this.emit('invalidate', data.key)
          if (data.preferences) this.manifest.preferences = data.preferences
          if (data.preferences || data.plugin) this.emit('storage', data)
          if (!Array.isArray(data.plugins)) return
          void this.updateModules(data.plugins).catch((error) => {
            console.error('[flowx client] module update failed:', error)
            this.showReloadError(error)
          })
        } catch (error) {
          console.error('[flowx client] invalid client-modules event:', error)
        }
      }
      for (const type of ['hello', 'activity', 'invalidate', 'storage', 'modules']) source.addEventListener(type, onSnapshot)
    } catch (error) {
      console.error('[flowx client] cannot watch client modules:', error)
    }
  }

  /**
   * Apply the host's current client module list.  Changed plugins and every
   * plugin that depends on them (services or slot ownership) are re-applied;
   * unrelated plugins keep running.
   */
  updateModules(modules) {
    const run = this.reloadQueue.then(() => this.applyModuleUpdate(modules))
    this.reloadQueue = run.catch(() => undefined)
    return run
  }

  disposePlugins(names) {
    if (!names) this.disposeLocale()
    for (const [name, record] of [...this.plugins].reverse()) {
      if (names && !names.has(name)) continue
      this.plugins.delete(name)
      record.context.dispose()
    }
  }

  async applyModuleUpdate(modules) {
    if (!Array.isArray(modules)) throw new TypeError('client module list must be an array')
    const next = moduleIndex([...modules, ...this.desktopPlugins])
    const removed = new Set([...this.plugins.keys()].filter(name => !next.has(name)))
    const toReload = new Set(removed)
    for (const [name, entry] of next) {
      const old = this.plugins.get(name)?.entry
      if (!old || old.url !== entry.url || (old.rev ?? '') !== (entry.rev ?? '')) toReload.add(name)
    }
    if (!toReload.size) {
      this.clearReloadError()
      return
    }
    // Set iteration also visits newly added dependents, including indirect ones.
    const dependents = this.slots.dependents()
    for (const name of toReload) {
      for (const user of dependents.get(name) ?? []) toReload.add(user)
    }

    // Fetch the complete replacement before disposing any working view.
    // Retain the loaded module objects because old revision URLs can expire.
    const previous = [...this.plugins.values()].filter(item => toReload.has(item.entry.name))
    const generation = ++this.generation
    const failures = []
    const imported = []
    // Dependency discovery order can put a viewer before its slot owner.
    // Load the replacement set in the same order as a fresh boot.
    for (const [name, entry] of next) {
      if (!toReload.has(name)) continue
      try {
        imported.push(await importModule(this.load, entry, generation))
      } catch (error) {
        failures.push(error.message)
      }
    }

    if (!failures.length || removed.size) {
      this.disposePlugins(toReload)
      if (!failures.length) {
        failures.push(...await this.activateModules(imported))
        if (failures.length) this.disposePlugins(toReload)
      }
      if (failures.length) {
        // Explicit removals remain in effect even if a different plugin failed.
        const rollback = await this.activateModules(previous.filter(item => !removed.has(item.entry.name)))
        failures.push(...rollback.map(error => kernelText('恢复旧版失败，', 'Could not restore the previous version, ') + error))
      }
    }

    if (failures.length) this.showReloadError(new Error(failures.join('\n')))
    else this.clearReloadError()
    this.emit('modules-changed')
  }

  async activateModules(modules, startup = false) {
    const failures = []
    let pending = modules
    while (pending.length) {
      const waiting = []
      for (const item of pending) {
        // Boot imports in manifest order. Updates and rollback already have a snapshot.
        const plugin = item.module ? item : await importModule(this.load, item.entry)
        const { entry, module, inject } = plugin
        if (!inject.every(name => this.services.has(name))) {
          waiting.push(plugin)
          continue
        }
        const context = this.createContext(entry.name)
        this.currentContext = context
        try {
          await module.apply(context)
          this.plugins.set(entry.name, { entry, module, inject, context })
        } catch (error) {
          context.dispose()
          if (startup) throw error
          failures.push(kernelText(`客户端插件 ${entry.name} 启动失败: `, `Could not start client plugin ${entry.name}: `) + (error?.message ?? error))
        } finally {
          this.currentContext = undefined
        }
      }
      if (waiting.length === pending.length) {
        const missing = new Set(waiting.flatMap(item => item.inject).filter(name => !this.services.has(name)))
        const names = waiting.map(item => item.entry.name).join(', ')
        failures.push(kernelText(`客户端插件未能启动（缺少服务 ${[...missing].join(', ')}）：`, `Missing services ${[...missing].join(', ')} for client plugins: `) + names)
        break
      }
      pending = waiting
    }
    return failures
  }

  showReloadError(error) {
    if (typeof document === 'undefined' || !document.body) return
    if (!this.reloadError) {
      const element = document.createElement('div')
      element.id = 'flowx-reload-error'
      element.setAttribute('role', 'alert')
      element.style.cssText = [
        'position:fixed',
        'right:16px',
        'bottom:16px',
        'z-index:2147483647',
        'display:flex',
        'align-items:flex-end',
        'gap:14px',
        'box-sizing:border-box',
        'width:min(520px, calc(100vw - 32px))',
        'padding:12px 14px',
        'border:1px solid var(--fx-red-line, #6a3636)',
        'border-radius:10px',
        'background:var(--fx-red-bg, #251618)',
        'color:var(--fx-red, #ffc0c0)',
        'font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace',
        'box-shadow:0 12px 32px rgba(0,0,0,.35)',
      ].join(';')
      const details = document.createElement('div')
      details.style.cssText = 'flex:1;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap'
      const title = document.createElement('div')
      title.style.cssText = 'margin-bottom:5px;font:600 13px var(--fx-sans,system-ui)'
      title.textContent = kernelText('Flowx 插件热重载失败', 'Flowx could not reload plugins')
      // The shell stylesheet may itself be unavailable during a failed reload.
      const scroll = 'overflow:auto var(--fx-overflow-y, auto);scrollbar-gutter:stable;overscroll-behavior:contain'
      const message = document.createElement('div')
      message.style.cssText = 'max-height:40vh;' + scroll
      const status = document.createElement('div')
      status.style.cssText = 'max-height:20vh;' + scroll
      details.append(title, message, status)
      const restart = document.createElement('button')
      restart.type = 'button'
      restart.textContent = kernelText('重启', 'Restart')
      const desktop = this.get('desktop')
      restart.dataset.tooltip = desktop ? kernelText('重启 Flowx 应用', 'Restart Flowx') : kernelText('重新加载当前工作台', 'Reload this workbench')
      restart.style.cssText = [
        'flex:none', 'width:76px', 'height:30px', 'border:1px solid currentColor',
        'border-radius:7px', 'background:transparent', 'color:inherit',
        'font:600 13px var(--fx-sans,system-ui)', 'cursor:default',
      ].join(';')
      restart.addEventListener('click', async () => {
        restart.disabled = true
        restart.textContent = kernelText('重启中…', 'Restarting…')
        status.textContent = ''
        try {
          if (desktop) await desktop.restart()
          else window.location.reload()
        } catch (reason) {
          restart.disabled = false
          restart.textContent = kernelText('重启', 'Restart')
          status.textContent = kernelText('重启失败：', 'Restart failed: ') + (reason?.message ?? reason)
        }
      })
      element.append(details, restart)
      document.body.appendChild(element)
      this.reloadError = { element, message }
    }
    this.reloadError.message.textContent = error instanceof Error ? error.message : String(error)
  }

  clearReloadError() {
    this.reloadError?.element.remove()
    this.reloadError = undefined
  }
}

function moduleIndex(entries) {
  const result = new Map()
  for (const entry of entries) {
    if (typeof entry?.name !== 'string' || !entry.name || typeof entry.url !== 'string' || !entry.url) {
      throw new TypeError('client module entries need a name and url')
    }
    if (result.has(entry.name)) throw new Error(`duplicate client plugin "${entry.name}"`)
    result.set(entry.name, { name: entry.name, url: entry.url, rev: entry.rev })
  }
  return result
}

async function importModule(load, entry, generation) {
  try {
    const module = await load(generation ? withReloadParam(entry.url, generation) : entry.url)
    if (typeof module.apply !== 'function') throw new Error(`client plugin "${entry.name}" does not export apply(ctx)`)
    return { entry, module, inject: Array.isArray(module.inject) ? module.inject : [] }
  } catch (error) {
    throw new Error(kernelText(`客户端插件 ${entry.name} 加载失败: `, `Could not load client plugin ${entry.name}: `) + (error?.message ?? error), { cause: error })
  }
}

function withReloadParam(url, generation) {
  if (url.startsWith('data:')) return url
  const hashIndex = url.indexOf('#')
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : ''
  return `${base}${base.includes('?') ? '&' : '?'}flowxReload=${generation}${hash}`
}

function showFatal(root, error) {
  const pre = document.createElement('pre')
  pre.className = 'flowx-error'
  pre.style.whiteSpace = 'pre-wrap'
  pre.textContent = kernelText('flowx 启动失败：', 'Flowx failed to start: ') + `\n${error instanceof Error ? error.stack || error.message : String(error)}`
  root.replaceChildren(pre)
}

// The cover is already in the HTML. Never put the animation on the dependency
// path of the workbench, or replay it when a module is hot-loaded.
function startSplash(root, splash) {
  const container = document.getElementById('flowx-splash')
  if (!container || !splash) return
  const controller = new window.AbortController()
  const { signal } = controller
  let finish
  const played = new Promise(resolve => { finish = resolve })
  const timeout = window.setTimeout(finish, 7000)
  function dispose() {
    window.clearTimeout(timeout)
    controller.abort()
    document.documentElement.removeAttribute('data-flowx-opening')
    root.removeAttribute('inert')
    container.remove()
    finish()
  }
  container.addEventListener('click', finish, { signal })
  window.addEventListener('keydown', event => {
    if (!['Escape', 'Enter', ' '].includes(event.key)) return
    event.stopImmediatePropagation()
    event.preventDefault()
    finish()
  }, { capture: true, signal })
  window.addEventListener('pagehide', dispose, { signal })
  import(splash.url).then(module => {
    if (!signal.aborted) return module.play({ container, value: splash.value, signal })
  }).catch(error => {
    console.warn('[flowx client] splash failed:', error)
  }).then(finish)
  async function reveal() {
    await played
    if (signal.aborted) return
    document.documentElement.removeAttribute('data-flowx-opening')
    try {
      if (container.animate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        await container.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 420, easing: 'ease-in-out', fill: 'forwards',
        }).finished
      }
    } finally {
      dispose()
    }
  }
  return { reveal, dispose }
}

export async function boot(manifest, load = url => import(url)) {
  const root = document.getElementById('flowx-root')
  if (!root) throw new Error('missing #flowx-root mount element')
  const splash = startSplash(root, manifest.splash)
  try {
    const kernel = await loadPlugins(manifest, root, load)
    void splash?.reveal().catch(error => console.warn('[flowx client] splash transition failed:', error))
    return kernel
  } catch (error) {
    splash?.dispose()
    throw error
  }
}

async function loadPlugins(manifest, root, load) {
  const kernel = new ClientKernel(manifest, root, load)
  window.__FLOWX_CLIENT__ = kernel
  installLocale(kernel)
  const slots = new SlotRegistry(kernel)
  kernel.slots = slots
  kernel.services.set('slots', { value: slots })
  if (window.__FLOWX_DESKTOP__) kernel.services.set('desktop', { value: window.__FLOWX_DESKTOP__ })
  kernel.desktopPlugins = kernel.get('desktop')?.plugins ?? []

  try {
    const entries = moduleIndex(manifest.plugins ?? [])
    const failures = await kernel.activateModules(Array.from(entries.values(), entry => ({ entry })), true)
    if (failures.length) throw new Error(failures.join('\n'))
    kernel.emit('client-ready')
  } catch (error) {
    kernel.disposePlugins()
    showFatal(root, error)
    throw error
  }

  // Queue desktop additions behind boot and before the first host snapshot.
  if (kernel.desktopPlugins.length) {
    void kernel.updateModules(manifest.plugins || []).catch(error => kernel.showReloadError(error))
  }
  kernel.watch(manifest.events)
  return kernel
}
