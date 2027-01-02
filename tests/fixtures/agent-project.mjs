#!/usr/bin/env node
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const settings = process.argv[1] + '.json'
const home = process.env.CODEX_HOME
const memory = process.argv[process.argv.indexOf('memories') - 1] === '--enable'
const isolated = process.argv.includes('cli_auth_credentials_store="ephemeral"')
const file = isolated ? join(home, 'fixture.json') : settings
process.once('exit', () => writeFileSync(process.argv[1] + '.closed-' + process.pid, ''))
if (isolated) {
  assert.equal(process.cwd(), home)
  assert.ok(process.argv.includes('sqlite_home=' + JSON.stringify(home)))
  if (!memory) assert.equal(process.argv[process.argv.indexOf('memories') - 1], '--disable')
  for (const option of ['generate_memories=' + memory, 'use_memories=' + memory, 'disable_on_external_context=false']) {
    assert.ok(process.argv.includes('memories.' + option))
  }
  assert.equal(process.env.OPENAI_API_KEY, undefined)
  assert.equal(process.env.CODEX_SQLITE_HOME, undefined)
}
const model = (model, isDefault = false, hidden = false) => ({
  model, isDefault, hidden, defaultReasoningEffort: 'low',
  supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort })),
})
let loggedIn, waiting
const loaded = new Map()
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params: p, result } = JSON.parse(line)
  const flags = existsSync(settings) ? JSON.parse(readFileSync(settings)) : {}
  const state = isolated && existsSync(file) ? JSON.parse(readFileSync(file)) : { threads: [], archives: [] }
  const save = () => writeFileSync(file, JSON.stringify(state))
  const send = data => console.log(JSON.stringify(data))
  const reply = result => send({ id, result })
  const fail = message => send({ id, error: { message } })
  const thread = state.threads.find(t => t.id === p?.threadId)
  const project = state.project
  if (method?.startsWith('project/') || method?.startsWith('thread/') || method === 'turn/start') {
    assert.ok(isolated && loggedIn)
  }
  if (id === 'refresh') {
    assert.equal(result.accessToken, 'fixture-secret-refreshed')
    assert.equal(result.chatgptAccountId, 'workspace')
    state.refreshed = true
    save()
    send({ id: waiting, result: { account: { type: 'chatgpt' } } })
    continue
  }
  if (id === 'phone-request') {
    const active = state.threads.find(t => loaded.has(t.id))
    const turn = active.turns.at(-1)
    turn.decision = result.decision
    save()
    const params = { threadId: active.id, turnId: turn.id }
    send({ method: 'item/completed', params: { ...params, item: { type: 'agentMessage', id: 'a', text: 'done' } } })
    send({ method: 'turn/completed', params: { ...params, turn } })
    continue
  }
  switch (method) {
    case 'initialize': reply({ codexHome: flags.wrongHome ? '/other' : home }); break
    case 'initialized': break
    case 'config/read':
      assert.ok(isolated)
      reply({ config: { cli_auth_credentials_store: flags.fileAuth ? 'file' : 'ephemeral',
        sqlite_home: flags.wrongSqlite ? '/other' : home, features: { memories: memory && !flags.noMemory },
        memories: { use_memories: memory && !flags.noRead, generate_memories: memory && !flags.noWrite,
          disable_on_external_context: !!flags.denyExternal } } })
      break
    case 'getAuthStatus':
      assert.ok(!isolated && p.includeToken)
      reply(flags.loggedOut ? {} : { authMethod: flags.apiKey ? 'apikey' : 'chatgpt',
        authToken: p.refreshToken ? 'fixture-secret-refreshed' : 'fixture-secret' })
      break
    case 'accountSession/list':
      assert.equal(isolated, false)
      reply({ sessions: [{ isActive: false, selectedWorkspaceAccountId: 'wrong' },
        { isActive: true, selectedWorkspaceAccountId: 'workspace' }] })
      break
    case 'account/login/start':
      assert.ok(isolated)
      assert.deepEqual(p, flags.apiKey ? { type: 'apiKey', apiKey: 'fixture-secret' }
        : { type: 'chatgptAuthTokens', accessToken: 'fixture-secret', chatgptAccountId: 'workspace' })
      if (flags.loginError) { fail(JSON.stringify(p)); break }
      loggedIn = true
      state.home = home
      save()
      reply({ type: p.type })
      break
    case 'account/read':
      if (isolated) assert.ok(loggedIn)
      if (isolated && flags.refresh && !state.refreshed) {
        waiting = id
        send({ id: 'refresh', method: 'account/chatgptAuthTokens/refresh',
          params: { reason: 'unauthorized', previousAccountId: flags.refresh } })
      } else reply({ account: { type: 'chatgpt' } })
      break
    case 'model/list':
      reply(p.cursor
        ? { data: [model('gpt-6.10-mini'), model('gpt-6.10-astra'), model('gpt-7', false, true)] }
        : { data: [model('gpt-6.9', true)], nextCursor: 'page2' })
      break
    case 'project/create':
      assert.equal(p.name, 'personal')
      assert.equal(p.idempotencyKey, p.metadata.flowx)
      assert.equal(state.project, undefined)
      state.project = { ...p, id: 'native-project-' + process.pid, pid: process.pid }
      save()
      reply({ project: state.project })
      break
    case 'project/read':
      assert.equal(p.projectId, project.id)
      reply({ project })
      break
    case 'thread/list':
      assert.equal(p.projectId, project.id)
      assert.equal(p.archived, false)
      assert.equal(p.cwd, project.roots[0].path)
      assert.ok(p.includedThreadIds.length && p.includedThreadIds.length <= 100)
      // Include an unexpected thread to ensure a remote response cannot claim ownership.
      reply({ data: [...state.threads.filter(t => !t.archived && p.includedThreadIds.includes(t.id)),
        { ...state.threads[0], id: 'foreign' }] })
      break
    case 'thread/turns/list':
      assert.equal(p.limit, 1)
      assert.equal(p.itemsView, 'notLoaded')
      reply({ data: thread.turns.slice(-1) })
      break
    case 'thread/start':
    case 'thread/resume': {
      assert.equal(p.cwd, project.roots[0].path)
      assert.ok(!('sandbox' in p))
      if (p.ephemeral) {
        assert.equal(p.permissions, ':read-only')
        loaded.set('probe', p)
        reply({ thread: { id: 'probe', ephemeral: true }, activePermissionProfile: { id: p.permissions } })
        break
      }
      const full = p.permissions === ':danger-full-access'
      assert.equal(p.approvalsReviewer, full ? 'user' : 'auto_review')
      assert.equal(p.approvalPolicy, full ? 'never' : 'on-request')
      if (!full) {
        assert.equal(p.permissions, ':workspace')
        assert.equal(p.config['hooks.state'], undefined)
      }
      assert.equal(p.config['features.memories'], memory)
      assert.equal(p.config['memories.use_memories'], memory)
      assert.equal(p.config['memories.generate_memories'], memory)
      assert.equal(p.config['memories.disable_on_external_context'], false)
      let current
      if (method === 'thread/start') {
        assert.equal(p.ephemeral, false)
        assert.equal(p.projectId, project.id)
        current = 'thread-' + state.threads.length
        state.threads.push({ id: current, ephemeral: false, projectId: p.projectId, cwd: p.cwd,
          developerInstructions: p.developerInstructions,
          status: { type: 'idle' }, turns: [], history: [] })
        save()
      } else {
        assert.equal(p.excludeTurns, true)
        assert.equal(thread.memory, memory ? 'enabled' : 'disabled')
        assert.ok(!thread.archived)
        current = thread.id
      }
      assert.ok(!loaded.has(current))
      loaded.set(current, p)
      const result = state.threads.find(t => t.id === current)
      reply({ thread: flags.mismatch ? { ...result, projectId: 'other' } : result,
        model: p.model, cwd: p.cwd, activePermissionProfile: { id: p.permissions },
        approvalsReviewer: p.approvalsReviewer, approvalPolicy: p.approvalPolicy })
      break
    }
    case 'hooks/list': {
      const { config } = loaded.get(p.threadId)
      const { matcher, hooks: [handler] } = config['hooks.PreToolUse'][0]
      const trusted = config['hooks.state']?.guard?.trusted_hash === 'current'
      reply({ data: [{ hooks: [{ matcher, command: handler.command, eventName: 'preToolUse', source: 'sessionFlags',
        handlerType: 'command', key: 'guard', currentHash: 'current', enabled: true, async: false,
        trustStatus: trusted && !flags.modified ? 'trusted' : 'untrusted' }] }] })
      break
    }
    case 'thread/memoryMode/set':
      assert.equal(p.mode, memory ? 'enabled' : 'disabled')
      if (flags.rejectMode) { fail('memory mode rejected'); break }
      thread.memory = p.mode
      save()
      reply({})
      break
    case 'thread/inject_items':
      assert.equal(thread.turns.length, 0)
      thread.history = p.items.map(i => i.content[0].text)
      save()
      reply({})
      break
    case 'turn/start': {
      assert.equal(p.model, loaded.get(thread.id).model)
      assert.equal(thread.memory, memory ? 'enabled' : 'disabled')
      const messages = p.input.filter(item => item.type === 'text')
      assert.equal(messages.length, 2)
      thread.profile = JSON.parse(messages[1].text)
      const text = messages[0].text
      const turnId = 'turn-' + thread.turns.length
      const status = text === 'fail' ? 'failed' : 'completed'
      const turn = { id: turnId, status, model: p.model, effort: p.effort, text, pid: process.pid }
      thread.turns.push(turn)
      save()
      reply({ turn: { id: turnId } })
      const params = { threadId: thread.id, turnId }
      if (text === 'approve-on-phone') {
        send({ id: 'phone-request', method: 'item/commandExecution/requestApproval', params: { ...params,
          command: 'echo live', cwd: thread.cwd, availableDecisions: ['accept', 'acceptForSession', 'decline'] } })
        break
      }
      send({ method: 'item/completed', params: { ...params, item: {
        type: 'agentMessage', id: 'a', text: 'answer ' + text,
      } } })
      send({ method: 'turn/completed', params: { ...params, turn } })
      break
    }
    case 'thread/archive':
      assert.ok(!loaded.has(p.threadId))
      assert.equal(thread.status.type, 'idle')
      if (flags.failArchive) { fail('archive unavailable'); break }
      state.archives.push(thread.id)
      thread.archived = true
      save()
      reply({})
      break
    case 'thread/unsubscribe':
      assert.ok(loaded.delete(p.threadId))
      reply({ status: 'unsubscribed' })
      break
    default: assert.fail(method)
  }
}
