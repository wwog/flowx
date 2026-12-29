import type { Context } from '@flowx/kernel'
import {
  checkEditorWorkflow, checkWorkflow, commitGraphSave, externalTriggerIds, foldRun, nodeCatalog, planGraphSave, setWorkflowTriggers, takeReadyWorkflows, toRunView,
  type DefinitionRecord, type DefinitionSummary, type JournalEvent, type RunStatus, type RunSummary,
} from '@flowx/runtime'
import { FlowxError, parseWorkflowCanvas, type GraphRunTarget, type WorkflowGraphEdge, type WorkflowGraphNode } from '@flowx/sdk'
import { objectBody, HttpError, HttpResult, eventStream, type FlowxRequest } from '@flowx/server'
import { exportDirectory } from '@flowx/server/export'
import { canvasOnly, saveExport } from './transfer.ts'
import { registerTerminals, terminalPrompts } from './terminal.ts'
import { storageUsage } from './storage.ts'

function fail(error: unknown): never {
  if (error instanceof HttpError) throw error
  if (error instanceof FlowxError) {
    const status = ['DEFINITION_NOT_FOUND', 'RUN_NOT_FOUND', 'WAIT_NOT_FOUND'].includes(error.code) ? 404
      : ['INVALID_STATE', 'WAIT_ALREADY_RESOLVED'].includes(error.code) ? 409 : 400
    throw new HttpError(status, error.code, error.message)
  }
  throw error
}

function pageNumber(query: URLSearchParams, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = query.get(name)
  if (raw === null) return fallback
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > max) {
    throw new HttpError(400, 'BAD_REQUEST', `${name} must be an integer between 1 and ${max}`)
  }
  return Number(raw)
}

function triggerKind({ trigger }: RunSummary): string {
  if (!trigger || typeof trigger !== 'object') return 'manual'
  if ('plugin' in trigger && trigger.plugin === 'trigger-webhook') return 'webhook'
  if ('type' in trigger && typeof trigger.type === 'string') return trigger.type
  return 'other'
}

