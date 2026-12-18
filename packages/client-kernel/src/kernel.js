/**
 * flowx browser client kernel.
 *
 * This is deliberately a small, dependency-free ES module.  It provides the
 * browser-side context/services/inject/effect layer and the slot registry;
 * all product UI lives in client plugins.
 */

function appendView(container, value) {
  if (value === null || value === undefined || value === false) return
  if (Array.isArray(value)) {
    for (const item of value) appendView(container, item)
    return
  }
  if (value instanceof Node) {
    container.appendChild(value)
    return
  }
  container.appendChild(document.createTextNode(String(value)))
}

class SlotRegistry {
  constructor(kernel) {
    this.kernel = kernel
    this.records = new Map()
    this.listeners = new Set()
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
    const record = { name, views: [] }
    this.records.set(name, record)
    caller.effect(() => () => {
      if (this.records.get(name) === record) {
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
    const entry = { view }
    record.views.push(entry)
    this.notify(name)
    caller.effect(() => () => {
      const index = record.views.indexOf(entry)
      if (index >= 0) {
        record.views.splice(index, 1)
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

  /** Replace `container` with the views registered for `name`. */
  renderInto(container, name, props) {
    const record = this.records.get(name)
    container.replaceChildren()
    if (!record) return
    for (const entry of [...record.views]) {
      try {
        appendView(container, entry.view(props))
      } catch (error) {
        console.error(`[flowx client] slot "${name}" view failed:`, error)
        const message = document.createElement('pre')
        message.className = 'flowx-error'
        message.textContent = `视图渲染失败：${error instanceof Error ? error.message : String(error)}`
        container.appendChild(message)
      }
    }
  }

  names() {
    return [...this.records.keys()]
  }
}

class ClientKernel {
  constructor(manifest, root) {
    this.manifest = manifest
    this.root = root
    this.services = new Map()
    this.listeners = new Map()
    this.currentContext = undefined
    this.listenersExceeded = false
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
        base.effect(() => () => {
          if (kernel.services.get(name) === value) kernel.services.delete(name)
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
    return new Proxy(base, {
      get(target, property, receiver) {
        if (typeof property === 'symbol') return Reflect.get(target, property, receiver)
        if (property in target) return Reflect.get(target, property, receiver)
        return kernel.services.get(property)
      },
    })
  }
}

function showFatal(root, error) {
  const pre = document.createElement('pre')
  pre.className = 'flowx-error'
  pre.style.whiteSpace = 'pre-wrap'
  pre.textContent = `flowx 启动失败：\n${error instanceof Error ? error.stack || error.message : String(error)}`
  root.replaceChildren(pre)
}

export async function boot(manifest) {
  const root = document.getElementById('flowx-root')
  if (!root) throw new Error('missing #flowx-root mount element')
  const kernel = new ClientKernel(manifest, root)
  window.__FLOWX_CLIENT__ = kernel
  const slots = new SlotRegistry(kernel)
  kernel.services.set('slots', slots)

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
        console.error(`[flowx client] plugin "${entry.name}" failed:`, error)
        showFatal(root, error)
        throw error
      } finally {
        kernel.currentContext = undefined
      }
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
}
