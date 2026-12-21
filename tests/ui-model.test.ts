import test from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error -- plain browser JS without declaration files
import { createState } from '../plugins/ui-workbench/client.modules/model/state.js'
// @ts-expect-error -- plain browser JS without declaration files
import { createNode, insertNode } from '../plugins/ui-workbench/client.modules/model/nodes.js'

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

test('invalid ports are rejected before layout or graph changes', () => {
  const state = createState()
  state.draft = { nodes: [{ id: 'check', type: 'flow.if' }], edges: [] }
  const before = structuredClone(state.draft)
  const result = insertNode(
    state,
    { id: 'step', type: 'bash' },
    { fromId: 'check', fromPort: 'body' },
    () => assert.fail('layout must not be called'),
  )
  assert.ok(result.problem)
  assert.deepEqual(state.draft, before)
})
