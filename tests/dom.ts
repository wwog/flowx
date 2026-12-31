/// <reference lib="dom" />
import type { TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { setTimeout as sleep } from 'node:timers/promises'

// @ts-expect-error The browser kernel is a plain JS module.
import { boot as bootKernel } from '../packages/client-kernel/src/kernel.js'

// Keep incidental tab changes out of plugin API mocks. Settings tests exercise the real writes.
export async function boot(manifest: object, persistTabs = false) {
  const kernel = await bootKernel(manifest)
  if (!persistTabs) {
    for (const [plugin, preference] of [['ui-shell', 'lastPage'], ['flowx-agent', 'view']]) {
      const storage = kernel.plugins.get(plugin)?.context.storage
      if (!storage) continue
      const set = storage.set
      storage.set = (key: string, value: unknown) => key === preference ? Promise.resolve() : set(key, value)
    }
  }
  return kernel
}

// WebKit on macOS 14.0 lacks the grouping API provided by the Node test runner.
export function withoutMapGroupBy(t: TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(Map, 'groupBy')!
  Reflect.deleteProperty(Map, 'groupBy')
  t.after(() => { Object.defineProperty(Map, 'groupBy', descriptor) })
}

const root = '<!doctype html><div id="flowx-root"></div>'

export function installDom(html = root, visual = false) {
  const { window } = new JSDOM(html, { url: 'http://localhost/', pretendToBeVisual: visual })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  function install(name: string, value: unknown) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLDetailsElement'] as const) {
    install(name, window[name])
  }
  if (visual) {
    install('SVGElement', window.SVGElement)
    window.requestAnimationFrame = callback => window.setTimeout(() => callback(Date.now()), 0)
    install('requestAnimationFrame', window.requestAnimationFrame)
  }
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
    window.close()
  }
}

export function clientPlugin(name: string) {
  return { name, url: new URL(`../plugins/${name}/client.js`, import.meta.url).href }
}

export const moduleUrl = (source: string) => 'data:text/javascript,' + encodeURIComponent(source)

export function setupClient(t: TestContext, { persistTabs = false, visual = false, unmountMs = 0 } = {}) {
  const restore = installDom(undefined, visual)
  let dispose = () => {}
  t.after(async () => {
    try {
      dispose()
      if (unmountMs) await sleep(unmountMs)
    } finally {
      restore()
    }
  })
  return async (names: (string | ReturnType<typeof clientPlugin>)[], preferences = {}, events?: string) => {
    const kernel = await boot({ plugins: names.map(item => typeof item === 'string' ? clientPlugin(item) : item), preferences, events }, persistTabs)
    dispose = () => kernel.disposePlugins()
    return kernel
  }
}

export function mockEventSource(t: TestContext, target: typeof globalThis = globalThis) {
  const previous = Object.getOwnPropertyDescriptor(target, 'EventSource')
  class Source extends target.EventTarget {
    url: string
    constructor(url: string) {
      super()
      this.url = url
      sources.push(this)
    }
    emit(type: string, data: unknown) {
      this.dispatchEvent(new target.MessageEvent(type, { data: JSON.stringify(data) }))
    }
    closed = false
    close() { this.closed = true }
  }
  const sources: Source[] = []
  Object.defineProperty(target, 'EventSource', { configurable: true, value: Source })
  t.after(() => {
    if (previous) Object.defineProperty(target, 'EventSource', previous)
    else Reflect.deleteProperty(target, 'EventSource')
  })
  return sources
}

// Always send to the latest connection, including after a navigation.
export function windowStream(t: TestContext) {
  const sources = mockEventSource(t, window)
  return () => sources.at(-1)!
}
