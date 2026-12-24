/// <reference lib="dom" />
import type { TestContext } from 'node:test'
import { JSDOM } from 'jsdom'

// @ts-expect-error The browser kernel is a plain JS module.
import { boot } from '../packages/client-kernel/src/kernel.js'

export { boot }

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

export function setupClient(t: TestContext) {
  const restore = installDom()
  let dispose = () => {}
  t.after(() => { dispose(); restore() })
  return async (names: (string | ReturnType<typeof clientPlugin>)[], preferences = {}, events?: string) => {
    const kernel = await boot({ plugins: names.map(item => typeof item === 'string' ? clientPlugin(item) : item), preferences, events })
    dispose = () => kernel.disposePlugins()
    return kernel
  }
}

export function mockEventSource(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  class Source extends EventTarget {
    url: string
    constructor(url: string) {
      super()
      this.url = url
      sources.push(this)
    }
    emit(type: string, data: unknown) {
      this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
    }
    close() {}
  }
  const sources: Source[] = []
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: Source })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'EventSource', previous)
    else Reflect.deleteProperty(globalThis, 'EventSource')
  })
  return sources
}
