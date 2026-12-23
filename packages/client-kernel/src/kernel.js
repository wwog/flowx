/**
 * flowx browser client kernel.
 *
 * This is deliberately a small, dependency-free ES module.  It provides the
 * browser-side context/services/inject/effect layer and the slot registry;
 * all product UI lives in client plugins.
 */

function disposeView(entry) {
  for (const dispose of [...entry.disposers]) {
    entry.disposers.delete(dispose)
    try {
      dispose()
    } catch (error) {
      console.error('[flowx client] view dispose failed:', error)
    }
  }
}

function appendView(container, value, entry, rendered) {
  if (value === null || value === undefined || value === false) return
  if (Array.isArray(value)) {
    for (const item of value) appendView(container, item, entry, rendered)
    return
  }
  if (value instanceof Node) {
    container.appendChild(value)
    rendered.add(entry)
    return
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'node' in value &&
    (value.node instanceof Node || typeof value.node === 'string' || Array.isArray(value.node))
  ) {
    appendView(container, value.node, entry, rendered)
    if (typeof value.dispose === 'function') {
      entry.disposers.add(value.dispose)
    }
    return
  }
  container.appendChild(document.createTextNode(String(value)))
  rendered.add(entry)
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
        for (const entry of record.views.splice(0)) disposeView(entry)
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
        disposeView(entry)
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

  /** Plugin names that own views registered in slots owned by `owners`. */
  viewOwnersInSlots(owners) {
    const result = new Set()
    for (const record of this.records.values()) {
      if (!owners.has(record.owner)) continue
      for (const entry of record.views) result.add(entry.owner)
    }
    return result
  }

  /** Current browser registrations and direct dependents, without live objects. */
  describePlugin(name) {
    const { plugins, serviceOwners } = this.kernel
    const plugin = plugins.get(name)
    if (!plugin) return undefined
    const owners = new Set([name])
    const records = [...this.records.values()]
    return {
      requires: [...plugin.inject],
      provides: [...serviceOwners].filter(([, owner]) => owner === name).map(([key]) => key),
      views: records.filter(slot => slot.views.some(view => view.owner === name)).map(slot => slot.name),
      slots: records.filter(slot => slot.owner === name).map(slot => slot.name),
      dependents: [...plugins].filter(([id, entry]) => id !== name && this.kernel.dependsOn(entry, owners))
        .map(([id]) => id),
    }
  }

  /** Replace `container` with the views registered for `name`. */
  renderInto(container, name, props) {
    const previous = this.rendered.get(container)
    if (previous) {
      for (const entry of previous) disposeView(entry)
      this.rendered.delete(container)
    }
    container.replaceChildren()
    const record = this.records.get(name)
    if (!record) return
    const rendered = new Set()
    for (const entry of [...record.views]) {
      try {
        appendView(container, entry.view(props), entry, rendered)
      } catch (error) {
        console.error(`[flowx client] slot "${name}" view failed:`, error)
        const message = document.createElement('pre')
        message.className = 'flowx-error'
        message.textContent = `视图渲染失败：${error instanceof Error ? error.message : String(error)}`
        container.appendChild(message)
      }
    }
    if (rendered.size > 0) this.rendered.set(container, rendered)
  }

  names() {
    return [...this.records.keys()]
  }
}

