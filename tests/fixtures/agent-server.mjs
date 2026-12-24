#!/usr/bin/env node
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'

const option = name => existsSync(process.argv[1] + '.' + name)
assert.equal(process.env.CODEX_THREAD_ID, undefined)
assert.deepEqual(process.argv.slice(2, 4), ['app-server', '--stdio'])
const isolated = process.argv.includes('cli_auth_credentials_store="ephemeral"')
const write = data => console.log(JSON.stringify(data))
let session
const loaded = new Map()
const requests = new Map()
const send = (method, params, id) => {
  if (id != null) requests.set(id, session.threadId)
  write({ id, method, params: { ...session, ...params } })
}
const complete = status => send('turn/completed', { turn: { status, id: session.turnId } })
let initialized = false
let threads = 0
let released = 0
let history = []
let config
async function runtimeClient(mcp) {
  assert.match(mcp.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  const { hostname } = new URL(mcp.url)
  for (const key of ['NO_PROXY', 'no_proxy']) {
    assert.ok(process.env[key] === '*' || process.env[key]?.split(',').some(entry => entry.trim() === hostname))
  }
  const call = async (method, params = {}, id = 1) => {
    const res = await fetch(mcp.url, { method: 'POST',
      headers: { ...mcp.http_headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: id || undefined }) })
    if (!id) return assert.equal(res.status, 202)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.id, id)
    return data
  }
  const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  await call('notifications/initialized', {}, 0)
  const { result: { tools } } = await call('tools/list')
  const invoke = async (name, args = {}) => (await call('tools/call', { name, arguments: args })).result
  return { tools, invoke, call }
}
async function queryTools(mcp) {
  const { tools, invoke, call } = await runtimeClient(mcp)
  assert.deepEqual(tools.map(t => t.name), ['flowx_workflows', 'flowx_run_history'])
  assert.ok(tools.every(t => t.annotations.readOnlyHint && !t.execute && !t.inputSchema.additionalProperties))
  const data = await invoke('flowx_workflows')
  assert.deepEqual(JSON.parse(data.content[0].text), { total: 8, workflows: [] })
  const recent = await invoke('flowx_run_history', { definitionId: 'f1', limit: 4 })
  const { sampled, counts } = JSON.parse(recent.content[0].text)
  assert.equal(sampled, 4)
  assert.equal(counts.failed, 2)
  assert.equal((await invoke('flowx_run_history', { limit: 5000 })).isError, true)
  assert.equal((await call('tools/call', { name: 'other' })).error.code, -32602)
  assert.equal((await call('other')).error.code, -32601)
}
async function manageWorkflow(mcp) {
  const { tools, invoke } = await runtimeClient(mcp)
  assert.deepEqual(Object.keys(config.config), ['mcp_servers.flowx_runtime'])
  assert.equal(config.approvalPolicy, 'on-request')
  assert.equal(config.sandbox, 'workspace-write')
  assert.equal(mcp.default_tools_approval_mode, undefined)
  const auto = config.approvalsReviewer === 'auto_review'
  assert.deepEqual(mcp.tools, Object.fromEntries(tools.map(t => [t.name, {
    approval_mode: auto && ['flowx_workflow', 'flowx_run'].includes(t.name) ? 'auto' : 'approve',
  }])))
  assert.ok(mcp.tool_timeout_sec > 60)
  assert.equal(tools.find(t => t.name === 'flowx_workflow').annotations.readOnlyHint, false)
  assert.equal((await invoke('flowx_workflows')).isError, false)
  async function workflow(id, args) {
    const item = { type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_workflow', id, arguments: args }
    send('item/started', { item: { ...item, status: 'inProgress' } })
    const result = await invoke(item.tool, args)
    send('item/completed', { item: { ...item, status: result.isError ? 'failed' : 'completed', result } })
    return result
  }
  const node = await workflow('lookup', { action: 'nodes', node: 'agent.call' })
  assert.ok(JSON.parse(node.content[0].text).inputSchema.properties.effort)
  const created = await workflow('save', { action: 'create', id: 'approval-demo',
    graph: { nodes: [{ id: 'ask', type: 'human.confirm', config: { question: 'proceed?' } }], edges: [] } })
  if (!created.isError) assert.equal(JSON.parse(created.content[0].text).id, 'approval-demo')
  if (auto) {
    const { id, revision } = JSON.parse(created.content[0].text)
    const update = await workflow('publish', { action: 'update', id, revision, title: '早报',
      graph: { nodes: [{ id: 'timer', type: 'trigger.schedule', config: { cron: '0 9 * * *' } },
        { id: 'step', type: 'delay', config: { durationMs: 1 } }], edges: [{ id: 'link', from: 'timer', to: 'step' }] } })
    const saved = JSON.parse(update.content[0].text)
    assert.equal(saved.triggersEnabled, false)
    const enable = await workflow('enable', { action: 'triggers', id, revision: saved.revision, enabled: true })
    assert.equal(enable.isError, false)
    assert.equal((await invoke('flowx_run', { action: 'start', id, input: {} })).isError, false)
  }
}
const mcpApproval = {
  serverName: 'flowx_runtime', mode: 'form', requestedSchema: { type: 'object', properties: {} },
  message: 'Allow the flowx_runtime MCP server to run tool "flowx_workflow"?',
  _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'],
    tool_name: 'flowx_workflow', tool_params: { action: 'nodes', node: 'agent.call' } },
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params: p, result } = JSON.parse(line)
  const reply = result => write({ id, result })
  if (method === 'initialize') {
    assert.equal(p.capabilities.experimentalApi, true)
    reply({ userAgent: 'Codex Desktop/0.179.0 (test)', codexHome: process.env.CODEX_HOME })
    continue
  }
  if (method === 'initialized') {
    initialized = true
    continue
  }
  assert.ok(initialized)
  if (method === 'config/read') {
    assert.ok(isolated)
    reply({ config: { cli_auth_credentials_store: 'ephemeral', sqlite_home: process.env.CODEX_HOME,
      features: { memories: true }, memories: { use_memories: true, generate_memories: true, disable_on_external_context: false } } })
  }
  if (method === 'getAuthStatus') {
    assert.ok(!isolated)
    reply({ authMethod: 'apikey', authToken: 'fixture' })
  }
  if (method === 'account/login/start') {
    assert.ok(isolated)
    reply({ type: 'apiKey' })
  }
  if (method === 'account/read') reply({ requiresOpenaiAuth: true, userId: 'exclude-me',
    account: option('offline') ? null : option('key') ? { type: 'apiKey' } :
      { type: 'chatgpt', email: 'private@example.org', planType: 'prolite', workspaceName: 'Test team' } })
  if (method === 'account/rateLimits/read') {
    assert.equal(p.excludeResetCreditDetails, true)
    assert.ok(!option('key'))
    if (option('no-limits')) write({ id, error: { message: 'exclude-me' } })
    else reply({
      accountId: 'exclude-me', rateLimits: { primary: { usedPercent: 99 } },
      rateLimitsByLimitId: { codex: {
        primary: { windowDurationMins: 300, usedPercent: 12, resetsAt: 1800000000 },
        secondary: { windowDurationMins: 10080, usedPercent: 0, resetsAt: null },
        credits: { balance: '0', unlimited: false },
      } },
      rateLimitResetCredits: { availableCount: 0, credits: [{ id: 'exclude-me' }] },
    })
  }
  if (method === 'account/usage/read') {
    assert.ok(!option('key'))
    reply({ dailyUsageBuckets: [{ startDate: '2026-12-22', tokens: 12345 }, { startDate: '2026-12-20', tokens: 33 }] })
  }
  if (method === 'model/list') reply({ data: option('empty') ? [] : [{ model: 'test', displayName: 'Test', isDefault: true,
    inputModalities: option('text-only') ? ['text'] : ['text', 'image'],
    serviceTiers: [{ id: 'priority' }], supportedReasoningEfforts: [{ reasoningEffort: 'high' }], defaultReasoningEffort: 'high' }] })
  if (method?.startsWith('thread/')) assert.ok(['thread/start', 'thread/inject_items', 'thread/unsubscribe'].includes(method))
  if (method === 'thread/start') {
    assert.equal(released + loaded.size, threads)
    session = { threadId: 'remote-thread-' + ++threads, turnId: 'remote-turn' }
    if (threads > 1) send('item/completed', { threadId: 'unloaded-thread', item: { type: 'agentMessage', id: 'old', text: 'stale' } })
    history = []
    assert.equal(p.ephemeral, true)
    assert.equal(p.threadId, undefined)
    assert.equal(p.dynamicTools, undefined)
    assert.equal('serviceTier' in p, false)
    config = p
    loaded.set(session.threadId, { session, config, history })
    const full = p.sandbox === 'danger-full-access'
    assert.equal(p.approvalPolicy, full ? 'never' : 'on-request')
    const type = full ? 'dangerFullAccess' : p.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite'
    reply({ thread: { id: session.threadId, ephemeral: p.model !== 'persistent', path: null }, cwd: p.cwd, model: p.model, approvalPolicy: p.approvalPolicy,
      approvalsReviewer: p.model === 'manual-review' ? 'user' : p.approvalsReviewer,
      sandbox: { type: p.model === 'bad' ? 'dangerFullAccess' : p.model === 'restricted' ? 'workspaceWrite' : type } })
  }
  const target = p?.threadId ?? (!method && requests.get(id))
  if (target) ({ session, config, history } = loaded.get(target))
  if (method === 'thread/unsubscribe') {
    assert.ok(loaded.delete(p.threadId))
    released++
    reply({ status: option('unsubscribe-failed') ? 'notSubscribed' : 'unsubscribed' })
  }
  if (method === 'thread/inject_items') {
    assert.equal(p.threadId, session.threadId)
    assert.ok(p.items.length)
    for (const item of p.items) {
      assert.equal(item.type, 'message')
      assert.ok(['user', 'assistant'].includes(item.role))
      assert.equal(item.content.length, 1)
      assert.equal(item.content[0].type, item.role === 'user' ? 'input_text' : 'output_text')
    }
    history.push(...p.items.map(item => [item.role, item.content[0].text]))
    if (config.model === 'no-history') write({ id, error: { message: 'unsupported' } })
    else reply({})
  }
  if (method === 'turn/start') {
    assert.equal(p.threadId, session.threadId)
    assert.equal(p.effort, 'high')
    assert.equal('serviceTier' in p, false)
    const text = p.input[0].text
    if (text === 'disconnect') process.exit(1)
    send('item/agentMessage/delta', { itemId: 'a', delta: 'other', threadId: 'wrong' })
    send('item/agentMessage/delta', { itemId: 'a', delta: 'hello' })
    reply({ turn: { id: session.turnId } })
    send('item/agentMessage/delta', { itemId: 'a', delta: ' world' })
    if (text === 'process info') {
      if (threads === 1) process.once('exit', () => writeFileSync(process.argv[1] + '.closed-' + process.pid, ''))
      const mcp = config.config['mcp_servers.flowx_runtime']
      const { tools } = await runtimeClient(mcp)
      const info = { pid: process.pid, threads, released, sandbox: config.sandbox,
        tools: tools.map(t => t.name), previous: history.filter(([role]) => role === 'user').map(([,text]) => text) }
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(info) } })
      complete('completed')
    } else if (text === 'inspect-image') {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(p.input.slice(1)) } })
      complete('completed')
    } else if (text === 'show-history') {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(history) } })
      complete('completed')
    } else if (text === 'query tools') {
      await queryTools(config.config['mcp_servers.flowx_runtime'])
      send('item/completed', { item: { id: 'query', type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_workflows' } })
      complete('completed')
    } else if (text === 'manage workflow') {
      await manageWorkflow(config.config['mcp_servers.flowx_runtime'])
      complete('completed')
    } else if (text === 'review workflow') {
      assert.equal(config.approvalsReviewer, 'auto_review')
      assert.equal(config.config['mcp_servers.flowx_runtime'].tools.flowx_workflow.approval_mode, 'auto')
      send('mcpServer/elicitation/request', { ...mcpApproval, _meta: { ...mcpApproval._meta,
        tool_params: { action: 'create', id: 'approval-demo', graph: { nodes: [], edges: [] } },
      } }, 'review')
    } else if (text === 'mcp approval') {
      send('mcpServer/elicitation/request', mcpApproval, 0)
    } else if (text === 'full' || text === 'restricted again') {
      const full = text === 'full'
      assert.equal(config.approvalsReviewer, full ? 'user' : 'auto_review')
      assert.equal(config.sandbox, full ? 'danger-full-access' : 'workspace-write')
      complete('completed')
    } else if (text === 'approve') {
      send('item/commandExecution/requestApproval', { command: 'echo ok' }, 111)
    } else if (text === 'session' || text === 'different' || text === 'restricted-command') {
      send('item/commandExecution/requestApproval', {
        command: text === 'different' ? 'echo different' : 'echo ok', cwd: config.cwd, reason: 'Verify output',
        availableDecisions: text === 'restricted-command' ? ['cancel'] : ['accept', 'acceptForSession', 'decline'],
      }, text === 'session' ? 120 : text === 'different' ? 123 : 124)
    } else if (text.startsWith('weather-approval')) {
      const command = `/bin/zsh -lc "curl -fsS --max-time 12 'https://wttr.in/Chengdu?lang=zh&format=3'"`
      const cwd = text.endsWith('-other') ? config.cwd + '/other' : config.cwd
      send('item/commandExecution/requestApproval', {
        command, cwd, kind: 'command', itemId: 'weather',
        availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['curl'] } }, 'decline', 'cancel'],
      }, 125)
    } else if (text === 'stream') {
      const cmd = { id: 'cmd', type: 'commandExecution', command: '/bin/zsh -lc "cat package.json"' }
      send('item/started', { item: { ...cmd, commandActions: [{ type: 'read', name: 'package.json', path: '/repo/package.json' }] } })
      send('item/commandExecution/outputDelta', { itemId: cmd.id, delta: 'first' })
      send('item/commandExecution/outputDelta', { itemId: cmd.id, delta: ' line' })
      send('item/completed', { item: { ...cmd, exitCode: 0, aggregatedOutput: null } })
      send('item/completed', { item: { ...cmd, id: 'search', command: 'rg hello', commandActions: [{ type: 'search', query: 'hello' }] } })
      send('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'done' } })
      complete('completed')
    } else if (text === 'wait') {
      send('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'echo' } })
    } else {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: (history.length ? 'continued ' : 'new ') + text } })
      complete('completed')
    }
  }
  if (id === 'review') {
    if (result.action === 'accept') {
      const { invoke } = await runtimeClient(config.config['mcp_servers.flowx_runtime'])
      const created = await invoke('flowx_workflow', { action: 'create', id: 'approval-demo', graph: { nodes: [], edges: [] } })
      assert.equal(created.isError, false)
    } else assert.equal(result.action, 'decline')
    complete('completed')
  }
  if (id === 0) {
    assert.deepEqual(result, { action: 'accept', content: {}, _meta: null })
    send('serverRequest/resolved', { requestId: id })
    send('mcpServer/elicitation/request', { ...mcpApproval, turnId: null, serverName: 'other' }, 'external')
  }
  if (id === 'external') {
    assert.deepEqual(result, { action: 'decline', content: null, _meta: null })
    send('mcpServer/elicitation/request', { ...mcpApproval, mode: 'url', url: 'https://example.org' }, 'url')
  }
  if (id === 'url') {
    assert.deepEqual(result, { action: 'cancel', content: null, _meta: null })
    send('mcpServer/elicitation/request', { ...mcpApproval, requestedSchema: {
      type: 'object', properties: { secret: { type: 'string' } },
    } }, 'form')
  }
  if (id === 'form') {
    assert.deepEqual(result, { action: 'cancel', content: null, _meta: null })
    complete('completed')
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
  if (id === 120) {
    assert.deepEqual(result, { decision: 'acceptForSession' })
    send('item/permissions/requestApproval', { permissions: { network: { enabled: true } } }, 121)
  }
  if (id === 121) {
    assert.deepEqual(result, { permissions: { network: { enabled: true } }, scope: 'session' })
    send('item/started', { item: { type: 'fileChange', id: 'edit', changes: [] } })
    send('item/fileChange/patchUpdated', { itemId: 'edit', changes: [{ path: 'notes.md', diff: '+hello' }] })
    send('item/fileChange/requestApproval', { itemId: 'edit', grantRoot: config.cwd }, 122)
  }
  if (id === 122 || id === 123 || id === 124) {
    assert.deepEqual(result, { decision: id === 122 ? 'acceptForSession' : id === 123 ? 'accept' : 'cancel' })
    complete('completed')
  }
  if (id === 125) {
    assert.deepEqual(result, { decision: 'accept' })
    complete('completed')
  }
  if (method === 'turn/interrupt') {
    assert.deepEqual(p, session)
    reply({})
    send('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'echo', status: 'stopped' } })
    complete('interrupted')
  }
}