export function apply(ctx: Context, config: unknown): void {
  const workflows = ctx.workflows
  const definitions = ctx.definitions
  registerTerminals(ctx)
  const count = () => definitions.catalog?.('', 0).total ?? definitions.list().length
  let total: number | undefined
  const status = () => ({ workflows: total ??= count(), ...workflows.activity() })
  const broadcast = eventStream(ctx, '/api/status/events', status)
  ctx.on('flowx/definitions-changed', () => {
    if (workflows.activity().running) ctx.emit('flowx/client-invalidate', 'running-workflows')
    if (total === undefined) return
    total = count()
    broadcast('status', status())
  })
  ctx.on('flowx/activity-changed', () => {
    if (total !== undefined) broadcast('status', status())
  })
  const send = eventStream(ctx, '/api/events', () => ({ now: new Date().toISOString() }))
  const workflowsChanged = () => send('workflows-changed')
  ctx.on('flowx/definitions-changed', workflowsChanged)
  ctx.on('flowx/triggers-enabled', workflowsChanged)
  ctx.on('flowx/triggers-disabled', workflowsChanged)
  ctx.on('flowx/nodes-changed', () => send('nodes-changed'))
  ctx.on('flowx/bindings-changed', () => send('nodes-changed'))
  ctx.on('flowx/client-invalidate', key => {
    // Device identities are only available through the desktop-authorized read.
    if (key === 'device-link') broadcast('device-link')
  })
  ctx.on('flowx/run-event', ({ runId, event }: { runId: string; event: JournalEvent }) => {
    const { seq, ts, type, data } = event
    send('run-event', { runId, seq, ts, type, callIndex: data.callIndex, node: data.node })
  })

  const add = (
    method: string,
    path: string,
    handler: (request: FlowxRequest) => unknown | Promise<unknown>,
  ): void => {
    ctx.server.route(method, path, async (request) => {
      try {
        return await handler(request)
      } catch (error) {
        fail(error)
      }
    })
  }

  const { dataDir } = config as { dataDir: string }
  let scan: ReturnType<typeof storageUsage> | undefined
  add('GET', '/api/storage/usage', () =>
    scan ??= storageUsage(dataDir, definitions.list()).finally(() => { scan = undefined }))

  add('GET', '/api/status/runs', () => {
    const titles = new Map(definitions.list().map(item => [item.id, item.title]))
    return { runs: workflows.running().map(run => ({ ...run, title: titles.get(run.definitionId) || run.definitionId })) }
  })

  add('GET', '/api/definitions', () => ({ definitions: definitions.list() }))

  const loadWorkflow = (record: DefinitionSummary | DefinitionRecord) =>
    definitions.load('artifact' in record ? record : definitions.get(record.id, record.revision)!)

  const workflowView = (record: DefinitionSummary | DefinitionRecord, definition = loadWorkflow(record)) => {
    return {
      id: record.id,
      title: record.title ?? definition.title ?? record.id,
      description: record.description ?? definition.description ?? '',
      revision: record.revision,
      createdAt: record.createdAt,
      triggers: definition.triggers,
      graph: definition.graph,
    }
  }

  // Current trigger settings are independent of the revision pinned to a run.
  const editorState = () => ({ external: externalTriggerIds(ctx), pauses: definitions.triggerPauses() })
  const editorView = (record: DefinitionSummary | DefinitionRecord, { external, pauses } = editorState()) => {
    const definition = loadWorkflow(record)
    return {
      ...workflowView(record, definition),
      ...checkEditorWorkflow(ctx, definition, { external, pause: pauses.get(record.id) }),
      hasExternalTrigger: external.has(record.id),
      triggersEnabled: definitions.triggersEnabled(record.id),
    }
  }

  // Reading the catalog must not claim a reminder on behalf of a hidden editor or API consumer.
  function pendingReminders(items: { id: string; needsManualEnable: boolean }[], { pauses }: ReturnType<typeof editorState>) {
    const pendingEnable = items.filter(({ id, needsManualEnable }) =>
      needsManualEnable && !pauses.get(id)?.reminded).map(item => item.id)
    return pendingEnable.length ? { pendingEnable } : {}
  }

  add('GET', '/api/workflows', request => {
    const checksOnly = request.query.get('checks') === '1'
    const state = editorState()
    const items = definitions.list().map(record => {
      const workflow = editorView(record, state)
      if (!checksOnly) return workflow
      const { id, revision, check, triggersEnabled, needsManualEnable } = workflow
      return { id, revision, check, triggersEnabled, needsManualEnable }
    })
    return { workflows: items, ...pendingReminders(items, state) }
  })

  add('POST', '/api/workflows/enable-reminders', request => {
    const { ids } = objectBody(request.body)
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) {
      throw new HttpError(400, 'BAD_REQUEST', 'ids must be an array of workflow IDs')
    }
    return { workflowsToEnable: takeReadyWorkflows(ctx, { ids: new Set(ids) }) }
  })

  const currentWorkflow = (request: FlowxRequest) => requireWorkflow(request.params.id, request.headers['if-match'])

  function requireWorkflow(id: string, match?: string) {
    const record = definitions.get(id)
    if (!record && match !== undefined) throw new HttpError(412, 'DEFINITION_NOT_FOUND', '工作流已删除，请刷新页面')
    if (!record) throw new HttpError(404, 'DEFINITION_NOT_FOUND', `workflow "${id}" was not found`)
    if (match !== undefined && match !== '*' && match !== JSON.stringify(record.revision)) {
      throw new HttpError(412, 'REVISION_CHANGED', '工作流版本已变化，请刷新后核对最新画布')
    }
    return record
  }

  add('GET', '/api/workflows/:id', (request) => ({ workflow: editorView(currentWorkflow(request)) }))

  function exportSpec(record: DefinitionRecord) {
    const { id, title, description } = record
    const { graph } = definitions.load(record)
    const installer = ctx.get<{ exportForNodes(types: string[]): unknown[] }>('pluginInstaller')
    const plugins = installer?.exportForNodes(graph.nodes.map(node => node.type))
    return { id, title, description, graph, ...(plugins?.length && { plugins }) }
  }

  add('GET', '/api/workflows/:id/export', (request) => {
    const record = currentWorkflow(request)
    const { id } = record
    const filename = id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)
    return HttpResult.json(exportSpec(record), {
      headers: {
        'content-disposition': `attachment; filename="${filename}.flowx.json"`,
        'cache-control': 'no-store',
      },
    })
  })

  add('POST', '/api/workflows/:id/export', request => {
    const directory = exportDirectory(request)
    const record = currentWorkflow(request)
    return saveExport(directory, record.sourcePath, exportSpec(record))
  })

  add('POST', '/api/workflows/preview', request => {
    const definition = parseWorkflowCanvas(canvasOnly(request.body))
    return { check: checkWorkflow(ctx.nodes, definition) }
  })

  add('POST', '/api/workflows/import', (request) => {
    const record = definitions.importGraph(canvasOnly(request.body))
    return { ok: true, workflow: editorView(record) }
  })

  add('POST', '/api/workflows/:id/clone', (request) => {
    const copy = definitions.cloneGraph(currentWorkflow(request).id)
    return { ok: true, workflow: editorView(copy) }
  })

  add('DELETE', '/api/workflows/:id', (request) => {
    definitions.deleteGraph(currentWorkflow(request).id)
    return { ok: true }
  })

  add('PUT', '/api/workflows/:id/title', (request) => {
    const { title } = objectBody(request.body)
    if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'BAD_REQUEST', 'title is required')
    definitions.setDisplayTitle(request.params.id ?? '', title.trim())
    workflowsChanged()
    return { ok: true, title: title.trim() }
  })

  add('PUT', '/api/workflows/:id/triggers', (request) => {
    const { id } = currentWorkflow(request)
    const { enabled, expectedEnabled, expectedAutoPaused } = objectBody(request.body)
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'BAD_REQUEST', 'enabled must be a boolean')
    if (expectedEnabled !== undefined && typeof expectedEnabled !== 'boolean') {
      throw new HttpError(400, 'BAD_REQUEST', 'expectedEnabled must be a boolean')
    }
    if (expectedAutoPaused !== undefined && typeof expectedAutoPaused !== 'boolean') {
      throw new HttpError(400, 'BAD_REQUEST', 'expectedAutoPaused must be a boolean')
    }
    // Another window can keep the workflow disabled without changing the switch or revision.
    if ((expectedEnabled !== undefined && expectedEnabled !== definitions.triggersEnabled(id)) ||
        (expectedAutoPaused !== undefined && expectedAutoPaused !== definitions.triggerPauses().has(id))) {
      throw new HttpError(409, 'TRIGGERS_CHANGED', '自动触发状态已变化，请核对最新状态')
    }
    setWorkflowTriggers(ctx, id, enabled)
    return { ok: true, enabled }
  })

  // Save the canvas and register its immutable graph revision.
  add('PUT', '/api/workflows/:id/graph', async (request) => {
    const id = request.params.id ?? ''
    const body = objectBody(request.body)
    const match = request.headers['if-match']
    if (match !== undefined) requireWorkflow(id, match)
    if (body.id !== undefined && body.id !== id) {
      throw new HttpError(400, 'BAD_REQUEST', 'body id does not match the URL id')
    }
    if (!Array.isArray(body.nodes) || !Array.isArray(body.edges)) {
      throw new HttpError(400, 'BAD_REQUEST', 'nodes and edges arrays are required')
    }
    if (body.title !== undefined && typeof body.title !== 'string') {
      throw new HttpError(400, 'BAD_REQUEST', 'title must be a string')
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      throw new HttpError(400, 'BAD_REQUEST', 'description must be a string')
    }
    const spec = {
      id,
      title: body.title as string | undefined,
      description: body.description as string | undefined,
      nodes: body.nodes as WorkflowGraphNode[],
      edges: body.edges as WorkflowGraphEdge[],
    }
    const plan = await planGraphSave(ctx, spec)
    // Planning can yield while another editor saves or deletes this workflow.
    if (match !== undefined) requireWorkflow(id, match)
    if ((plan.disableTriggers || plan.stop.length) && body.confirmStop !== true) {
      throw new HttpError(409, plan.disableTriggers ? 'TRIGGERS_ENABLED' : 'RUN_ACTIVE',
        'Saving these node edits requires confirmation to stop the workflow')
    }
    const record = await commitGraphSave(ctx, spec, plan)
    const state = editorState()
    const workflow = editorView(record, state)
    return { ok: true, workflow, ...pendingReminders([workflow], state) }
  })

  // Metadata for the visual editor's node palette.
  add('GET', '/api/nodes', () => nodeCatalog(ctx.nodes))

  add('GET', '/api/triggers', () => {
    const triggers = ctx.get<{ list(): unknown[] }>('triggers')
    return { triggers: triggers?.list() ?? [] }
  })

  add('POST', '/api/runs', async (request) => {
    const body = objectBody(request.body)
    if (typeof body.definitionId !== 'string' || body.definitionId.length === 0) {
      throw new HttpError(400, 'BAD_REQUEST', 'definitionId is required')
    }
    if (body.revision !== undefined) {
      if (typeof body.revision !== 'string') throw new HttpError(400, 'BAD_REQUEST', 'revision must be a string')
      requireWorkflow(body.definitionId, `"${body.revision}"`)
    }
    return workflows.start(body.definitionId, body.input, {
      trigger: { type: 'manual', source: 'http' },
      target: body.target as GraphRunTarget | undefined,
    })
  })

  add('GET', '/api/runs', async ({ query }) => {
    const status = query.get('status') as RunStatus | null
    const definitionId = query.get('definitionId') ?? undefined
    const trigger = query.get('trigger')
    const search = query.get('q')?.trim().toLowerCase()
    const paged = query.has('page') || query.has('pageSize')
    const page = pageNumber(query, 'page', 1)
    const pageSize = pageNumber(query, 'pageSize', 10, 100)
    const withOverview = query.get('overview') === '1' && definitionId && !status
    const filter = { definitionId, status: status ?? undefined }
    const unfinished = withOverview && workflows.unfinished()
    // The editor polls the current instance. History without overview keeps all pinned revisions.
    const history = paged ? await workflows.listSummaries(filter) : await workflows.list(filter)
    const instance = withOverview ? definitions.instanceId(definitionId!) : undefined
    const all = withOverview ? history.filter(run => run.workflowInstanceId === instance) : history
    const matches = all.filter((run) =>
      (!trigger || triggerKind(run) === trigger) &&
      (!search || run.runId.toLowerCase().includes(search)))
    const offset = (page - 1) * pageSize
    const result = paged
      ? { runs: matches.slice(offset, offset + pageSize), total: matches.length, page, pageSize }
      : { runs: matches }
    if (!unfinished) return result

    // Keep live runs visible even when newer, completed runs fill the first page.
    const active = new Map<string, string>()
    const interrupted = new Map<string, number>()
    const activeRuns = all.filter(run => run.status === 'running' || run.status === 'waiting' || run.status === 'retry_wait')
    unfinished.sort((a, b) => (b.changedAt ?? '').localeCompare(a.changedAt ?? '') || a.runId.localeCompare(b.runId))
    const instances = new Map<string, string | undefined>()
    for (const run of unfinished) {
      if (!instances.has(run.definitionId)) instances.set(run.definitionId, definitions.instanceId(run.definitionId))
      if (run.workflowInstanceId !== instances.get(run.definitionId)) continue
      if (run.status === 'interrupted') {
        interrupted.set(run.definitionId, (interrupted.get(run.definitionId) ?? 0) + 1)
      } else if (run.status === 'running' || !active.has(run.definitionId)) {
        active.set(run.definitionId, run.status)
      }
    }
    const times = ctx.get<{ nextRuns(): Map<string, string> }>('schedule')?.nextRuns()
    const pauses = definitions.triggerPauses()
    const overview = definitions.list().map(({ id, revision, title }) => {
      const autoPaused = pauses.has(id)
      const triggersEnabled = !autoPaused && definitions.triggersEnabled(id)
      return {
        id, revision, title: title || id, triggersEnabled, ...(autoPaused && { autoPaused }), status: active.get(id) ?? null,
        interrupted: interrupted.get(id) ?? 0,
        nextRunAt: triggersEnabled ? times?.get(id) ?? null : null,
      }
    })
    return paged ? { ...result, overview, activeRuns } : { ...result, overview }
  })

  add('GET', '/api/runs/:runId', async (request) => {
    const runId = request.params.runId ?? ''
    // One snapshot keeps status, output and terminal prompts on the same journal sequence.
    const events = await workflows.getEvents(runId)
    if (!events.length) throw new HttpError(404, 'RUN_NOT_FOUND', `run "${runId}" was not found`)
    const run = toRunView(foldRun(runId, events), ctx.nodes)
    // History/canvas clients need the graph snapshot the run actually used,
    // not whatever definition is current now.  Revisions are immutable, so
    // look the recorded revision up directly.
    let workflow: ReturnType<typeof workflowView> | null = null
    const record = definitions.get(run.definitionId, run.revision)
    if (record) {
      try {
        workflow = workflowView(record)
      } catch {
        workflow = null
      }
    }
    return { run: { ...run, terminalPrompts: terminalPrompts(events) }, events, workflow }
  })

  add('POST', '/api/runs/:runId/cancel', async (request) => {
    const body = request.body === undefined ? {} : objectBody(request.body)
    const reason = typeof body.reason === 'string' ? body.reason : undefined
    await workflows.cancel(request.params.runId ?? '', reason)
    return { ok: true }
  })

  add('POST', '/api/runs/:runId/retry', async (request) => {
    const { callIndex, attempt } = objectBody(request.body)
    if (typeof callIndex !== 'number' || !Number.isSafeInteger(callIndex) || callIndex < 1 ||
        typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1) {
      throw new HttpError(400, 'BAD_REQUEST', 'callIndex and attempt must be positive integers')
    }
    await workflows.retry(request.params.runId ?? '', { callIndex, attempt })
    return { ok: true }
  })

  add('POST', '/api/runs/:runId/confirm', async (request) => {
    const body = objectBody(request.body)
    if (typeof body.callIndex !== 'number' || typeof body.attempt !== 'number' || !('output' in body)) {
      throw new HttpError(400, 'BAD_REQUEST', 'callIndex, attempt and verified output are required')
    }
    await workflows.confirm(request.params.runId ?? '', body.callIndex, body.attempt, body.output)
    return { ok: true }
  })

  add('GET', '/api/waits', async (request) => {
    const onlyOpen = request.query.get('onlyOpen') === '1'
    const runId = request.query.get('runId') ?? undefined
    return {
      waits: await workflows.listWaits({ onlyOpen, runId }),
    }
  })

  add('GET', '/api/waits/:waitId', async (request) => {
    const wait = await workflows.getWait(request.params.waitId ?? '')
    if (!wait) {
      throw new HttpError(404, 'WAIT_NOT_FOUND', `wait "${request.params.waitId}" was not found`)
    }
    return { wait }
  })

  add('POST', '/api/waits/:waitId/resume', async (request) => {
    const body = objectBody(request.body)
    if (!('payload' in body)) {
      throw new HttpError(400, 'BAD_REQUEST', 'payload is required')
    }
    return workflows.resume(request.params.waitId ?? '', body.payload)
  })
}

export const inject = ['server', 'workflows', 'definitions']
