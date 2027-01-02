/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { expectLength } from './assertions.ts'
import { waitFor } from './helpers.ts'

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

export function setupClient(t: TestContext, { persistTabs = false, visual = false } = {}) {
  const restore = installDom(undefined, visual)
  const disposers: (() => void)[] = []
  t.after(async () => {
    try {
      for (const release of disposers.reverse()) release()
      // Drain work queued by React during unmount while its window still exists.
      await setImmediate()
    } finally {
      restore()
    }
  })
  return async (names: (string | ReturnType<typeof clientPlugin>)[], preferences = {}, events?: string) => {
    const kernel = await boot({ plugins: names.map(item => typeof item === 'string' ? clientPlugin(item) : item), preferences, events }, persistTabs)
    disposers.push(() => kernel.disposePlugins())
    return kernel
  }
}

type ClientCase = (mount: ReturnType<typeof setupClient>, t: TestContext) => Promise<void>

export function clientTest(name: string, run: ClientCase) {
  return test(name, t => run(setupClient(t), t))
}

export function visualTest(name: string, run: ClientCase) {
  return test(name, t => run(setupClient(t, { visual: true }), t))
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

export function mockDialogs(notify = false) {
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) {
      this.open = false
      if (notify) this.dispatchEvent(new window.Event('close'))
    },
  })
}

// Workbench tests can keep several views mounted. Scope each lookup, including
// retries and negative assertions, to the view that owns the interaction.
export function within(root?: ParentNode) {
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => (root ?? document).querySelector<T>(selector)!
  const all = <T extends HTMLElement = HTMLElement>(selector: string) => (root ?? document).querySelectorAll<T>(selector)
  const wait = <T extends HTMLElement = HTMLElement>(selector: string, label = selector, ms?: number) =>
    waitFor(() => find<T>(selector), label, ms)
  return {
    find, all, wait,
    async click(selector: string) { (await wait(selector)).click() },
    present(...selectors: string[]) {
      for (const selector of selectors) assert.ok(find(selector), selector)
    },
    absent(...selectors: string[]) {
      for (const selector of selectors) assert.equal(find(selector), null, selector)
    },
    expectText(selector: string, text: string) {
      assert.equal(find(selector).textContent, text, selector)
    },
    expectCount(selector: string, count: number) {
      expectLength(all(selector), count, selector)
    },
  }
}

export const { find, all, wait, click, present, absent, expectText, expectCount } = within()

export function fire(target: EventTarget, type: string, options?: EventInit) {
  return target.dispatchEvent(new window.Event(type, options))
}

export function keyDown(target: EventTarget, key: string, options: KeyboardEventInit = { bubbles: true }) {
  return target.dispatchEvent(new window.KeyboardEvent('keydown', { key, ...options }))
}

export function mouse(target: EventTarget, type: string, options: MouseEventInit = { bubbles: true }) {
  return target.dispatchEvent(new window.MouseEvent(type, options))
}

export function expectAttribute(target: Element, name: string, value: string | null) {
  assert.equal(target.getAttribute(name), value, name)
}

export function expectStyle(target: Element, expected: Partial<CSSStyleDeclaration>) {
  const style = window.getComputedStyle(target)
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(style[key as keyof CSSStyleDeclaration], value, key)
  }
}

// Use the native setter for controlled inputs so React observes the change.
export function fill(input: HTMLElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}

export function edit(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string, event = 'input') {
  input.value = value
  input.dispatchEvent(new window.Event(event, { bubbles: true }))
}

// Match the browser fetch boundary. Dynamic routes may still return a raw
// Response or a pending fetch, e.g. to exercise HTTP errors and stale replies.
export function mockApi(t: TestContext, route: (url: string, init: RequestInit) => unknown) {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const result = route(url, init)
    if (result === undefined) throw Error(url)
    return result instanceof Response || result instanceof Promise ? result : Response.json(result)
  })
}
