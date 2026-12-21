/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { startExampleHost } from './host-helpers.ts'
import { makeTempDir, sleep } from './helpers.ts'

// The browser workbench is a plain JS module and intentionally has no d.ts.
// @ts-expect-error -- JS client plugin without declarations
import { apply as applyWorkbench } from '../plugins/ui-workbench/client.js'

const DOM_GLOBALS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLDetailsElement',
  'SVGElement',
] as const

function installDom(html: string): () => void {
  const dom = new JSDOM(html, { url: 'http://localhost/' })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const install = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  for (const name of DOM_GLOBALS) {
    install(name, name === 'window' ? dom.window : (dom.window as any)[name])
  }
  const raf = (callback: FrameRequestCallback) => dom.window.setTimeout(() => callback(Date.now()), 0)
  install('requestAnimationFrame', raf)
  ;(dom.window as any).requestAnimationFrame = raf
  return () => {
    for (const name of [...DOM_GLOBALS, 'requestAnimationFrame']) {
      const descriptor = saved.get(name)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete (globalThis as any)[name]
    }
    dom.window.close()
  }
}

async function waitFor<T>(
  probe: () => T | undefined | false | null,
  label: string,
  timeoutMs = 6000,
): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(10)
  }
}

test('run history reuses the canvas, shows step details, and plays steps one at a time', async (t) => {
  const workflowDir = join(makeTempDir('ui-history-'), 'workflows')
  cpSync(join(process.cwd(), 'examples/basic/workflows'), workflowDir, { recursive: true })
  const host = await startExampleHost({ workflowDir })
  t.after(async () => {
    await host.host.stop()
  })

  // A run recorded before graph trace metadata existed: its step timeline
  // must still work, while the canvas says "no node location" instead of
  // claiming every node was never executed.
  const workflowsBody = (await (await host.url('/api/workflows')).json()) as {
    workflows: Array<{ id: string; revision: string }>
  }
  const official = workflowsBody.workflows.find((item) => item.id === 'official-demo')!
  ;(host.host.ctx as any).runStore.append('legacy-run', [
    {
      type: 'run/created',
      data: {
        definitionId: 'official-demo',
        revision: official.revision,
        input: {},
        trigger: { type: 'manual', source: 'legacy' },
      },
    },
    {
      type: 'step/started',
      data: {
        callIndex: 1,
        node: 'bash',
        effect: 'external',
        input: { command: 'echo legacy' },
        inputHash: 'legacy-hash',
        attempt: 1,
      },
    },
    {
      type: 'step/completed',
      data: {
        callIndex: 1,
        node: 'bash',
        attempt: 1,
        inputHash: 'legacy-hash',
        output: { exitCode: 0, ok: true, stdout: 'legacy\n' },
      },
    },
    { type: 'run/completed', data: { output: { stdout: 'legacy\n' } } },
  ])
  await sleep(20)

  const runResponse = await host.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'official-demo', input: {} },
  })
  assert.equal(runResponse.status, 200, await runResponse.clone().text())
  const { runId } = (await runResponse.json()) as { runId: string }
  await host.host.ctx.workflows.waitForIdle()

  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  const domWindow = globalThis.window as unknown as Window & typeof globalThis
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    const url =
      typeof input === 'string' && input.startsWith('/') ? `${host.base}${input}` : input
    const headers = new Headers(init?.headers || {})
    headers.set('authorization', `Bearer ${host.token}`)
    return originalFetch(url, { ...init, headers })
  }) as typeof fetch
  domWindow.fetch = globalThis.fetch

  let cleanup: (() => void) | undefined
  let viewFactory: (() => HTMLElement) | undefined
  ;(applyWorkbench as (ctx: any) => void)({
    effect(fn: () => unknown) {
      const result = fn()
      if (typeof result === 'function') cleanup = result as () => void
    },
    slots: {
      register(name: string, factory: () => HTMLElement) {
        if (name === 'main') viewFactory = factory
      },
    },
  })
  assert.ok(viewFactory, 'workbench registered a main view')
  const root = viewFactory!()
  document.body.appendChild(root)
  t.after(() => {
    cleanup?.()
    root.remove()
    globalThis.fetch = originalFetch
    restoreDom()
  })

  await waitFor(
    () => root.querySelector('.fx-workflow-select option[value="official-demo"]'),
    'workflow list loaded',
  )
  const workflowSelect = root.querySelector('.fx-workflow-select') as HTMLSelectElement
  workflowSelect.value = 'official-demo'
  workflowSelect.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  await waitFor(
    () => root.querySelectorAll('.fx-node').length === 6 && root.querySelector('[data-run-panel]'),
    'editor canvas and latest run panel',
  )

  const glyph = (selector: string) => root.querySelector(selector + ' svg')?.innerHTML
  const bashIcon = glyph('[data-node-id="hello"] .fx-node-icon')
  assert.ok(bashIcon)
  assert.equal(glyph('[data-palette-card="bash"] .fx-palette-icon'), bashIcon)
  const icons = root.querySelectorAll('.fx-node-icon[aria-hidden="true"] svg')
  assert.equal(icons.length, 6)
  assert.equal(new Set([...icons].map((icon) => icon.innerHTML)).size, 4)

  // Open the history canvas from the topbar.
  ;(root.querySelector('[data-action="open-history"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-history-topbar') && root.querySelectorAll('.fx-history-step').length === 5,
    'history canvas with five steps',
  )
  assert.equal(root.querySelectorAll('.fx-history-node').length, 6)
  const nodeIds = [...root.querySelectorAll('.fx-history-node')].map(
    (node) => (node as HTMLElement).dataset.nodeId,
  )
  assert.deepEqual(nodeIds.sort(), ['check', 'fallback', 'hello', 'manual', 'repeat', 'summary'])
  const nodeState = (id: string) => {
    const node = root.querySelector(`.fx-history-node[data-node-id="${id}"]`)!
    return [...node.classList].find((name) => name.startsWith('fx-hstate-'))
  }
  assert.equal(nodeState('manual'), 'fx-hstate-entry')
  assert.equal(nodeState('repeat'), 'fx-hstate-completed')
  assert.equal(nodeState('hello'), 'fx-hstate-completed')
  assert.equal(nodeState('check'), 'fx-hstate-completed')
  assert.equal(nodeState('summary'), 'fx-hstate-completed')
  assert.equal(nodeState('fallback'), 'fx-hstate-unexecuted')
  assert.match(root.querySelector('.fx-playbar-count')?.textContent ?? '', /全览 · 共 5 步/)
  assert.match(root.querySelector('.fx-history-node[data-node-id="repeat"]')?.textContent ?? '', /3\/3 轮/)
  assert.equal(root.querySelectorAll('.fx-edge-history-active').length, 5)
  assert.equal(root.querySelectorAll('.fx-edge-history-dim').length, 1)

  // Selecting a step shows concrete input/output and the previous-step context.
  const rows = [...root.querySelectorAll('.fx-history-step')] as HTMLElement[]
  rows[1]!.click()
  await waitFor(() => root.querySelector('.fx-inspector-title')?.textContent === '打印轮次', 'node inspector')
  assert.equal(glyph('.fx-inspector-icon'), bashIcon)
  const sidebar = root.querySelector('.fx-sidebar')!
  assert.match(sidebar.textContent ?? '', /第 1 轮：你好 flowx/)
  assert.match(sidebar.textContent ?? '', /上一步的上下文/)
  assert.match(sidebar.textContent ?? '', /打印轮次 · call #1/)
  assert.equal(root.querySelectorAll('.fx-node.current').length, 1)
  assert.equal((root.querySelector('.fx-node.current') as HTMLElement | null)?.dataset.nodeId, 'hello')
  // Selecting the second loop-body execution animates the route back through
  // the loop node: hello -> repeat (body) -> hello.
  await waitFor(
    () => root.querySelectorAll('.fx-edge-flow-edge').length === 2,
    'loop data-flow route',
  )
  assert.deepEqual(
    [...root.querySelectorAll('.fx-edge-flow-edge')]
      .map((edge) => edge.getAttribute('data-edge-line'))
      .sort(),
    ['edge-body-hello', 'edge-hello-repeat'],
  )
  assert.ok(root.querySelector('[data-flow-path]'))
  assert.ok(root.querySelector('.fx-flow-dot'))

  // Next/previous move the selected execution without losing the overlay.
  ;(root.querySelector('[data-action="history-next"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-playbar-count')?.textContent?.includes('全览 · 第 3 / 5 步'),
    'next step selection',
  )
  assert.match(root.querySelector('.fx-sidebar')?.textContent ?? '', /call #3/)

  // Overview resets to the all-steps state; playback walks the run again.
  ;(root.querySelector('[data-action="history-overview"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-playbar-count')?.textContent?.includes('全览 · 共 5 步') ?? false,
    'overview reset',
  )
  assert.equal(root.querySelectorAll('.fx-history-step.selected').length, 0)
  assert.equal(root.querySelectorAll('.fx-edge-flow-edge').length, 0)
  const speed = root.querySelector('[data-history-speed]') as HTMLSelectElement
  speed.value = '4'
  speed.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  ;(root.querySelector('[data-action="history-play"]') as HTMLElement).click()
  await waitFor(() => {
    const text = root.querySelector('.fx-playbar-count')?.textContent ?? ''
    const match = /^第 (\d+) \/ 5 步/.exec(text)
    return Boolean(match && Number(match[1]) >= 1)
  }, 'playback to reveal its first step')
  ;(root.querySelector('[data-action="history-play"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('[data-action="history-play"]')?.textContent?.includes('继续'),
    'playback paused mid-run',
  )
  const revealed = Number(
    /第 (\d+) \/ 5 步/.exec(root.querySelector('.fx-playbar-count')?.textContent ?? '')?.[1],
  )
  assert.ok(revealed >= 1 && revealed < 5, `expected partial playback, got ${revealed}`)
  assert.ok(root.querySelectorAll('.fx-node.current').length >= 1)

  // Switch to the legacy run from the history run selector. Its single step
  // remains readable, but canvas nodes must not be labelled "unexecuted".
  const historyRunSelect = root.querySelector('[data-history-run-select]') as HTMLSelectElement
  historyRunSelect.value = 'legacy-run'
  historyRunSelect.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  await waitFor(
    () =>
      root.querySelectorAll('.fx-history-step').length === 1 &&
      root.querySelector('.fx-history-step')?.textContent?.includes('legacy'),
    'legacy run history',
  )
  const legacyNode = (id: string) =>
    [...root.querySelectorAll('.fx-history-node')].find(
      (node) => (node as HTMLElement).dataset.nodeId === id,
    )!
  assert.ok(legacyNode('hello').classList.contains('fx-hstate-unmapped'))
  assert.ok(legacyNode('repeat').classList.contains('fx-hstate-unmapped'))
  assert.ok(legacyNode('manual').classList.contains('fx-hstate-entry'))
  ;(legacyNode('repeat') as HTMLElement).click()
  await waitFor(
    () => legacyNode('repeat').classList.contains('selected'),
    'legacy loop node inspector',
  )
  assert.match(root.querySelector('.fx-sidebar')?.textContent ?? '', /缺少节点定位信息/)
  assert.doesNotMatch(root.querySelector('.fx-sidebar')?.textContent ?? '', /没有执行这个循环节点/)

  // Return to the editor and check the selected node's latest-run context.
  ;(root.querySelector('[data-action="close-history"]') as HTMLElement).click()
  await waitFor(() => root.querySelector('.fx-topbar .fx-workflow-select'), 'return to editor')
  assert.equal(root.querySelector('.fx-history-topbar'), null)
  const helloNode = root.querySelector('.fx-node[data-node-id="hello"]') as HTMLElement
  helloNode.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  await waitFor(() => root.querySelector('.fx-inspector-title')?.textContent === '打印轮次', 'editor node selected')
  assert.equal(glyph('.fx-inspector-icon'), bashIcon)
  const context = root.querySelector('[data-node-run-context]')
  assert.ok(context)
  assert.match(context.textContent ?? '', /最近运行 · 节点上下文/)
  assert.match(context.textContent ?? '', /上一步/)
  assert.match(context.textContent ?? '', /call #2/)

  await t.test('only nearby input ports snap and accept a connection', async () => {
    await waitFor(() => root.querySelector('#fx-edge-temp'), 'editor edge layer')
    const output = root.querySelector<HTMLElement>('[data-node-id="summary"] .fx-port.out')!
    const target = root.querySelector<HTMLElement>('[data-node-id="fallback"]')!
    const input = target.querySelector<HTMLElement>('.fx-port.in')!
    const otherOutput = target.querySelector<HTMLElement>('.fx-port.out')!
    const preview = root.querySelector('#fx-edge-temp')!
    const count = root.querySelectorAll('[data-edge-line]').length
    // jsdom has no layout. Put the input at (300, 200) in screen coordinates.
    input.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
    Object.defineProperties(target, { offsetLeft: { value: 420 }, offsetTop: { value: 160 } })
    Object.defineProperties(input, { offsetLeft: { value: -6 }, offsetWidth: { value: 12 },
      offsetTop: { value: 44 }, offsetHeight: { value: 12 } })
    let hit = target
    document.elementFromPoint = () => hit
    const fire = (type: string, clientX: number) => {
      output.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX, clientY: 200 }))
    }
    fire('pointerdown', 100)
    fire('pointermove', 312)
    assert.ok(input.classList.contains('snap-target'))
    assert.equal(target.style.outline, '')
    assert.match(preview.getAttribute('d')!, /, 420 210$/)
    fire('pointermove', 350)
    assert.ok(!input.classList.contains('snap-target'))
    fire('pointerup', 350)
    assert.equal(preview.getAttribute('d'), '')

    fire('pointerdown', 100)
    fire('pointermove', 312)
    hit = otherOutput
    fire('pointerup', 312)
    assert.ok(!input.classList.contains('snap-target'))
    hit = target
    fire('pointerdown', 100)
    fire('pointermove', 312)
    fire('pointercancel', 312)
    assert.equal(root.querySelector('.connecting, .snap-target'), null)
    assert.equal(root.querySelectorAll('[data-edge-line]').length, count)

    fire('pointerdown', 100)
    fire('pointerup', 312)
    await waitFor(() => root.querySelectorAll('[data-edge-line]').length === count + 1, 'new edge')
  })
})
