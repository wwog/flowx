/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { startExampleHost } from './host-helpers.ts'
import { makeTempDir, sleep, writeConfirmation } from './helpers.ts'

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

function registerWorkbench() {
  let cleanup: (() => void) | undefined
  let viewFactory: ((props: { navigation: HTMLElement }) => HTMLElement) | undefined
  ;(applyWorkbench as (ctx: any) => void)({
    effect(fn: () => unknown) {
      const result = fn()
      if (typeof result === 'function') cleanup = result as () => void
    },
    slots: {
      register(name: string, factory: (props: { navigation: HTMLElement }) => HTMLElement) {
        if (name === 'main') viewFactory = factory
      },
    },
  })
  assert.ok(viewFactory, 'workbench registered a main view')
  const navigation = document.createElement('nav')
  document.body.append(navigation)
  return {
    navigation, mount: () => viewFactory!({ navigation }),
    dispose: () => { cleanup?.(); navigation.remove() },
  }
}

test('run history reuses the canvas, shows step details, and plays steps one at a time', async (t) => {
  const workflowDir = join(makeTempDir('ui-history-'), 'workflows')
  cpSync(join(process.cwd(), 'examples/basic/workflows'), workflowDir, { recursive: true })
  writeConfirmation(workflowDir)
  const host = await startExampleHost({ workflowDir })
  t.after(async () => {
    await host.host.stop()
  })

  const { definitions } = host.host.ctx
  const originalGraph = definitions.load(definitions.get('official-demo')!).graph
  definitions.saveGraph({ id: 'branch-test', ...originalGraph })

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

  const background = await host.host.ctx.workflows.start('confirmation', { question: 'test' })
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

  const workbench = registerWorkbench()
  const root = workbench.mount()
  document.body.appendChild(root)
  t.after(() => {
    workbench.dispose()
    root.remove()
    globalThis.fetch = originalFetch
    restoreDom()
  })

  const row = (id: string) => workbench.navigation.querySelector<HTMLElement>(`[data-workflow-id="${id}"]`)!
  await waitFor(() => row('official-demo') && root.querySelector('[role="switch"]'), 'workflow list loaded')
  assert.equal(workbench.navigation.querySelectorAll('[data-workflow-id]').length, workflowsBody.workflows.length)
  assert.ok(workbench.navigation.querySelector('[data-action="new-workflow"]'))
  assert.equal(row('chengdu-weather').getAttribute('aria-current'), 'page')
  assert.doesNotMatch(workbench.navigation.textContent!, /\bTS\b/)
  assert.match(row('confirmation').textContent!, /等待中/)
  await host.host.ctx.workflows.cancel(background.runId)
  assert.equal(root.querySelector('.fx-topbar select, .fx-topbar [data-live], .fx-topbar [data-action="save"]'), null)
  assert.equal(root.querySelectorAll('[data-action="fit"]').length, 1)
  assert.equal(root.querySelectorAll('.fx-zoom-bar button:not(:has(svg))').length, 0)
  assert.ok(root.querySelector('.fx-zoom-bar [data-action="add-node-focus"]'))
  assert.equal(root.querySelector('[data-run-panel]'), null)
  assert.equal(root.querySelector('[data-hand], [data-action="toggle-hand"], [data-action="save"]'), null)
  const card = root.querySelector<HTMLElement>('.fx-node')!
  const world = root.querySelector<HTMLElement>('[data-world]')!
  const beforePan = world.style.transform
  const beforeLeft = card.style.left
  world.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true, clientX: 40 }))
  domWindow.dispatchEvent(new domWindow.MouseEvent('pointermove', { clientX: 100 }))
  domWindow.dispatchEvent(new domWindow.MouseEvent('pointerup', { clientX: 100 }))
  assert.notEqual(world.style.transform, beforePan)
  assert.equal(card.style.left, beforeLeft)
  assert.equal(root.querySelector('.fx-save-status')?.textContent, '')
  const toggle = () => root.querySelector<HTMLButtonElement>('[role="switch"]')!
  assert.equal(toggle().getAttribute('aria-checked'), 'true')
  toggle().click()
  await waitFor(() => toggle().getAttribute('aria-checked') === 'false', 'disable automatic triggers')
  assert.equal(host.host.ctx.definitions.triggersEnabled('chengdu-weather'), false)
  assert.match(row('chengdu-weather').textContent!, /已停用/)
  assert.match(row('confirmation').textContent!, /手动/)
  row('confirmation').click()
  assert.equal(toggle(), null)
  row('chengdu-weather').click()
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  row('official-demo').click()
  assert.equal(toggle(), null)
  const historyButton = () => root.querySelector<HTMLElement>('.fx-topbar [data-action="toggle-runpanel"]')!
  assert.equal(historyButton().textContent, '执行历史')
  historyButton().click()
  await waitFor(() => root.querySelectorAll('.fx-topbar .fx-run-row').length === 2, 'execution history')
  domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(root.querySelector('[data-run-panel]'), null)
  assert.equal(historyButton().getAttribute('aria-expanded'), 'false')

  await t.test('separate plugin instances own their view, state and cleanup', async () => {
    assert.equal(workbench.mount(), root)
    const second = registerWorkbench()
    const other = second.mount()
    document.body.appendChild(other)
    try {
      assert.notEqual(other, root)
      const add = await waitFor(
        () => other.querySelector<HTMLElement>('[data-action="add-node-focus"]'),
        'second workbench ready',
      )
      add.click()
      assert.ok(other.querySelector('.fx-sidebar'))
      assert.equal(root.querySelector('.fx-sidebar'), null)
      assert.equal(row('official-demo').getAttribute('aria-current'), 'page')
    } finally {
      second.dispose()
      other.remove()
    }
    assert.equal(other.childElementCount, 0)
    assert.equal(root.querySelectorAll('.fx-node').length, 6)
  })

  const glyph = (selector: string) => root.querySelector(selector + ' svg')?.innerHTML
  const bashIcon = glyph('[data-node-id="hello"] .fx-node-icon')
  assert.ok(bashIcon)
  const showPalette = () => root.querySelector<HTMLElement>('[data-action="add-node-focus"]')!.click()
  assert.equal(root.querySelector('.fx-sidebar'), null)
  showPalette()
  assert.equal(glyph('[data-palette-card="bash"] .fx-palette-icon'), bashIcon)
  domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(root.querySelector('.fx-sidebar'), null)
  const icons = root.querySelectorAll('.fx-node-icon[aria-hidden="true"] svg')
  assert.equal(icons.length, 6)
  assert.equal(new Set([...icons].map((icon) => icon.innerHTML)).size, 4)

  // Open the history canvas from the topbar.
  historyButton().click()
  ;(root.querySelector('[data-action="open-history"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-history-topbar') && root.querySelectorAll('.fx-history-step').length === 5,
    'history canvas with five steps',
  )
  assert.equal(root.querySelectorAll('.fx-history-node').length, 6)
  assert.equal(root.querySelector('.fx-next-step'), null)
  assert.equal(root.querySelector('[data-action="toggle-hand"], [data-action="save"]'), null)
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
  await waitFor(() => root.querySelector('.fx-edge-history-active'), 'history edge layer drawn')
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
  await waitFor(() => root.querySelector('.fx-topbar [data-action="run"]'), 'return to editor')
  assert.equal(root.querySelector('.fx-history-topbar'), null)
  const helloNode = root.querySelector('.fx-node[data-node-id="hello"]') as HTMLElement
  helloNode.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  helloNode.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  await waitFor(() => root.querySelector('.fx-inspector-title')?.textContent === '打印轮次', 'editor node selected')
  assert.equal(glyph('.fx-inspector-icon'), bashIcon)
  const context = root.querySelector('[data-node-run-context]')
  assert.ok(context)
  assert.match(context.textContent ?? '', /最近运行 · 节点上下文/)
  assert.match(context.textContent ?? '', /上一步/)
  assert.match(context.textContent ?? '', /call #2/)
  const canvas = root.querySelector('[data-canvas]')!
  canvas.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  canvas.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  assert.equal(root.querySelector('.fx-sidebar'), null)

  await t.test('only nearby input ports snap and accept a connection', async () => {
    await waitFor(() => root.querySelector('[data-edge-line]'), 'editor edge layer')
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
    assert.ok(input.classList.contains('available'))
    assert.equal(root.querySelector('[data-node-id="summary"] .available, .out.available'), null)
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
    const line = root.querySelector('[data-edge-line="edge-1"]')!
    assert.equal(line.getAttribute('stroke'), preview.getAttribute('stroke'))
    const segment = root.querySelector('[data-edge-id="edge-1"]')!
    segment.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    assert.ok(segment.isConnected)
    const midpoint = root.querySelector<HTMLElement>('[data-insert-edge="edge-1"]')!
    const coords = line.getAttribute('d')!.match(/-?[0-9.]+/g)!.map(Number)
    assert.equal(parseFloat(midpoint.style.left), (coords[0]! + coords[6]!) / 2)
    assert.equal(parseFloat(midpoint.style.top), (coords[1]! + coords[7]!) / 2)
    midpoint.dispatchEvent(new domWindow.MouseEvent('click', { bubbles: true, detail: 1 }))
    midpoint.dispatchEvent(new domWindow.MouseEvent('dblclick', { bubbles: true }))
    await waitFor(() => root.querySelectorAll('[data-edge-line]').length === count, 'double-click delete')
    assert.equal(root.querySelector('[data-edge-id="edge-1"]'), null)
    assert.ok(root.querySelector('[data-node-id="fallback"] .in.connected'), 'other incoming edge remains')
    assert.ok(root.querySelector('[data-node-id="summary"] .out:not(.connected)'))
  })

  await t.test('an unconnected node can start a wire while required fields are incomplete', async () => {
    showPalette()
    root.querySelector<HTMLElement>('[data-action="add-node"][data-type="bash"]')!.click()
    const card = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    assert.match(card.querySelector('[role="alert"]')!.textContent, /command/)
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    command.value = 'echo ok'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    assert.equal(card.querySelector('[role="alert"]'), null)
    command.value = '  '
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    assert.ok(card.classList.contains('invalid'))

    const drag = (output: Element, targetId: string) => {
      const port = root.querySelector<HTMLElement>(`[data-node-id="${targetId}"] .in`)!
      document.elementFromPoint = () => port
      port.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
      output.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
      assert.ok(port.classList.contains('available'))
      const stroke = root.querySelector('#fx-edge-temp')!.getAttribute('stroke')
      output.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }))
      return stroke
    }
    drag(card.querySelector('.out')!, 'summary')
    await waitFor(() => root.querySelector('[data-edge-line="edge-1"]'), 'standalone connection')
    const branch = root.querySelector('[data-node-id="check"] [data-port="out:true"]')!
    const color = drag(branch, 'bash')
    await waitFor(() => root.querySelector('[data-edge-line="edge-check-true"]'), 'reconnected branch')
    const yes = root.querySelector('[data-edge-line="edge-check-true"]')!
    const no = root.querySelector('[data-edge-line="edge-check-false"]')!
    assert.equal(yes.getAttribute('stroke'), color)
    assert.notEqual(no.getAttribute('stroke'), color)
    assert.equal(root.querySelectorAll('[data-edge-line]').length, 7)
    assert.match(root.querySelector('.fx-inspector')!.textContent, /Bash 命令/)
  })

  await t.test('the outlet button adds a step and a blank drop inserts into its source branch', async () => {
    const get = (selector: string) => root.querySelector<HTMLElement>(selector)!
    const count = () => root.querySelectorAll('[data-edge-line]').length
    const stepCount = root.querySelectorAll('.fx-node').length
    const edgeCount = count()
    const plus = get('[data-node-id="summary"] .fx-next-step')
    assert.equal(root.querySelectorAll('.fx-next-step').length, root.querySelectorAll('.fx-port.out').length)
    plus.click()
    assert.ok(get('dialog[open]'))
    assert.equal(get('[data-next-type="trigger.manual"]'), null)
    assert.equal(root.querySelectorAll('.fx-node').length, stepCount)
    get('dialog button').click()
    assert.equal(get('dialog'), null)
    assert.equal(count(), edgeCount)
    plus.click()
    const search = get('dialog input') as HTMLInputElement
    search.value = 'human.confirm'
    search.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    assert.equal(root.querySelectorAll('[data-next-type]').length, 1)
    get('[data-next-type="human.confirm"]').click()
    await waitFor(() => count() === edgeCount + 1, 'new step and edge')
    assert.equal(root.querySelectorAll('.fx-node').length, stepCount + 1)
    assert.ok(get('[data-node-id="summary"] .out.connected'))
    assert.ok(get('[data-node-id="confirm"].selected .in.connected'))
    assert.ok(get('[data-node-id="confirm"] .out:not(.connected)'))
    await waitFor(() => !get('.fx-save-status').textContent, 'valid graph saved before adding a loop')

    const branch = get('[data-node-id="check"] [data-port="out:false"]')
    const drop = (hit: HTMLElement, type = 'pointerup') => {
      document.elementFromPoint = () => hit
      branch.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
      branch.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX: 640, clientY: 300 }))
    }
    drop(get('[data-world]'), 'pointercancel')
    assert.equal(get('dialog'), null)
    drop(get('[data-node-id="summary"]'))
    assert.equal(get('dialog'), null)
    drop(get('[data-edge-id="edge-check-false"]'))
    assert.equal(get('dialog'), null)
    drop(get('[data-world]'))
    assert.match(get('dialog').textContent, /检查循环次数 · 否/)
    assert.match(get('dialog').textContent, /次数异常/)
    get('dialog').dispatchEvent(new domWindow.Event('cancel'))
    assert.ok(get('[data-node-id="fallback"] .in.connected'))
    drop(get('[data-canvas]'))
    get('[data-next-type="flow.loop"]').click()
    await waitFor(() => count() === edgeCount + 2, 'new loop connects back to the original downstream')
    assert.ok(get('[data-node-id="fallback"] .in.connected'))
    assert.ok(get('[data-node-id="repeat-2"] [data-port="out:done"].connected'))
    assert.ok(get('[data-node-id="repeat-2"] [data-port="out:body"]:not(.connected)'))
    assert.ok(get('[data-node-id="repeat-2"] .in.connected'))
    assert.equal(root.querySelectorAll('.fx-node').length, stepCount + 2)
    const edge = get('[data-edge-id="edge-check-false"]')
    edge.dispatchEvent(new domWindow.MouseEvent('pointerover', { bubbles: true }))
    assert.ok(get('[data-node-id="check"] [data-port="out:false"].highlight'))
    assert.ok(get('[data-node-id="repeat-2"] .in.highlight'))
    assert.equal(root.querySelectorAll('.fx-port.highlight').length, 2)
    edge.dispatchEvent(new domWindow.MouseEvent('pointerout', { bubbles: true }))
    assert.equal(get('.fx-port.highlight'), null)
  })

  await t.test('an unfinished loop stays in the tab without replacing the saved workflow', async () => {
    await waitFor(() => root.querySelector('.fx-save-status.error'), 'incomplete loop warning')
    const saved = definitions.load(definitions.get('official-demo')!).graph
    assert.ok(saved.nodes.some((node) => node.id === 'confirm'))
    assert.ok(!saved.nodes.some((node) => node.id === 'repeat-2'))
    row('chengdu-weather').click()
    assert.equal(root.querySelector('dialog'), null)
    assert.ok(row('chengdu-weather').hasAttribute('aria-current'))
    row('official-demo').click()
    assert.ok(root.querySelector('[data-node-id="repeat-2"]'))
    assert.ok(root.querySelector('.fx-save-status.error'))
    root.querySelector<HTMLElement>('[data-action="run"]')!.click()
    assert.match(root.querySelector('[data-toast-slot]')!.textContent, /无法运行/)

    const reopened = registerWorkbench()
    const editor = reopened.mount()
    document.body.appendChild(editor)
    try {
      const workflowRow = await waitFor(() => reopened.navigation.querySelector<HTMLElement>(
        '[data-workflow-id="official-demo"]'), 'reloaded workflows')
      workflowRow.click()
      assert.ok(editor.querySelector('[data-node-id="repeat-2"]'))
      assert.ok(editor.querySelector('.fx-save-status.error'))
    } finally {
      reopened.dispose()
      editor.remove()
    }
    root.querySelector<HTMLElement>('[data-node-id="repeat-2"] [data-action="next-step"]')!.click()
    root.querySelector<HTMLElement>('[data-next-type="delay"]')!.click()
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'fixed loop autosaved')
    assert.ok(definitions.load(definitions.get('official-demo')!).graph.edges
      .some((edge) => edge.from === 'repeat-2' && edge.fromPort === 'body' && edge.to === 'delay'))
  })

  await t.test('autosaving branch insertions preserves the target, sibling and loop back-edge', async () => {
    const get = (selector: string) => root.querySelector<HTMLElement>(selector)!
    row('branch-test').click()
    await waitFor(() => get('[data-edge-line="edge-check-true"]'), 'fresh workflow')
    const plus = get('[data-insert-edge="edge-check-true"]')
    assert.ok(plus.classList.contains('connected'))
    assert.ok(plus.parentElement!.matches('[data-world]'))
    const segment = get('[data-edge-id="edge-check-true"]')
    segment.dispatchEvent(new domWindow.MouseEvent('pointerover', { bubbles: true }))
    assert.ok(plus.classList.contains('visible'))
    assert.equal(root.querySelectorAll('.fx-next-step.visible').length, 1)
    segment.dispatchEvent(new domWindow.MouseEvent('pointerout', { bubbles: true, relatedTarget: plus }))
    assert.ok(plus.classList.contains('visible'))
    plus.dispatchEvent(new domWindow.MouseEvent('pointerout', { bubbles: true }))
    assert.ok(!plus.classList.contains('visible'))
    plus.click()
    assert.match(get('dialog').textContent, /自动接回「循环完成」/)
    get('dialog button').click()
    assert.equal(get('.fx-save-status').textContent, '')
    plus.click()
    get('[data-next-type="bash"]').click()
    const command = get('[data-config-key="command"]') as HTMLInputElement
    command.value = 'echo inserted'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    get('[data-action="back"]').click()
    assert.equal(get('.fx-sidebar'), null)
    get('[data-insert-edge="edge-1"]').click()
    get('[data-next-type="flow.if"]').click()
    assert.equal(get('[data-action="save"]'), null)
    await waitFor(() => !get('.fx-save-status').textContent, 'autosave inserted steps')
    const body = await (await host.url('/api/workflows/branch-test')).json() as {
      workflow: { graph: {
        nodes: { id: string; position: { x: number } }[]
        edges: { id: string; from: string; to: string; fromPort?: string }[]
      } }
    }
    const { nodes, edges } = body.workflow.graph
    const target = (from: string, port?: string) => edges.find((e) => e.from === from && e.fromPort === port)?.to
    assert.equal(edges.length, 9)
    assert.equal(edges.find((e) => e.id === 'edge-check-true')?.to, 'bash')
    assert.equal(target('check', 'false'), 'fallback')
    assert.equal(target('hello'), 'repeat')
    const condition = target('bash')!
    assert.equal(target(condition, 'true'), 'summary')
    assert.equal(target(condition, 'false'), 'summary')
    const x = (id: string) => nodes.find((n) => n.id === id)!.position.x
    assert.ok(x('check') < x('bash') && x('bash') < x(condition) && x(condition) < x('summary'))

    // A new first step must be shared by all triggers, but not by a loop's back-edge.
    showPalette()
    get('[data-action="add-node"][data-type="trigger.schedule"]').click()
    assert.ok(toggle(), 'a mixed manual and schedule draft offers the switch')
    const schedule = get('[data-node-id="schedule"] .out')
    const repeat = get('[data-node-id="repeat"] .in')
    document.elementFromPoint = () => repeat
    repeat.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
    schedule.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    schedule.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }))
    get('[data-insert-edge="edge-manual-repeat"]').click()
    assert.match(get('dialog').textContent, /所有已连接的触发器/)
    get('[data-next-type="human.confirm"]').click()
    const question = get('[data-config-key="question"]') as HTMLInputElement
    question.value = '继续？'
    question.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    await waitFor(() => !get('.fx-save-status').textContent, 'autosave shared entry')
    const updated = await (await host.url('/api/workflows/branch-test')).json() as typeof body
    const updatedTarget = (from: string) => updated.workflow.graph.edges.find((e) => e.from === from)?.to
    assert.equal(updatedTarget('manual'), 'confirm')
    assert.equal(updatedTarget('schedule'), 'confirm')
    assert.equal(updatedTarget('confirm'), 'repeat')
    assert.equal(updatedTarget('hello'), 'repeat')
    assert.equal(definitions.load(definitions.get('branch-test')!).graph.nodes
      .find((node) => node.id === 'confirm')?.config?.question, '继续？')
  })

  await t.test('one click creates a workflow and the title is editable without a native prompt', async () => {
    const title = () => root.querySelector<HTMLInputElement>('[data-workflow-title]')!
    workbench.navigation.querySelector<HTMLButtonElement>('[data-action="new-workflow"]')!.click()
    await waitFor(() => title()?.value === '未命名工作流', 'new workflow')
    assert.equal(document.activeElement, title())
    assert.equal(title().selectionEnd, title().value.length)
    const id = title().dataset.workflowTitle!
    assert.ok(row(id).hasAttribute('aria-current'))
    assert.equal(toggle(), null)
    title().value = '  每日工作流  '
    title().dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    assert.equal(title().value, '每日工作流')
    assert.match(row(id).textContent!, /每日工作流/)
    await waitFor(() => host.host.ctx.definitions.get(id)?.title === '每日工作流', 'persist title')
    title().focus()
    title().value = '取消改动'
    title().dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(title().value, '每日工作流')
    row('confirmation').click()
    title().focus()
    title().value = '确认工作流'
    title().blur()
    await waitFor(() => host.host.ctx.definitions.get('confirmation')?.title === '确认工作流', 'workflow display name')
    row(id).click()
    assert.equal(title().value, '每日工作流')
  })

  await t.test('drag commits on release and slow saves coalesce edits across navigation', async (t) => {
    const id = root.querySelector<HTMLElement>('[data-workflow-title]')!.dataset.workflowTitle!
    const savedNode = () => definitions.load(definitions.get(id)!).graph.nodes.find((node) => node.id === 'bash')!
    const startX = savedNode().position!.x
    const bash = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    const pointer = (type: string, clientX: number) =>
      bash.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX }))
    const request = globalThis.fetch
    let writes = 0
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    globalThis.fetch = async (url, init) => {
      if (url === `/api/workflows/${id}/graph` && ++writes === 1) await blocked
      return request(url, init)
    }
    t.after(() => { release(); globalThis.fetch = request })
    pointer('pointerdown', 0)
    pointer('pointermove', 40)
    pointer('pointercancel', 40)
    assert.equal(bash.style.left, `${startX}px`)
    pointer('pointerdown', 0)
    pointer('pointermove', 40)
    pointer('pointermove', 60)
    assert.equal(writes, 0)
    pointer('pointerup', 60)
    assert.equal(writes, 1)
    assert.equal(root.querySelector('.fx-sidebar'), null)
    pointer('pointerdown', 60)
    pointer('pointerup', 60)
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    for (const text of ['echo first', 'echo latest']) {
      command.value = text
      command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    }
    row('confirmation').click()
    assert.ok(row('confirmation').hasAttribute('aria-current'))
    assert.equal(root.querySelector('dialog'), null)
    assert.equal(writes, 1)
    release()
    await waitFor(() => savedNode().config?.command === 'echo latest', 'queued graph persisted')
    assert.equal(writes, 2)
    assert.equal(savedNode().position!.x, startX + 60)
    assert.equal(definitions.get(id)?.title, '每日工作流')
    assert.ok(row('confirmation').hasAttribute('aria-current'))
    row(id).click()
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'editor caught up')
    assert.match(root.querySelector('[data-node-id="bash"]')!.textContent, /echo latest/)
  })

  await t.test('failed autosaves retain the draft and retry when the browser is online', async (t) => {
    const id = root.querySelector<HTMLElement>('[data-workflow-title]')!.dataset.workflowTitle!
    const previous = definitions.get(id)!.revision
    const request = globalThis.fetch
    let offline = true
    globalThis.fetch = async (url, init) => {
      if (offline && url === `/api/workflows/${id}/graph`) throw new TypeError('offline')
      return request(url, init)
    }
    t.after(() => { globalThis.fetch = request })
    const node = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
    const title = root.querySelector<HTMLInputElement>('[data-node-title]')!
    title.value = '离线改动'
    title.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
    await waitFor(() => root.querySelector('.fx-save-status.error'), 'offline warning')
    assert.equal(definitions.get(id)!.revision, previous)
    assert.equal(title.value, '离线改动')
    offline = false
    domWindow.dispatchEvent(new domWindow.Event('online'))
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'online retry')
    assert.ok(definitions.load(definitions.get(id)!).graph.nodes.some((item) => item.title === '离线改动'))
    row('confirmation').click()
    row(id).click()
  })

  await t.test('typing preserves focus and a manual run waits for the latest graph', async () => {
    const id = root.querySelector<HTMLElement>('[data-workflow-title]')!.dataset.workflowTitle!
    const node = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
    const title = root.querySelector<HTMLInputElement>('[data-node-title]')!
    title.focus()
    title.value = '自动保存测试'
    title.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'debounced title saved')
    assert.equal(document.activeElement, title)
    assert.ok(definitions.load(definitions.get(id)!).graph.nodes.some((node) => node.title === title.value))
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    command.value = 'echo just-before-run'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    root.querySelector<HTMLElement>('[data-action="run"]')!.click()
    const output = await waitFor(() => root.querySelector('.fx-run-output'), 'manual run output')
    assert.match(output.textContent, /just-before-run/)
  })
})
