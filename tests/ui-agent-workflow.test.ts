/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, clientPlugin, installDom, mockEventSource } from './dom.ts'
import { BASE_ENABLED, hostFor } from './host-helpers.ts'
import { makeTempDir, waitFor, writeSteps } from './helpers.ts'

test('the node picker confirms full access, saves it once and clears it when changing scope', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'daily', ['agent.call', { text: 'hello', mode: 'ask' }])
  const h = await hostFor(t, {
    workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-shell', 'ui-workbench', 'flowx-agent', 'flowx-agent-codex'],
  })
  const { agents, definitions } = h.host.ctx
  const project = agents.channelProjects()[0]
  const chat = agents.prepareChannel({ provider: 'codex', name: '微信', title: '本人私聊', project: project.id })()
  const controller = new AbortController()
  agents.attachChannel(chat, controller.signal, { async send() {} })
  const config = () => definitions.load(definitions.get('daily')!).graph.nodes[0].config!
  const restore = installDom(undefined, true)
  mockEventSource(t)
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const original = globalThis.fetch
  let grants = 0
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (url === '/api/agent/workflow-access') grants++
    return original(new URL(url, h.base), init)
  })
  const kernel = await boot({
    plugins: ['ui-shell', 'ui-workbench', 'flowx-agent'].map(clientPlugin), preferences: { lastPage: 'main' },
  })
  t.after(() => {
    controller.abort()
    kernel.disposePlugins()
    restore()
  })
  const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const click = async (selector: string) => (await waitFor(() => find(selector), selector)).click()
  const card = await waitFor(() => find('.fx-node[data-node-id="step1"]'))
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
  const mode = '[aria-label="选择权限模式"]'
  const route = '[aria-label="选择同步审批到私聊"]'
  await click(route)
  await click('[data-option="' + chat + '"]')
  assert.match(find(route).textContent, /微信/)
  await waitFor(() => config().approvalChat === chat)
  const panel = find(mode).closest<HTMLElement>('.fx-side-scroll')!
  panel.scrollTop = 310
  const open = async () => {
    await click(mode)
    await click('[data-option="full-access"]')
    return waitFor(() => find('dialog.ag-access[open]'))
  }
  const dialog = await open()
  assert.match(dialog.textContent, /daily.*step1.*自动触发.*极高风险/)
  assert.doesNotMatch(dialog.textContent, /Codex|了解更多/)
  const confirm = 'dialog.ag-access footer button:last-child'
  assert.equal(find(confirm).disabled, true)
  await click('dialog.ag-access footer button:first-child')
  await waitFor(() => !find('dialog.ag-access'))
  assert.equal(grants, 0)
  assert.equal(config().mode, 'ask')
  assert.equal(document.activeElement, find(mode))
  await open()
  await click('dialog.ag-access input')
  await click(confirm)
  await waitFor(() => config().accessGrant)
  assert.equal(config().mode, 'full-access')
  assert.equal(config().approvalChat, undefined)
  assert.equal(find(route).disabled, true)
  assert.equal(find('[data-config-key="accessGrant"]'), null)
  assert.match(card.textContent, /完全访问/)
  assert.equal(panel.isConnected, true)
  assert.equal(panel.scrollTop, 310)
  assert.equal(grants, 1)
  await click('[aria-label="选择本地项目"]')
  await click('[data-option="' + project.id + '"]')
  await waitFor(() => config().project === project.id)
  assert.equal(config().mode, undefined)
  assert.match(card.textContent, /帮我批准/)
  assert.equal(config().accessGrant, undefined)
  assert.equal(find(route).disabled, false)
})
