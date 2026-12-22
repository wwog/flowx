import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTempDir, writeConfirmation } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('trigger-webhook: public start/resume routes, secret check, triggers registry and API', async (t) => {
  const envName = 'FLOWX_TEST_WEBHOOK_SECRET'
  const secret = 'webhook-test-secret'
  process.env[envName] = secret
  t.after(() => {
    delete process.env[envName]
  })

  const workflowDir = makeTempDir('webhook-')
  writeConfirmation(workflowDir)
  const th = await startExampleHost({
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
  t.after(async () => {
    await th.host.stop()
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
  assert.equal((await post('/hooks/confirm-start', {})).status, 401)
  assert.equal((await post('/hooks/confirm-start', {}, 'wrong-secret')).status, 401)
  const denied = await post('/hooks/confirm-start', {})
  assert.equal(denied.status, 401)
  assert.equal(((await denied.json()) as { error: { code: string } }).error.code, 'UNAUTHORIZED')

  // Fixed input is merged with the JSON body (body wins), and the trigger
  // source is recorded in run/created.trigger.
  const started = await post('/hooks/confirm-start', { question: 'from body' }, secret)
  assert.equal(started.status, 202)
  const startedBody = (await started.json()) as { ok: boolean; runId: string }
  assert.equal(startedBody.ok, true)
  assert.match(startedBody.runId, /^[0-9a-f-]{36}$/)
  await th.host.ctx.workflows.waitForIdle()
  const waiting = await th.host.ctx.workflows.get(startedBody.runId)
  assert.equal(waiting?.status, 'waiting')
  assert.equal((waiting?.wait?.payload as { question: string }).question, 'from body')
  const events = await th.host.ctx.workflows.getEvents(startedBody.runId)
  assert.deepEqual(events[0]?.data.trigger, { plugin: 'trigger-webhook', hook: 'confirm-start' })

  // Without a body field, the hook's fixed input is used.
  const startedDefault = await post('/hooks/confirm-start', {}, secret)
  assert.equal(startedDefault.status, 202)
  const runIdDefault = ((await startedDefault.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const waitingDefault = await th.host.ctx.workflows.get(runIdDefault)
  assert.equal((waitingDefault?.wait?.payload as { question: string }).question, 'from hook input')

  const workflow = await (await th.url('/api/workflows/confirmation')).json() as {
    workflow: { hasExternalTrigger: boolean }
  }
  assert.equal(workflow.workflow.hasExternalTrigger, true)
  th.host.ctx.definitions.setTriggersEnabled('confirmation', false)
  assert.equal((await post('/hooks/confirm-start', {}, secret)).status, 409)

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
  await th.host.ctx.workflows.waitForIdle()
  const completed = await th.host.ctx.workflows.get(runIdDefault)
  assert.equal(completed?.status, 'completed')
  assert.equal(completed?.output, true)

  // Resume validation errors map to HTTP statuses, not a 500.
  const unknownWait = await post(
    '/hooks/confirm-resume',
    { waitId: 'no-such-wait', payload: true },
    secret,
  )
  assert.equal(unknownWait.status, 404)
  const missingWaitId = await post('/hooks/confirm-resume', {}, secret)
  assert.equal(missingWaitId.status, 400)

  // Descriptors are visible through the optional triggers service/API.
  const triggersResponse = await th.url('/api/triggers')
  assert.equal(triggersResponse.status, 200)
  const payload = (await triggersResponse.json()) as { triggers: Array<Record<string, unknown>> }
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
  const guard = th.host.ctx.plugin({
    name: 'test-access-check',
    inject: ['server'],
    apply(ctx) {
      ctx.server.addAccessCheck(request => request.headers['x-test'] === 'allow')
    },
  })
  assert.equal((await th.url('/api/definitions')).status, 401)
  assert.equal((await th.url('/api/definitions', { headers: { 'x-test': 'allow' } })).status, 200)
  assert.equal((await post('/hooks/confirm-start', {}, secret)).status, 409)
  guard.dispose()
  assert.equal((await th.url('/api/definitions')).status, 200)
})

test('trigger-webhook: rejects invalid hook config before listening', async (t) => {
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
