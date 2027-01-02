#!/usr/bin/env node
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const option = name => existsSync(process.argv[1] + '.' + name)
const generated = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
assert.equal(process.env.CODEX_THREAD_ID, undefined)
assert.deepEqual(process.argv.slice(2, 4), ['app-server', '--stdio'])
const isolated = process.argv.includes('cli_auth_credentials_store="ephemeral"')
const write = data => console.log(JSON.stringify(data))
let session
const loaded = new Map()
const threadFile = id => process.argv[1] + '.' + id
function stored(id) {
  assert.match(id, /^remote-thread-[0-9a-f-]+$/)
  const path = threadFile(id)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}
// Simulate the server's own transcript, including across process restarts.
function capture(method, params) {
  const current = loaded.get(session.threadId)
  if (!current?.native || params.threadId && params.threadId !== session.threadId) return
  const { messages, native, positions } = current
  const item = params.item
  if (method === 'item/agentMessage/delta') {
    messages.set(params.itemId, ['assistant', (messages.get(params.itemId)?.[1] ?? '') + params.delta])
  }
  if (method === 'item/completed' && item.type === 'agentMessage') messages.set(item.id, ['assistant', item.text])
  if (method !== 'turn/completed') return
  positions.push({ id: params.turn.id, offset: history.length })
  for (const [role, text] of messages.values()) {
    const last = history.at(-1)
    if (role === 'assistant' && last?.[0] === role) last[1] += '\n' + text
    else history.push([role, text])
  }
  writeFileSync(threadFile(native.id), JSON.stringify({ native, last: params.turn, history, positions }))
}
const requests = new Map()
const send = (method, params, id) => {
  capture(method, params)
  if (id != null) requests.set(id, session.threadId)
  write({ id, method, params: { ...session, ...params } })
}
const complete = status => send('turn/completed', { turn: { status, id: session.turnId } })
const weatherQuestion = { type: 'agentMessage', id: 'weather-questions', delivery: 'async', phase: 'final_answer',
  text: '城市？\n渠道？\n- 微信\n- 邮件', questions: [{ title: '城市？', options: null }, { title: '渠道？', options: ['微信', '邮件'] }] }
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
  assert.deepEqual(tools.map(t => t.name), ['flowx_search', 'flowx_read', 'flowx_call'])
  assert.ok(tools.every(t => !t.execute && !t.inputSchema.additionalProperties))
  const data = await invoke('flowx_read', { id: 'workflows' })
  assert.deepEqual(JSON.parse(data.content[0].text), { total: 8, workflows: [] })
  const recent = await invoke('flowx_read', { id: 'runs', args: { definitionId: 'f1', limit: 4 } })
  const { sampled, counts } = JSON.parse(recent.content[0].text)
  assert.equal(sampled, 4)
  assert.equal(counts.failed, 2)
  assert.equal((await invoke('flowx_read', { id: 'runs', args: { limit: 5000 } })).isError, true)
  assert.equal((await call('tools/call', { name: 'other' })).error.code, -32602)
  assert.equal((await call('other')).error.code, -32601)
}
async function manageWorkflow(mcp) {
  const { tools, invoke } = await runtimeClient(mcp)
  const full = config.permissions === ':danger-full-access'
  if (!full) assert.deepEqual(Object.keys(config.config), ['mcp_servers.flowx_runtime', 'thread_unload_delay_secs'])
  assert.equal(config.config.thread_unload_delay_secs, 0)
  assert.equal(config.approvalPolicy, full ? 'never' : 'on-request')
  assert.equal(config.permissions, full ? ':danger-full-access' : ':workspace')
  assert.equal(mcp.default_tools_approval_mode, undefined)
  const auto = config.approvalsReviewer === 'auto_review'
  assert.deepEqual(mcp.tools, Object.fromEntries(tools.map(t => [t.name, {
    approval_mode: auto && t.name === 'flowx_call' ? 'auto' : 'approve',
  }])))
  assert.ok(mcp.tool_timeout_sec > 60)
  assert.equal(tools.find(t => t.name === 'flowx_call').annotations.readOnlyHint, false)
  assert.equal((await invoke('flowx_read', { id: 'workflows' })).isError, false)
  async function workflow(id, { action, ...input }) {
    const read = action === 'nodes'
    const args = read ? { id: 'node:' + input.node } : { id: 'action:workflow.' + action, args: input }
    const item = { type: 'mcpToolCall', server: 'flowx_runtime', tool: read ? 'flowx_read' : 'flowx_call', id, arguments: args }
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
  if (auto || full) {
    const { id, revision } = JSON.parse(created.content[0].text)
    const update = await workflow('publish', { action: 'update', id, revision, title: '早报',
      graph: { nodes: [{ id: 'timer', type: 'trigger.schedule', config: { cron: '0 9 * * *' } },
        { id: 'step', type: 'delay', config: { durationMs: 1 } }], edges: [{ id: 'link', from: 'timer', to: 'step' }] } })
    const saved = JSON.parse(update.content[0].text)
    assert.equal(saved.triggersEnabled, false)
    const enable = await workflow('enable', { action: 'triggers', id, revision: saved.revision, enabled: true })
    assert.equal(enable.isError, false)
    assert.equal((await invoke('flowx_call', { id: 'action:run.start', args: { id, input: {} } })).isError, false)
  }
}
const mcpApproval = {
  serverName: 'flowx_runtime', mode: 'form', requestedSchema: { type: 'object', properties: {} },
  message: 'Allow the flowx_runtime MCP server to run tool "flowx_read"?',
  _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'],
    tool_name: 'flowx_read', tool_params: { id: 'node:agent.call' } },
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
  if (method === 'configRequirements/read') {
    if (option('no-policy')) write({ id, error: { message: 'private-policy' } })
    else reply({ supportsIndependentSpeedModes: option('independent'),
      requirements: { featureRequirements: { fast_mode: !option('deny-fast') } } })
  }
  if (method === 'config/read') {
    if (!isolated) {
      assert.ok((p.cwd || p.cwd === null) && p.excludeOrigins && !p.includeLayers)
      reply({ config: { service_tier: option('fast') ? 'priority' : option('standard') ? 'default' : null,
        ...option('configured') && { model: 'custom', model_reasoning_effort: option('changed') ? 'medium' : 'xhigh',
          developer_instructions: 'private-config' } } })
      continue
    }
    reply({ config: { cli_auth_credentials_store: 'ephemeral', sqlite_home: process.env.CODEX_HOME,
      features: { memories: true }, memories: { use_memories: true, generate_memories: true, disable_on_external_context: false } } })
  }
  if (method === 'getAuthStatus') {
    assert.ok(!isolated)
    reply({ authMethod: option('predictions') || option('quota-menu') ? 'chatgpt' : 'apikey', authToken: 'fixture' })
  }
  if (method === 'accountSession/list') reply({ sessions: [{ isActive: true, selectedWorkspaceAccountId: 'fixture-team' }] })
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
      ordinaryUsageAllowed: option('quota-push') ? false : undefined,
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
  if (method === 'model/list' && option('quota-push')) {
    for (const limitId of ['other', 'codex', 'codex']) write({
      method: 'account/rateLimits/updated', params: { rateLimits: { limitId, primary: { usedPercent: 99 } } },
    })
  }
  if (method === 'model/list') reply({ data: option('empty') ? [] : [{ model: 'test', displayName: 'Test', isDefault: true,
    inputModalities: option('text-only') ? ['text'] : ['text', 'image'],
    serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed', internal: 'private-tier' },
      ...option('ultrafast') ? [{ id: 'ultrafast', name: 'Ultrafast' }] : []],
    defaultServiceTier: option('catalog-fast') ? 'fast' : null,
    supportedReasoningEfforts: [{ reasoningEffort: 'high' }], defaultReasoningEffort: 'high' },
    ...option('configured') ? [{ model: 'custom', defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'medium', 'xhigh'].map(reasoningEffort => ({ reasoningEffort })) }] : []] })
  if (method === 'thread/list') {
    assert.equal(p.currentAccountOnly, true)
    assert.equal(p.archived, false)
    assert.equal(p.includedThreadIds.length, 1)
    const thread = stored(p.includedThreadIds[0])?.native
    if (option('busy')) thread.status.type = 'active'
    if (option('moved')) thread.cwd = '/another-project'
    reply({ data: thread && !option('missing') ? [thread] : [] })
    continue
  }
  if (method === 'thread/turns/list') {
    assert.equal(p.sortDirection, 'desc')
    const saved = stored(p.threadId)
    const turns = saved.positions.map(t => ({ id: t.id, status: 'completed', items: [] }))
    turns.push(...saved.appended ?? [])
    if (option('foreign-turn')) turns.at(-1).id = 'other-client'
    const start = Number(p.cursor ?? 0)
    const data = turns.reverse().slice(start, start + p.limit)
    reply({ data, nextCursor: start + data.length < turns.length ? String(start + data.length) : null })
    continue
  }
  if (method === 'thread/sample/cancel') {
    reply({})
    continue
  }
  if (method === 'thread/items/list') {
    assert.deepEqual(p.deferOutput, { commandExecution: true, mcpToolCall: true })
    assert.ok(p.deferImages)
    assert.equal(p.sortDirection, 'asc')
    const { positions, history } = stored(p.threadId)
    const position = positions.find(turn => turn.id === p.turnId)
    assert.deepEqual(history[position.offset], ['user', 'stream'])
    const items = p.cursor === 'more' ? [
      { id: 'cmd', type: 'commandExecution', command: 'cat package.json', durationMs: 2431,
        commandActions: [{ type: 'read', name: 'package.json', path: '/repo/package.json', command: 'cat package.json' }],
        aggregatedOutput: 'private output' },
      { id: 'final', type: 'agentMessage', text: 'private message' },
    ] : [
      { id: 'a', type: 'agentMessage' },
      { id: 'unrelated', type: 'commandExecution', command: 'private' },
      { id: 'search', type: 'commandExecution', command: 'rg hello',
        commandActions: [{ type: 'search', command: 'rg hello', query: 'hello' }] },
    ]
    reply({ data: items.map(item => ({ turnId: p.turnId, item })), nextCursor: p.cursor ? null : 'more' })
    continue
  }
  if (method === 'thread/images/read') {
    if (p.itemId === 'external-upload') {
      assert.equal(p.turnId, 'next')
      assert.equal(p.index, 1)
      assert.equal(p.sourceKey, 'expected')
      reply({ url: 'data:image/png;base64,' + generated })
      continue
    }
    assert.equal(p.index, 0)
    assert.equal(p.itemId, 'ref')
    const { positions, history } = stored(p.threadId)
    const position = positions.find(turn => turn.id === p.turnId)
    assert.deepEqual(history[position.offset], ['user', 'generate image'])
    reply(option('remote-image') ? { url: 'https://invalid.example/image.png' } : { result: generated })
    continue
  }
  if (method === 'thread/sample') {
    assert.ok(option('predictions'))
    assert.ok(loaded.has(p.threadId))
    assert.equal(p.expectedTurnId, stored(p.threadId).last.id)
    assert.equal(p.disableMcp, true)
    assert.equal(p.turnTrigger, 'composer_predictions')
    assert.equal(p.threadSource, 'composer_predictions')
    assert.equal(p.responsesapiClientMetadata.prediction_source_turn_id, p.expectedTurnId)
    assert.equal(p.responsesapiClientMetadata.prediction_source_thread_id, p.threadId)
    const trigger = p.responsesapiClientMetadata.prediction_trigger
    writeFileSync(threadFile('sample-' + randomUUID()), JSON.stringify({ trigger, prompt: p.prompt, model: p.model, effort: p.effort }))
    if (!option('waiting')) reply({ sourceTurnId: option('wrong-source') ? 'wrong' : p.expectedTurnId,
      text: JSON.stringify({ suggestion: option('empty-suggestion') ? null : '  为这个改动补上测试。  ' }) })
    continue
  }
  if (method === 'project/create') {
    assert.ok(isolated)
    const project = { ...p, id: 'personal' }
    writeFileSync(threadFile('personal'), JSON.stringify(project))
    reply({ project })
    continue
  }
  if (method === 'project/read') { reply({ project: JSON.parse(readFileSync(threadFile('personal'))) }); continue }
  if (method === 'thread/memoryMode/set') { assert.equal(p.mode, 'enabled'); reply({}); continue }
  if (method === 'thread/list' && isolated) { reply({ data: [] }); continue }
  if (method?.startsWith('thread/')) assert.ok(['thread/start', 'thread/resume', 'thread/revert', 'thread/inject_items', 'thread/unsubscribe'].includes(method))
  if (method === 'thread/start' || method === 'thread/resume') {
    assert.equal(released + loaded.size, threads)
    const resume = method === 'thread/resume'
    const saved = resume && stored(p.threadId)
    if (resume) {
      assert.ok(saved && !loaded.has(p.threadId))
      if (option('occupied') || option('local-writer')) {
        write({ id, error: { code: -32600, message: 'thread ' + p.threadId +
          (option('occupied') ? ' already has an active writer' : ' already has a live local writer') } })
        continue
      }
      assert.equal(p.excludeTurns, true)
      assert.deepEqual(p.initialTurnsPage, { limit: 1, itemsView: 'notLoaded', sortDirection: 'desc' })
      assert.equal(p.ephemeral, undefined)
      assert.equal(p.cwd, saved.native.cwd)
      if (option('foreign-turn')) saved.last.id = 'other-client'
      if (option('resume-failed')) {
        write({ id, error: { message: p.threadId } })
        continue
      }
    } else {
      assert.equal(typeof p.ephemeral, 'boolean')
      assert.equal(p.threadId, undefined)
    }
    threads++
    session = { threadId: p.threadId ?? 'remote-thread-' + randomUUID(), turnId: randomUUID() }
    if (threads > 1) send('item/completed', { threadId: 'unloaded-thread', item: { type: 'agentMessage', id: 'old', text: 'stale' } })
    history = saved ? saved.history : []
    const sampling = resume && p.permissions === ':read-only'
    const verification = !resume && p.permissions === ':read-only' && p.approvalPolicy === 'never'
    if (sampling) {
      assert.ok(!isolated)
      assert.deepEqual(p.config.mcp_servers, {})
      assert.equal(p.config['mcp_servers.flowx_runtime'], undefined)
    } else if (isolated && p.projectId) assert.equal(p.ephemeral, false)
    else if (isolated || p.permissions === ':read-only') assert.equal(p.ephemeral, true)
    assert.equal(p.dynamicTools, undefined)
    if (p.permissions === ':read-only' && !verification) assert.equal('serviceTier' in p, false)
    if (p.serviceTier != null) {
      assert.equal(p.model, 'test')
      assert.ok(['priority', 'ultrafast'].includes(p.serviceTier))
    }
    config = p
    if (p.isolatedDynamicTools) {
      assert.equal(p.permissions, ':read-only')
      assert.deepEqual(p.environments, [])
      assert.ok(p.baseInstructions && p.developerInstructions)
      assert.equal(p.config['features.shell_tool'], false)
      assert.equal(p.config['features.apps'], false)
      assert.equal(p.config['features.memories'], false)
      assert.equal(p.config.web_search, 'disabled')
      assert.deepEqual(p.config.mcp_servers, {})
    }
    const thread = { id: session.threadId, projectId: p.projectId, ephemeral: p.ephemeral ?? false, cwd: p.cwd, path: null, status: { type: 'idle' } }
    if (p.model === 'persistent') thread.ephemeral = false
    if (p.model === 'temporary') thread.ephemeral = true
    loaded.set(session.threadId, { session, config, history, native: !thread.ephemeral && thread, messages: new Map(),
      positions: saved ? saved.positions : [] })
    const full = p.permissions === ':danger-full-access'
    assert.equal(p.approvalPolicy, full || sampling || verification ? 'never' : 'on-request')
    assert.ok(!('sandbox' in p))
    assert.ok([':read-only', ':workspace', ':danger-full-access'].includes(p.permissions))
    reply({ thread, initialTurnsPage: saved ? { data: [saved.last] } : null, isolatedDynamicTools: p.isolatedDynamicTools,
      cwd: p.cwd, model: sampling ? 'test' : p.model, approvalPolicy: p.approvalPolicy,
      modelProvider: option('other-provider') ? 'other' : 'openai', collaborationMode: option('plan') ? { mode: 'plan' } : null,
      approvalsReviewer: p.model === 'no-reviewer' ? undefined : p.model === 'manual-review' ? 'user' : p.approvalsReviewer,
      activePermissionProfile: p.model === 'no-profile' ? null : {
        id: p.model === 'bad' ? ':danger-full-access' : p.model === 'restricted' ? ':workspace' : p.permissions,
      } })
  }
  const target = p?.threadId ?? (!method && requests.get(id))
  if (target) ({ session, config, history } = loaded.get(target))
  if (method === 'thread/revert') {
    const current = loaded.get(target)
    const index = current.positions.findIndex(turn => turn.id === p.beforeTurnId)
    assert.ok(index >= 0)
    assert.equal(config.threadId, target)
    if (option('revert-failed')) {
      write({ id, error: { message: p.beforeTurnId } })
      continue
    }
    history.splice(current.positions[index].offset)
    current.positions.splice(index)
    current.reverted = true
    reply({ thread: current.native })
  }
  if (method === 'hooks/list') {
    const { matcher, hooks: [handler] } = config.config['hooks.PreToolUse'][0]
    assert.equal(handler.onFailure, 'block')
    const trusted = config.config['hooks.state']?.guard?.trusted_hash === 'current'
    assert.equal(trusted, config.permissions === ':danger-full-access')
    reply({ data: [{ hooks: [{ matcher, command: handler.command, eventName: 'preToolUse', source: 'sessionFlags',
      handlerType: 'command', key: 'guard', currentHash: 'current', enabled: !option('missing-hook'), async: false,
      trustStatus: trusted && !option('modified-hook') ? 'trusted' : 'untrusted' }] }] })
  }
  if (method === 'thread/unsubscribe') {
    assert.ok(loaded.delete(p.threadId))
    released++
    reply({ status: option('unsubscribe-failed') ? 'notSubscribed' : 'unsubscribed' })
    write({ method: 'thread/closed', params: { threadId: p.threadId } })
  }
  if (method === 'thread/inject_items') {
    assert.equal(config.threadId, undefined, 'a native resume must not duplicate message history')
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
  if (method === 'turn/settings/update') {
    assert.deepEqual(p, { ...session, approvalsReviewer: 'auto_review' })
    assert.equal(config.permissions, ':workspace')
    reply({ status: option('review-failed') ? 'targetUnavailable' : 'applied' })
  }
  if (method === 'turn/steer') {
    assert.equal('serviceTier' in p, false)
    assert.equal(p.expectedTurnId, session.turnId)
    const text = p.input[0].text ?? ''
    const images = p.input.slice(text ? 1 : 0)
    if (text) assert.deepEqual(p.input[0], { type: 'text', text, text_elements: [] })
    for (const image of images) {
      assert.equal(image.type, 'image')
      assert.match(image.url, /^data:image\//)
    }
    if (text === 'fail') {
      write({ id, error: { message: 'invalid steer' } })
      continue
    }
    if (text === 'wrong-turn') {
      reply({ turnId: 'stale' })
      continue
    }
    loaded.get(session.threadId).messages.set(randomUUID(), ['user', text])
    reply({ turnId: session.turnId })
    send('item/completed', { item: { type: 'userMessage', id: 'echo', content: p.input } })
    if (images.length) {
      send('item/completed', { item: { type: 'agentMessage', id: randomUUID(), text: JSON.stringify(p.input) } })
    } else if (text === '继续' || isolated && text.includes('城市？ 成都')) {
      send('item/completed', { item: { type: 'agentMessage', id: 'answer', phase: 'final_answer', text: '完成' } })
      complete('completed')
    } else {
      send('item/completed', { item: weatherQuestion })
      send('item/completed', { item: { type: 'agentMessage', id: 'received', text: '收到' } })
    }
  }
  if (method === 'turn/start') {
    assert.equal(p.threadId, session.threadId)
    assert.equal(p.serviceTier, config.serviceTier)
    if (config.isolatedDynamicTools) {
      if (p.outputSchema?.properties?.summary) {
        assert.deepEqual(p.outputSchema, { type: 'object', properties: { summary: { type: 'string' }, past: { type: 'string' } },
          required: ['summary', 'past'], additionalProperties: false })
        assert.equal(p.input.length, 1)
        assert.equal(history.length, 0)
        assert.deepEqual(JSON.parse(p.input[0].text), {
          context: '检查项目的线程设置 [Flowx redacted credential]', tools: ['command', 'read'], locale: 'zh-CN',
        })
        reply({ turn: { id: session.turnId } })
        const text = JSON.stringify({ summary: '沿用 Codex 原生持久线程', past: '已检查 Codex 线程设置' })
        send('item/completed', { item: { type: 'agentMessage', id: 'label', phase: 'final_answer', text } })
        complete('completed')
        continue
      }
      assert.deepEqual(p.outputSchema, { type: 'object', properties: { title: { type: 'string' } },
        required: ['title'], additionalProperties: false })
      assert.equal(p.input.length, 1)
      assert.equal(history.length, 0)
      const source = p.input[0].text
      assert.ok(source.startsWith('请优化消息流'))
      assert.doesNotMatch(source, /sk-abc/)
      reply({ turn: { id: session.turnId } })
      const text = source.includes('无效结果') ? 'bad json' : JSON.stringify({ title: '优化 Agent 消息过渡' })
      send('item/completed', { item: { type: 'agentMessage', id: 'title', phase: 'final_answer', text } })
      complete('completed')
      continue
    }
    assert.equal(p.outputSchema, undefined)
    assert.equal(p.turnTrigger, loaded.get(session.threadId).reverted ? 'edit_user_message' : undefined)
    if (p.model !== 'custom') assert.equal(p.effort, 'high')
    const text = p.input[0].text ?? ''
    if (text === 'reject-edit') {
      write({ id, error: { message: 'Replacement refused' } })
      continue
    }
    loaded.get(session.threadId).messages.set(randomUUID(), ['user', text])
    if (text === 'disconnect') process.exit(1)
    send('thread/name/updated', { threadName: text.startsWith('请优化消息流') ? '请优化消息流' : '示例对话' })
    send('item/agentMessage/delta', { itemId: 'a', delta: 'other', threadId: 'wrong' })
    send('item/agentMessage/delta', { itemId: 'a', delta: 'hello' })
    if (text === 'usage snapshot') {
      const initial = { inputTokens: 12, outputTokens: 3, totalTokens: 15 }
      send('thread/tokenUsage/updated', { tokenUsage: { total: initial } })
    }
    reply({ turn: { id: session.turnId } })
    send('item/agentMessage/delta', { itemId: 'a', delta: ' world' })
    if (text.startsWith('持续目标 · mock 目录核验\n')) {
      const review = text.includes('仅核验目标')
      assert.equal(isolated, false)
      assert.equal(config.ephemeral, review)
      assert.equal(config.permissions, review ? ':read-only' : ':workspace')
      if (review) {
        assert.equal(config.approvalPolicy, 'never')
        assert.equal(config.approvalsReviewer, 'user')
        assert.equal(config.config['features.memories'], false)
        assert.equal(config.config['features.apps'], false)
        assert.deepEqual(config.config.mcp_servers, {})
        assert.equal(config.config['mcp_servers.flowx_runtime'], undefined)
        assert.equal(history.length, 0)
      }
      if (review) send('item/completed', { item: { type: 'commandExecution', status: 'completed', id: 'inspection',
        command: 'cat report.txt', commandActions: [{ type: 'read', path: 'report.txt', command: 'cat report.txt' }], exitCode: 0 } })
      const proof = JSON.stringify({ pid: process.pid, cwd: config.cwd, thread: session.threadId })
      send('item/completed', { item: { type: 'agentMessage', id: 'a', phase: 'final_answer',
        text: (review ? 'FLOWX_VERIFIED: ' : 'FLOWX_OK: ') + proof } })
      complete('completed')
    } else if (text === 'model info') {
      const data = { model: p.model, effort: p.effort, serviceTier: p.serviceTier,
        resumed: !!config.threadId, ephemeral: config.ephemeral ?? false }
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(data) } })
      complete('completed')
    } else if (text === 'usage snapshot') {
      const total = { inputTokens: 42, outputTokens: 8, totalTokens: 50, cachedInputTokens: 20, reasoningOutputTokens: 1 }
      const tokenUsage = { total, last: { inputTokens: 30 }, modelContextWindow: 8192 }
      send('thread/tokenUsage/updated', { tokenUsage })
      send('thread/tokenUsage/updated', { tokenUsage })
      send('thread/tokenUsage/updated', { turnId: 'other', tokenUsage: { total: { inputTokens: 90, outputTokens: 10, totalTokens: 100 } } })
      complete('completed')
    } else if (text === 'usage resume') {
      assert.ok(config.threadId)
      send('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 62, outputTokens: 13, totalTokens: 75 } } })
      complete('completed')
    } else if (text === 'compact only') {
      send('item/completed', { item: { type: 'contextCompaction', id: 'compaction' } })
      complete('completed')
    } else if (text === 'questions' || text === 'finished questions') {
      send('item/started', { item: weatherQuestion })
      send('item/completed', { item: weatherQuestion })
      if (text === 'finished questions') complete('completed')
    } else if (text === 'reviewer' || text === 'marketplace review') {
      if (text === 'marketplace review') {
        assert.equal(config.permissions, ':read-only')
        assert.equal(config.config['features.shell_tool'], false)
        assert.deepEqual(config.config.mcp_servers, {})
        assert.equal(config.config['mcp_servers.flowx_runtime'], undefined)
      } else assert.equal(config.permissions, ':workspace')
      send('item/completed', { item: { type: 'agentMessage', id: 'reviewer', text: config.approvalsReviewer } })
      complete('completed')
    } else if (text === 'process info') {
      if (threads === 1) process.once('exit', () => writeFileSync(process.argv[1] + '.closed-' + process.pid, ''))
      const mcp = config.config['mcp_servers.flowx_runtime']
      const { tools } = await runtimeClient(mcp)
      const info = { pid: process.pid, threads, released, permissions: config.permissions,
        developerInstructions: config.developerInstructions, extraInput: p.input.slice(1),
        native: config.config['features.memories'], generate: config.config['memories.generate_memories'],
        use: config.config['memories.use_memories'],
        tools: tools.map(t => t.name), previous: history.filter(([role]) => role === 'user').map(([,text]) => text) }
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(info) } })
      complete('completed')
    } else if (text === 'inspect-image') {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(p.input.slice(1)) } })
      complete('completed')
    } else if (text === 'show-history') {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', text: JSON.stringify(history) } })
      complete('completed')
    } else if (text === 'generate image') {
      const image = { id: 'paint', type: 'imageGeneration', revisedPrompt: 'private-prompt', savedPath: '/private-path' }
      send('item/started', { startedAtMs: 12345, item: { ...image, status: 'in_progress', result: '' } })
      send('item/completed', { item: { ...image, status: 'completed', result: generated } })
      send('item/completed', { item: { ...image, id: 'ref', status: 'completed', fileId: 'private-file' } })
      send('item/completed', { item: { ...image, id: 'failed', status: 'failed', result: generated } })
      send('item/completed', { item: { id: 'message', type: 'agentMessage', phase: 'final_answer', text: '画好了。' } })
      send('turn/completed', { turn: { status: 'completed', id: session.turnId, items: [{ ...image, status: 'completed' }] } })
    } else if (text === 'view screenshot') {
      const path = config.cwd + '/截图.png'
      const image = { id: 'view', type: 'imageView', path }
      send('item/started', { item: image })
      send('item/completed', { item: image })
      send('item/completed', { item: { ...image, id: 'failed', status: 'failed' } })
      send('item/completed', { item: { id: 'command', type: 'commandExecution', command: path } })
      send('item/completed', { item: { id: 'message', type: 'agentMessage', text: path } })
      complete('completed')
    } else if (text === 'tool details') {
      const search = { id: 'search', type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_search' }
      send('item/started', { item: { ...search, arguments: { query: '天气', kind: 'plugin', token: 'private-input' } } })
      const page = { total: 1, items: [{ id: 'plugin:weather', description: 'private-result', credential: { key: 'private-key' } }] }
      send('item/completed', { item: { ...search, durationMs: 0, result: { content: [{ type: 'text', text: JSON.stringify(page) }] } } })
      const computer = { id: 'cua', type: 'mcpToolCall', server: 'cua_repl', tool: 'js' }
      send('item/started', { item: { ...computer, arguments: { title: '查看插件市场', code: 'private-code', timeout_ms: 5000 } } })
      send('item/completed', { item: { ...computer, durationMs: 1234, result: { _meta: { key: 'private-meta' }, content: [
        { type: 'image', mimeType: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
        { type: 'text', text: 'private-page' },
      ] } } })
      const marker = { id: 'browser-end', type: 'agentMessage', phase: 'commentary' }
      send('item/started', { item: marker })
      send('item/agentMessage/delta', { itemId: marker.id, delta: '::browser-' })
      send('item/agentMessage/delta', { itemId: marker.id, delta: 'complete{title="Checked plugin marketplace"}' })
      send('item/completed', { item: marker })
      send('item/completed', { item: { ...computer, id: 'next', status: 'failed',
        arguments: { title: '检查安装状态', code: 'private-code' }, error: { message: '拒绝访问 Bearer private-token' } } })
      send('item/completed', { item: { id: 'other', type: 'mcpToolCall', server: 'other', tool: 'flowx_search',
        arguments: { query: 'private-query' }, appContext: { actionName: '查询目录' },
        result: { content: [{ type: 'text', text: 'private-output' }], structuredContent: {
          rows: [{ name: '城市天气', apiKey: 'private-key' }], count: 1,
        } } } })
      send('turn/completed', { turn: { status: 'completed', id: session.turnId, items: [computer, marker] } })
    } else if (text === 'query tools') {
      await queryTools(config.config['mcp_servers.flowx_runtime'])
      send('item/completed', { item: { id: 'query', type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_read' } })
      complete('completed')
    } else if (text === 'manage workflow') {
      await manageWorkflow(config.config['mcp_servers.flowx_runtime'])
      complete('completed')
    } else if (text === 'review workflow') {
      assert.equal(config.approvalsReviewer, 'auto_review')
      assert.equal(config.config['mcp_servers.flowx_runtime'].tools.flowx_call.approval_mode, 'auto')
      send('mcpServer/elicitation/request', { ...mcpApproval, _meta: { ...mcpApproval._meta,
        tool_name: 'flowx_call', tool_params: { id: 'action:workflow.create', args: { id: 'approval-demo', graph: { nodes: [], edges: [] } } },
      } }, 'review')
    } else if (text === 'mcp approval') {
      send('mcpServer/elicitation/request', mcpApproval, 0)
    } else if (text === 'full' || text === 'restricted again') {
      const full = text === 'full'
      assert.equal(config.approvalsReviewer, full ? 'user' : 'auto_review')
      assert.equal(config.permissions, full ? ':danger-full-access' : ':workspace')
      complete('completed')
    } else if (text === 'full approvals') {
      assert.equal(config.permissions, ':danger-full-access')
      send('hook/completed', { run: { id: 'guard', eventName: 'preToolUse', source: 'sessionFlags',
        status: 'blocked', entries: [{ kind: 'feedback', text: 'private hook feedback' }] } })
      send('item/commandExecution/requestApproval', { command: 'echo ok' }, 'allowed')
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
    } else if (text === 'file changes' || text === 'reverted') {
      const edit = { type: 'fileChange', id: 'patch', status: 'completed',
        changes: [{ path: 'src/main.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] }
      send('item/completed', { item: edit })
      send('turn/diff/updated', { diff: 'diff --git a/temp b/temp\n@@ -0,0 +1 @@\n+temporary' })
      send('turn/diff/updated', { diff: text === 'reverted' ? '' : [
        'diff --git a/src/main.ts b/src/main.ts', '--- a/src/main.ts', '+++ b/src/main.ts',
        '@@ -134,5 +134,6 @@', ' one', ' two', ' three', '+const x = 42', ' four', ' five',
        '@@ -148,3 +149,2 @@', ' start', '-first', '-second', '+last',
        'diff --git a/old file.txt b/old file.txt', '--- a/old file.txt', '+++ /dev/null',
        '@@ -1 +0,0 @@', '-removed', '\\ No newline at end of file',
      ].join('\n') })
      send('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'done' } })
      send('turn/completed', { turn: { status: 'completed', id: session.turnId, items: [edit] } })
    } else if (text === 'activity headings') {
      send('item/completed', { item: { type: 'agentMessage', id: 'a', phase: 'commentary',
        text: '检查项目的线程设置 Bearer private-token' } })
      const cmd = { type: 'commandExecution', id: 'cmd', command: 'echo private-command' }
      send('item/started', { item: cmd })
      send('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'private-output' })
      send('item/completed', { item: { ...cmd, exitCode: 0 } })
      send('item/completed', { item: { ...cmd, id: 'read', commandActions: [{ type: 'read', path: '/private/config' }] } })
      send('item/reasoning/textDelta', { itemId: 'r', delta: '**private-content**' })
      for (const delta of ['**检查项', '目配置**\n\n正文']) {
        send('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta })
      }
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
  if (id === 'allowed') {
    assert.deepEqual(result, { decision: 'accept' })
    send('item/commandExecution/requestApproval', { command: "/bin/zsh -lc 'sudo rm -fr ./example'" }, 'blocked')
  }
  if (id === 'blocked') {
    assert.deepEqual(result, { decision: 'decline' })
    send('item/commandExecution/requestApproval', { command: 'echo ok', availableDecisions: ['acceptForSession', 'cancel'] }, 'no-once')
  }
  if (id === 'no-once') {
    assert.deepEqual(result, { decision: 'cancel' })
    send('item/fileChange/requestApproval', { itemId: 'edit', grantRoot: config.cwd }, 'edit')
  }
  if (id === 'edit') {
    assert.deepEqual(result, { decision: 'accept' })
    send('item/permissions/requestApproval', { permissions: { network: { enabled: true } } }, 'internet')
  }
  if (id === 'internet') {
    assert.deepEqual(result, { permissions: { network: { enabled: true } }, scope: 'turn' })
    send('mcpServer/elicitation/request', { ...mcpApproval, serverName: 'other' }, 'mcp-full')
  }
  if (id === 'mcp-full') {
    assert.deepEqual(result, { action: 'accept', content: {}, _meta: null })
    send('item/tool/requestUserInput', { questions: [{ id: 'q', question: 'Choose' }] }, 113)
  }
  if (id === 'review') {
    if (result.action === 'accept') {
      const { invoke } = await runtimeClient(config.config['mcp_servers.flowx_runtime'])
      const created = await invoke('flowx_call', { id: 'action:workflow.create', args: { id: 'approval-demo', graph: { nodes: [], edges: [] } } })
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