// Serialize a plugin's requests so an earlier write cannot overtake a later one.
function clientStorage(plugin, on) {
  const path = '/flowx/storage/' + encodeURIComponent(plugin)
  let pending
  const listeners = new Set()
  on('storage', change => {
    if (change.plugin && change.plugin !== plugin) return
    for (const listener of listeners) listener(change.key)
  })
  function request(method, key, value) {
    async function run() {
      const url = key === undefined ? path : path + '?key=' + encodeURIComponent(key)
      const response = await fetch(url, {
        method, body,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        keepalive: method !== 'GET' && (!body || new Blob([body]).size < 65536),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error?.message || '保存或读取插件数据失败')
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
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

class ClientKernel {
  constructor(manifest, root) {
    this.manifest = manifest
    this.root = root
    this.services = new Map()
    this.serviceOwners = new Map()
    this.listeners = new Map()
    this.currentContext = undefined
    this.listenersExceeded = false
    this.plugins = new Map()
    this.slots = undefined
    this.generation = 0
    this.eventSource = undefined
    this.reloadQueue = Promise.resolve()
  }

  get(name) {
    return this.services.get(name)
  }

  on(event, listener) {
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
    const cleanups = []
    const base = {
      pluginName,
      manifest: this.manifest,
      root: this.root,
      effect(setup) {
        let teardown
        try {
          teardown = setup()
        } catch (error) {
          console.error(`[flowx client] effect in "${pluginName}" failed:`, error)
          throw error
        }
        let done = false
        const dispose = () => {
          if (done) return
          done = true
          if (typeof teardown === 'function') teardown()
        }
        cleanups.push(dispose)
        return dispose
      },
      provide(name, value) {
        if (kernel.services.has(name)) {
          throw new Error(`client service "${name}" is already provided`)
        }
        kernel.services.set(name, value)
        kernel.serviceOwners.set(name, pluginName)
        base.effect(() => () => {
          if (kernel.services.get(name) === value) {
            kernel.services.delete(name)
            if (kernel.serviceOwners.get(name) === pluginName) {
              kernel.serviceOwners.delete(name)
            }
          }
        })
      },
      get(name) {
        return kernel.services.get(name)
      },
      on(event, listener) {
        const off = kernel.on(event, listener)
        base.effect(() => off)
        return off
      },
      emit(event, ...args) {
        kernel.emit(event, ...args)
      },
      dispose() {
        for (const cleanup of cleanups.splice(0).reverse()) {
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
        return kernel.services.get(property)
      },
    })
  }

  /** Subscribe to the host's client-module revision stream. */
  watch(eventsUrl) {
    if (!eventsUrl || typeof EventSource === 'undefined') return
    try {
      const source = new EventSource(eventsUrl)
      this.eventSource = source
      const onSnapshot = (event) => {
        try {
          const data = JSON.parse(event.data)
          if (event.type === 'hello' || event.type === 'invalidate') this.emit('invalidate', data.key)
          if (data.preferences) this.manifest.preferences = data.preferences
          if (data.preferences || data.plugin) this.emit('storage', data)
          if (!Array.isArray(data.plugins)) return
          void this.updateModules(data.plugins).catch((error) => {
            console.error('[flowx client] module update failed:', error)
          })
        } catch (error) {
          console.error('[flowx client] invalid client-modules event:', error)
        }
      }
      source.addEventListener('hello', onSnapshot)
      source.addEventListener('invalidate', onSnapshot)
      source.addEventListener('storage', onSnapshot)
      source.addEventListener('modules', onSnapshot)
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

  dependsOn(record, affected) {
    for (const dependency of record.inject) {
      const owner = this.serviceOwners.get(dependency)
      if (owner !== undefined && affected.has(owner)) return true
    }
    if (this.slots) {
      for (const owner of this.slots.viewOwnersInSlots(affected)) {
        if (owner === record.entry.name) return true
      }
    }
    return false
  }

  async applyModuleUpdate(modules) {
    if (!Array.isArray(modules)) throw new TypeError('client module list must be an array')
    const next = new Map()
    for (const raw of [...modules, ...this.desktopPlugins]) {
      if (
        !raw ||
        typeof raw.name !== 'string' ||
        raw.name.length === 0 ||
        typeof raw.url !== 'string' ||
        raw.url.length === 0
      ) {
        throw new TypeError('client module entries need a name and url')
      }
      if (next.has(raw.name)) throw new Error(`duplicate client plugin "${raw.name}"`)
      next.set(raw.name, { name: raw.name, url: raw.url, rev: raw.rev })
    }

    const changed = new Set()
    const added = new Set()
    const removed = new Set()
    for (const [name, entry] of next) {
      const current = this.plugins.get(name)
      if (!current) added.add(name)
      else if (
        current.entry.url !== entry.url ||
        (current.entry.rev ?? '') !== (entry.rev ?? '')
      ) {
        changed.add(name)
      }
    }
    for (const name of this.plugins.keys()) {
      if (!next.has(name)) removed.add(name)
    }
    if (changed.size === 0 && added.size === 0 && removed.size === 0) {
      this.clearReloadError()
      return
    }

    const affected = new Set([...changed, ...removed])
    let grew = true
    while (grew) {
      grew = false
      for (const [name, record] of this.plugins) {
        if (affected.has(name)) continue
        if (this.dependsOn(record, affected)) {
          affected.add(name)
          grew = true
        }
      }
    }
    const toReload = new Set([...affected, ...added])

    // Fetch the complete replacement before disposing any working view.
    // Retain the loaded module objects because old revision URLs can expire.
    const previous = [...this.plugins.values()].filter(item => affected.has(item.entry.name))
    const dispose = names => {
      for (const [name, record] of [...this.plugins.entries()].reverse()) {
        if (!names.has(name)) continue
        this.plugins.delete(name)
        record.context.dispose()
      }
    }

    const generation = ++this.generation
    const failures = []
    const imported = []
    for (const name of toReload) {
      const entry = next.get(name)
      if (!entry) continue
      try {
        const module = await import(withReloadParam(entry.url, generation))
        if (typeof module.apply !== 'function') throw new Error('缺少 apply(ctx) 导出')
        imported.push({ entry, module, inject: Array.isArray(module.inject) ? module.inject : [] })
      } catch (error) {
        failures.push(
          `客户端插件 ${name} 加载失败: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (failures.length === 0) {
      dispose(affected)
      failures.push(...await this.activateModules(imported))
      if (failures.length) {
        dispose(toReload)
        const rollback = await this.activateModules(previous.filter(item => !removed.has(item.entry.name)))
        failures.push(...rollback.map(error => '恢复旧版失败，' + error))
      }
    } else if (removed.size) {
      // Explicit removals still take effect if another import failed.
      dispose(affected)
      failures.push(...await this.activateModules(previous.filter(item => !removed.has(item.entry.name))))
    }

    if (failures.length) this.showReloadError(new Error(failures.join('\n')))
    else this.clearReloadError()
  }

  async activateModules(modules) {
    const failures = []
    const pending = [...modules]
    let progress = true
    while (pending.length > 0 && progress) {
      progress = false
      for (let index = 0; index < pending.length; index += 1) {
        const item = pending[index]
        if (!item.inject.every((name) => this.services.has(name))) continue
        const context = this.createContext(item.entry.name)
        this.currentContext = context
        try {
          await item.module.apply(context)
          this.plugins.set(item.entry.name, {
            entry: item.entry,
            module: item.module,
            inject: item.inject,
            context,
          })
          pending.splice(index, 1)
          index -= 1
          progress = true
        } catch (error) {
          context.dispose()
          pending.splice(index, 1)
          index -= 1
          failures.push(
            `客户端插件 ${item.entry.name} 启动失败: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        } finally {
          this.currentContext = undefined
        }
      }
    }
    if (pending.length > 0) {
      const missing = new Set()
      for (const item of pending) {
        for (const dependency of item.inject) {
          if (!this.services.has(dependency)) missing.add(dependency)
        }
      }
      failures.push(
        `客户端插件未能启动（缺少服务 ${[...missing].join(', ') || '未知'}）：${pending
          .map((item) => item.entry.name)
          .join(', ')}`,
      )
    }

    return failures
  }

  showReloadError(error) {
    if (typeof document === 'undefined' || !document.body) return
    let element = document.getElementById('flowx-reload-error')
    if (!element) {
      element = document.createElement('div')
      element.id = 'flowx-reload-error'
      element.setAttribute('role', 'alert')
      element.style.cssText = [
        'position:fixed',
        'right:16px',
        'bottom:16px',
        'z-index:2147483647',
        'max-width:520px',
        'padding:12px 14px',
        'border:1px solid var(--fx-red-line, #6a3636)',
        'border-radius:10px',
        'background:var(--fx-red-bg, #251618)',
        'color:var(--fx-red, #ffc0c0)',
        'font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace',
        'white-space:pre-wrap',
        'box-shadow:0 12px 32px rgba(0,0,0,.35)',
      ].join(';')
      document.body.appendChild(element)
    }
    element.textContent = `flowx 插件热重载失败：\n${
      error instanceof Error ? error.message : String(error)
    }`
  }

  clearReloadError() {
    if (typeof document === 'undefined') return
    document.getElementById('flowx-reload-error')?.remove()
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
  pre.textContent = `flowx 启动失败：\n${error instanceof Error ? error.stack || error.message : String(error)}`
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

export async function boot(manifest) {
  const root = document.getElementById('flowx-root')
  if (!root) throw new Error('missing #flowx-root mount element')
  const splash = startSplash(root, manifest.splash)
  try {
    const kernel = await loadPlugins(manifest, root)
    void splash?.reveal().catch(error => console.warn('[flowx client] splash transition failed:', error))
    return kernel
  } catch (error) {
    splash?.dispose()
    throw error
  }
}

async function loadPlugins(manifest, root) {
  const kernel = new ClientKernel(manifest, root)
  window.__FLOWX_CLIENT__ = kernel
  const slots = new SlotRegistry(kernel)
  kernel.slots = slots
  kernel.services.set('slots', slots)
  if (window.__FLOWX_DESKTOP__) kernel.services.set('desktop', window.__FLOWX_DESKTOP__)
  kernel.desktopPlugins = kernel.get('desktop')?.plugins ?? []

  const seen = new Set()
  for (const entry of manifest.plugins || []) {
    if (seen.has(entry.name)) throw new Error(`duplicate client plugin "${entry.name}"`)
    seen.add(entry.name)
  }

  const pending = [...(manifest.plugins || [])]
  let progress = true
  while (pending.length > 0 && progress) {
    progress = false
    for (let index = 0; index < pending.length; index += 1) {
      const entry = pending[index]
      let mod
      try {
        mod = await import(entry.url)
      } catch (error) {
        showFatal(root, new Error(`客户端插件 ${entry.name} 加载失败: ${error?.message ?? error}`))
        throw error
      }
      const inject = Array.isArray(mod.inject) ? mod.inject : []
      const ready = inject.every((name) => kernel.services.has(name))
      if (!ready) continue
      if (typeof mod.apply !== 'function') {
        const error = new Error(`client plugin "${entry.name}" does not export apply(ctx)`)
        showFatal(root, error)
        throw error
      }
      const context = kernel.createContext(entry.name)
      kernel.currentContext = context
      try {
        await mod.apply(context)
      } catch (error) {
        context.dispose()
        console.error(`[flowx client] plugin "${entry.name}" failed:`, error)
        showFatal(root, error)
        throw error
      } finally {
        kernel.currentContext = undefined
      }
      kernel.plugins.set(entry.name, { entry, module: mod, inject, context })
      pending.splice(index, 1)
      index -= 1
      progress = true
    }
  }

  if (pending.length > 0) {
    const names = pending.map((entry) => entry.name).join(', ')
    const missing = new Set()
    for (const entry of pending) {
      try {
        const mod = await import(entry.url)
        for (const dep of mod.inject || []) {
          if (!kernel.services.has(dep)) missing.add(dep)
        }
      } catch {
        // already reported or will be reported elsewhere
      }
    }
    const message = `客户端插件未能启动（缺少服务 ${[...missing].join(', ') || '未知'}）：${names}`
    showFatal(root, new Error(message))
    throw new Error(message)
  }

  // Queue desktop additions behind boot and before the first host snapshot.
  if (kernel.desktopPlugins.length) {
    void kernel.updateModules(manifest.plugins || []).catch(error => kernel.showReloadError(error))
  }
  kernel.watch(manifest.events)
  return kernel
}
