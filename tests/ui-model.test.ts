import test from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error -- plain browser JS without declaration files
import { applyWorkflow } from '../plugins/ui-workbench/client.modules/model/workflow.js'
// @ts-expect-error -- plain browser JS without declaration files
import { createState } from '../plugins/ui-workbench/client.modules/model/state.js'
// @ts-expect-error -- plain browser JS without declaration files
import { createNode, insertNode } from '../plugins/ui-workbench/client.modules/model/nodes.js'
// @ts-expect-error -- plain browser JS without declaration files
import { configSummary, uniqueNodeId } from '../plugins/ui-workbench/client.modules/model/graph.js'
// @ts-expect-error -- plain browser JS without declaration files
import { defaultPosition, insertionPosition } from '../plugins/ui-workbench/client.modules/canvas/layout.js'
// @ts-expect-error -- plain browser JS without declaration files
import { fieldMode } from '../plugins/ui-workbench/client.modules/model/values.js'
// @ts-expect-error -- plain browser JS without declaration files
import { historyNodeInfo } from '../plugins/ui-workbench/client.modules/model/history.js'
// @ts-expect-error -- plain browser JS without declaration files
import { runSnapshot } from '../plugins/ui-workbench/client.modules/model/trace.js'
// @ts-expect-error -- plain browser JS without declaration files
import { historyStateLabel } from '../plugins/ui-workbench/client.modules/shared/format.js'
import { expectFields } from './assertions.ts'

test('switching workflows clears inputs and selections without resetting the catalog or playback speed', () => {
  const state = createState()
  const { nodeMeta, history } = state
  history.speed = 2
  state.runInputText = '{"for":"previous"}'
  state.selectedNodeId = 'old'
  state.dismissedRunIds.add('r')
  applyWorkflow(state, { id: 'next', graph: { nodes: [], edges: [] } })
  expectFields(state, { runInputText: '{}', selectedNodeId: null })
  assert.equal(state.dismissedRunIds.size, 0)
  assert.equal(state.nodeMeta, nodeMeta)
  assert.equal(state.history.speed, 2)
})

test('Bash previews preserve multiline commands and placement leaves room for terminal output', () => {
  const command = 'for file in ./reports/*.json; do\n  echo "processing $file"\ndone'
  assert.equal(configSummary({ type: 'bash', config: { command } }), '$ ' + command)

  const existing = { id: 'first', type: 'bash', position: { x: 360, y: 0 } }
  const card = { dataset: { nodeId: existing.id }, offsetWidth: 343, offsetHeight: 228 }
  const app = {
    state: { draft: { nodes: [existing] } },
    rootEl: { querySelector: (selector: string) => selector === '[data-world]' ? { querySelectorAll: () => [card] } : null },
  }
  assert.deepEqual(defaultPosition(app, 'bash', { x: 0, y: 114 }), { x: 0, y: 355 })
  assert.deepEqual(defaultPosition(app, 'bash', { x: 360, y: 384 }), { x: 360, y: 625 })
  const expandedPort = { x: 703, y: 157.5 }
  assert.deepEqual(insertionPosition(app, 'bash', 'first', null, expandedPort), { x: 799, y: 0 })
  assert.deepEqual(defaultPosition(app, 'flow.if', { x: 0, y: 85 }), { x: 0, y: 0 })
})

test('Weixin send requires only the selected content and receive summarizes its filters', () => {
  const node = { type: 'weixin.send', config: { text: '日报', messageType: 'text' } }
  const meta = { fieldRules: {
    text: { selector: 'messageType', cases: { text: 'required' } },
    path: { selector: 'messageType', cases: { image: 'required' } },
  } }
  assert.equal(fieldMode(meta, node.config, 'text'), 'required')
  assert.equal(fieldMode(meta, node.config, 'path'), 'hidden')
  assert.equal(configSummary(node), '日报')
  node.config.messageType = 'image'
  assert.equal(fieldMode(meta, node.config, 'text'), 'hidden')
  assert.equal(fieldMode(meta, node.config, 'path'), 'required')
  assert.equal(configSummary(node), '图片')
  assert.equal(configSummary({ type: 'weixin.receive' }), '等待新消息')
  assert.equal(configSummary({ type: 'weixin.receive', config: { messageType: 'image', filter: '收图' } }), '等待图片 · 收图')
})

