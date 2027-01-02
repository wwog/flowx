import test from 'node:test'
import assert from 'node:assert/strict'
import { expectFields } from './assertions.ts'
import { makeTempDir, writeConfirmation } from './helpers.ts'
import { expectJson, expectStatus, hostFor, startExampleHost } from './host-helpers.ts'

test('trigger disposal uses the original registration key even if the plugin reuses its descriptor', async t => {
  const host = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-triggers'] })
  const descriptor = { name: 'start' }
  const owner = host.ctx.plugin({ name: 'owner', apply(ctx) { ctx.triggers!.register(descriptor) } })
  descriptor.name = 'next'
  assert.equal(host.ctx.triggers!.get('start')?.name, 'start')
  owner.dispose()
  assert.deepEqual(host.ctx.triggers!.list(), [])
})

test('trigger-webhook: public start/resume routes, secret check, triggers registry and API', async (t) => {
  const envName = 'FLOWX_TEST_WEBHOOK_SECRET'
  const secret = 'webhook-test-secret'
  process.env[envName] = secret
  t.after(() => {
    delete process.env[envName]
  })

  const workflowDir = makeTempDir('webhook-')
  writeConfirmation(workflowDir)
  const th = await hostFor(t, {
    workflowDir,
    plugins: {
      'trigger-webhook': {
        hooks: [
          {
            id: 'confirm-start',
            path: '/hooks/confirm-start',
            action: 'start',
            definitionId: 'confirmation',
            title: 'Start confirm demo',
            secretEnv: envName,
            input: { question: 'from hook input' },
          },
          {
            id: 'confirm-resume',
            path: '/hooks/confirm-resume',
            action: 'resume',
            secretEnv: envName,
          },
        ],
      },
    },
  })

  const post = (path: string, body: unknown, secretHeader?: string) =>
    fetch(`${th.base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(secretHeader === undefined ? {} : { 'x-flowx-secret': secretHeader }),
      },
      body: JSON.stringify(body),
    })

  // Webhooks still require their own configured secret.
  await expectStatus(post('/hooks/confirm-start', {}), 401)
  await expectStatus(post('/hooks/confirm-start', {}, 'wrong-secret'), 401)
  assert.equal(((await expectJson(post('/hooks/confirm-start', {}), 401)) as { error: { code: string } }).error.code, 'UNAUTHORIZED')

  // Fixed input is merged with the JSON body (body wins), and the trigger
  // source is recorded in run/created.trigger.
  const startedBody = (await expectJson(post('/hooks/confirm-start', { question: 'from body' }, secret), 202)) as { ok: boolean; runId: string }
  assert.equal(startedBody.ok, true)
  assert.match(startedBody.runId, /^[0-9a-f-]{36}$/)
  await th.ctx.workflows.waitForIdle()
  const waiting = await th.ctx.workflows.get(startedBody.runId)
  assert.equal(waiting?.status, 'waiting')
  assert.equal((waiting?.wait?.payload as { question: string }).question, 'from body')
  const events = await th.ctx.workflows.getEvents(startedBody.runId)
  assert.deepEqual(events[0]?.data.trigger, { plugin: 'trigger-webhook', hook: 'confirm-start' })

  // Without a body field, the hook's fixed input is used.
  const runIdDefault = ((await expectJson(post('/hooks/confirm-start', {}, secret), 202)) as { runId: string }).runId
  await th.ctx.workflows.waitForIdle()
  const waitingDefault = await th.ctx.workflows.get(runIdDefault)
  assert.equal((waitingDefault?.wait?.payload as { question: string }).question, 'from hook input')

  const workflow = await th.json('/api/workflows/confirmation') as {
    workflow: { hasExternalTrigger: boolean }
  }
  assert.equal(workflow.workflow.hasExternalTrigger, true)
  th.ctx.definitions.setTriggersEnabled('confirmation', false)
  await expectStatus(post('/hooks/confirm-start', {}, secret), 409)

  // A resume hook resolves a wait by waitId.
  const waitId = waitingDefault!.wait!.waitId
  const resumed = await post(
    '/hooks/confirm-resume',
    { waitId, payload: true },
    secret,
  )
  assert.equal(resumed.status, 202)
  const resumedBody = (await resumed.json()) as { runId: string }
  assert.equal(resumedBody.runId, runIdDefault)
  await th.ctx.workflows.waitForIdle()
  const completed = await th.ctx.workflows.get(runIdDefault)
  assert.equal(completed?.status, 'completed')
  assert.equal(completed?.output, true)

  // Resume validation errors map to HTTP statuses, not a 500.
  const unknownWait = await post(
    '/hooks/confirm-resume',
    { waitId: 'no-such-wait', payload: true },
    secret,
  )
  assert.equal(unknownWait.status, 404)
  await expectStatus(post('/hooks/confirm-resume', {}, secret), 400)

  // Descriptors are visible through the optional triggers service/API.
  const payload = (await th.json('/api/triggers')) as { triggers: Array<Record<string, unknown>> }
  assert.deepEqual(payload.triggers.map((item) => item.name).sort(), [
    'webhook.confirm-resume',
    'webhook.confirm-start',
  ])
  const startTrigger = payload.triggers.find((item) => item.name === 'webhook.confirm-start')!
  assert.equal(startTrigger.plugin, 'trigger-webhook')
  assert.deepEqual(startTrigger.config, {
    path: '/hooks/confirm-start',
    action: 'start',
    definitionId: 'confirmation',
    hasSecret: true,
  })

  // A plugin can restrict ordinary routes without changing webhook validation.
  const guard = th.ctx.plugin({
    name: 'test-access-check',
    inject: ['server'],
    apply(ctx) {
      ctx.server.addAccessCheck(request => request.headers['x-test'] === 'allow')
    },
  })
  await expectStatus(th.url('/api/definitions'), 401)
  await expectStatus(th.url('/api/definitions', { headers: { 'x-test': 'allow' } }), 200)
  await expectStatus(post('/hooks/confirm-start', {}, secret), 409)
  guard.dispose()
  await expectStatus(th.url('/api/definitions'), 200)
})

test('trigger-webhook: rejects invalid hook config before listening', async () => {
  await assert.rejects(
    startExampleHost({
      plugins: {
        'trigger-webhook': {
          hooks: [{ id: 'bad', action: 'start' }],
        },
      },
    }),
    /needs definitionId/,
  )
})

test('canvas plugin triggers publish their schema, validate bindings and obey the automatic switch', async t => {
  const host = await startExampleHost()
  const { url } = host
  t.after(() => host.stop())
  const { ctx } = host
  let valid = true
  const plugin = ctx.plugin({ name: 'fixture-inbox', inject: ['nodes'], apply(scope) {
    const { z } = scope.nodes
    scope.nodes.register({
      name: 'trigger.inbox', title: '收件', effect: 'pure',
      input: z.object({ folder: z.string().min(1) }), output: z.object({}),
      checkConfig: () => valid ? undefined : '文件夹已移除',
      execute() { throw new Error('an entry point is never executed as a step') },
    })
  } })
  const catalog = await (await url('/api/nodes')).json()
  const trigger = catalog.triggers.find((item: { type: string }) => item.type === 'trigger.inbox')
  assert.deepEqual(trigger.configSchema.required, ['folder'])
  expectFields(trigger, { plugin: 'fixture-inbox', builtin: false })
  assert.equal(catalog.nodes.some((node: { name: string }) => node.name === trigger.type), false)
  const save = (folder: string, linked = true) => url('/api/workflows/inbox/graph', { method: 'PUT', body: {
    nodes: [{ id: 'mail', type: trigger.type, config: { folder } },
      { id: 'ask', type: 'human.confirm', config: { question: '继续？' } }],
    edges: linked ? [{ id: 'start', from: 'mail', to: 'ask' }] : [],
  } })
  const enable = () => url('/api/workflows/inbox/triggers', { method: 'PUT', body: { enabled: true } })
  const invalid = (await (await save('')).json()).workflow
  assert.equal(invalid.triggersEnabled, false)
  assert.equal(invalid.check.issues[0].nodeId, 'mail')
  await expectStatus(enable(), 400)
  const detached = (await (await save('inbox', false)).json()).workflow
  assert.ok(detached.check.issues.some((issue: { nodeId: string; kind: string }) =>
    issue.nodeId === 'mail' && issue.kind === 'graph'))
  await expectStatus(enable(), 400)
  const manual = await ctx.workflows.start('inbox', {}, { trigger: { type: 'manual' } })
  await ctx.workflows.cancel(manual.runId)
  await expectStatus(save('inbox'), 200)
  const start = () => ctx.workflows.start('inbox', {}, { trigger: { type: 'inbox', triggerId: 'mail' } })
  await assert.rejects(start(), /disabled/)
  await expectStatus(enable(), 200)
  await assert.rejects(ctx.workflows.start('inbox', {}, { trigger: { type: 'inbox', triggerId: 'old' } }), /入口/)
  valid = false
  await assert.rejects(start(), /文件夹已移除/)
  valid = true
  const { runId } = await start()
  await ctx.workflows.waitForIdle(new Set([runId]))
  assert.equal((await ctx.workflows.get(runId))?.status, 'waiting')
  await ctx.workflows.cancel(runId)
  plugin.dispose()
  const { workflow } = await (await url('/api/workflows/inbox')).json()
  assert.equal(workflow.check.issues[0].kind, 'plugin')
})
