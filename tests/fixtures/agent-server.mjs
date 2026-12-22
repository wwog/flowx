#!/usr/bin/env node
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

assert.deepEqual(process.argv.slice(2), ['app-server', '--stdio'])
const write = data => console.log(JSON.stringify(data))
const session = { threadId: 'remote-thread', turnId: 'remote-turn' }
const send = (method, params, id) => write({ id, method, params: { ...session, ...params } })
const complete = status => send('turn/completed', { turn: { status, id: session.turnId } })
let initialized = false
let resumed = false
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params: p, result } = JSON.parse(line)
  const reply = result => write({ id, result })
  if (method === 'initialize') {
    assert.equal(p.capabilities.experimentalApi, true)
    reply({ userAgent: 'fixture' })
    continue
  }
  if (method === 'initialized') {
    initialized = true
    continue
  }
  assert.ok(initialized)
  if (method === 'account/read') reply({ account: { type: 'chatgpt' } })
  if (method === 'model/list') reply({ data: [{ model: 'test', displayName: 'Test', isDefault: true,
    supportedReasoningEfforts: [{ reasoningEffort: 'high' }], defaultReasoningEffort: 'high' }] })
  if (method === 'thread/start' || method === 'thread/resume') {
    resumed = method === 'thread/resume'
    if (resumed) assert.equal(p.threadId, session.threadId)
    assert.equal(p.approvalPolicy, 'on-request')
    assert.equal(p.sandbox, 'workspace-write')
    reply({ thread: { id: session.threadId }, cwd: p.cwd, model: p.model, approvalPolicy: p.approvalPolicy,
      approvalsReviewer: p.approvalsReviewer, sandbox: { type: p.model === 'bad' ? 'dangerFullAccess' : 'workspaceWrite' } })
  }
  if (method === 'turn/start') {
    assert.equal(p.threadId, session.threadId)
    assert.equal(p.effort, 'high')
    const text = p.input[0].text
    if (text === 'disconnect') process.exit(1)
    send('item/agentMessage/delta', { itemId: 'a', delta: 'other', threadId: 'wrong' })
    send('item/agentMessage/delta', { itemId: 'a', delta: 'hello' })
    reply({ turn: { id: session.turnId } })
    send('item/agentMessage/delta', { itemId: 'a', delta: ' world' })
    if (text === 'approve') {
      send('item/commandExecution/requestApproval', { command: 'echo ok' }, 111)
    } else if (text === 'wait') {
      send('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'echo' } })
    } else {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: (resumed ? 'continued ' : 'new ') + text } })
      complete('completed')
    }
  }
  if (id === 111) {
    assert.deepEqual(result, { decision: 'accept' })
    send('item/permissions/requestApproval', { permissions: { network: { enabled: true } } }, 112)
  }
  if (id === 112) {
    assert.deepEqual(result, { permissions: {}, scope: 'turn' })
    send('item/tool/requestUserInput', { questions: [{ id: 'q', question: 'Choose' }] }, 113)
  }
  if (id === 113) {
    assert.equal(result.answers.q.answers[0], 'yes')
    complete('completed')
  }
  if (method === 'turn/interrupt') {
    assert.deepEqual(p, session)
    reply({})
    send('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'echo', status: 'stopped' } })
    complete('interrupted')
  }
}