test('a loop reflects the status of a stopped branch and keeps attempt history on recovery', () => {
  const node = { id: 'each', type: 'flow.foreach' }
  const data = { node: 'query', callIndex: 3, attempt: 1,
    graph: { nodeId: 'request', loops: [{ nodeId: 'each', kind: 'foreach', index: 1, total: 3 }] } }
  const events = [
    { type: 'step/started', data },
    { type: 'run/retry-scheduled', data: { ...data, retryAt: '2030-06-01T00:00:00Z', error: { kind: 'transient' } } },
  ]
  function info(status: string, journal: unknown[]) {
    const snapshot = runSnapshot({ run: { status }, events: journal })
    return historyNodeInfo({ history: { ...snapshot, revealedCount: snapshot.steps.length } }, node)
  }
  assert.equal(historyStateLabel(info('retry_wait', events)), '迭代等待重试 · 2/3 轮')
  assert.equal(info('cancelled', events).state, 'cancelled')
  const next = { ...data, attempt: 2 }
  for (const [status, type] of [['interrupted', 'run/interrupted'], ['failed', 'step/failed']] as const) {
    const loop = info(status, [...events, { type: 'step/started', data: next }, { type, data: next }])
    assert.equal(loop.state, status)
    assert.doesNotMatch(historyStateLabel(loop), /已完成/)
    assert.equal(loop.latest.attempts[0].error.kind, 'transient')
    assert.equal(loop.latest.attempt, 2)
  }
})

test('the graph model inserts a condition after shared triggers without moving loop back-edges', () => {
  const state = createState()
  state.nodeMeta = [{ name: 'flow.if', title: '条件' }]
  state.draft = {
    nodes: [
      { id: 'manual', type: 'trigger.manual' },
      { id: 'timer', type: 'trigger.schedule' },
      { id: 'repeat', type: 'flow.loop' },
      { id: 'step', type: 'bash' },
    ],
    edges: [
      { id: 'manual-start', from: 'manual', to: 'repeat' },
      { id: 'timer-start', from: 'timer', to: 'repeat' },
      { id: 'body', from: 'repeat', fromPort: 'body', to: 'step' },
      { id: 'back', from: 'step', to: 'repeat' },
    ],
  }
  const node = createNode(state, 'flow.if')
  const { downstream } = insertNode(state, node, { fromId: 'manual' }, () => ({ x: 50, y: 30 }))
  assert.equal(downstream.id, 'repeat')
  assert.deepEqual(state.draft.edges, [
    { id: 'manual-start', from: 'manual', to: node.id },
    { id: 'timer-start', from: 'timer', to: node.id },
    { id: 'body', from: 'repeat', fromPort: 'body', to: 'step' },
    { id: 'back', from: 'step', to: 'repeat' },
    { id: 'edge-1', from: node.id, fromPort: 'true', to: 'repeat' },
    { id: 'edge-2', from: node.id, fromPort: 'false', to: 'repeat' },
  ])
})

test('closing automatic triggers needs no configuration and preserves the scheduled task on insertion', () => {
  const state = createState()
  state.nodeMeta = [{ name: 'workflow.disableTriggers', inputSchema: { properties: {} } }]
  state.draft = {
    nodes: [{ id: 'timer', type: 'trigger.schedule' }, { id: 'task', type: 'bash' }],
    edges: [{ id: 'start', from: 'timer', to: 'task' }],
  }
  const node = createNode(state, 'workflow.disableTriggers')
  assert.deepEqual(node.config, {})
  assert.equal(configSummary(node, state), '无需配置 · 本次运行继续')
  insertNode(state, node, { fromId: 'timer' }, () => ({ x: 320, y: 0 }))
  assert.deepEqual(state.draft.edges, [
    { id: 'start', from: 'timer', to: node.id },
    { id: 'edge-1', from: node.id, to: 'task' },
  ])
})

test('generated plugin node IDs avoid reserved template and prototype names', () => {
  for (const key of ['input', 'prev', 'prototype', '__proto__', '__defineGetter__', '__lookupSetter__']) {
    assert.equal(uniqueNodeId(createState(), 'plugin.' + key), key + '-node')
  }
})

test('invalid ports are rejected before layout or graph changes', () => {
  for (const type of ['flow.if', 'trigger.manual', 'bash']) {
    const state = createState()
    state.draft = { nodes: [{ id: 'source', type }], edges: [] }
    const before = structuredClone(state.draft)
    const result = insertNode(state, { id: 'step', type: 'bash' }, { fromId: 'source', fromPort: 'body' },
      () => assert.fail('layout must not be called'))
    assert.ok(result.problem)
    assert.deepEqual(state.draft, before)
  }
})

test('editing a new plugin trigger does not ask to stop it while the first disabled save is in flight', async () => {
  // @ts-expect-error -- plain browser JS without declaration files
  const { editNode } = await import('../plugins/ui-workbench/client.modules/actions/autosave.js')
  const state = createState()
  state.draft = { nodes: [{ id: 'mail', type: 'trigger.inbox' }], edges: [] }
  state.workflow = { id: 'example', triggersEnabled: true, triggers: [], edit: { draft: state.draft, pending: true } }
  let applied = false
  await editNode({ state }, () => { applied = true })
  assert.ok(applied)
})
