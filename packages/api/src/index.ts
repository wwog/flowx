import type { Context } from '@flowx/kernel'
import { canonicalJson, type RunStatus, type RunSummary } from '@flowx/runtime'
import { FlowxError, parseWorkflowCanvas, type GraphWorkflowSpec, type WorkflowGraphEdge, type WorkflowGraphNode } from '@flowx/sdk'
import { HttpError, HttpResult, openSse, type FlowxRequest, type ServerService, type SseStream } from '@flowx/server'

function fail(error: unknown): never {
  if (error instanceof HttpError) throw error
  if (error instanceof FlowxError) {
    const notFound = new Set(['DEFINITION_NOT_FOUND', 'RUN_NOT_FOUND', 'WAIT_NOT_FOUND'])
    const conflict = new Set(['INVALID_STATE', 'WAIT_ALREADY_RESOLVED'])
    const status = notFound.has(error.code) ? 404 : conflict.has(error.code) ? 409 : 400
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

function objectBody(request: FlowxRequest, required = true): Record<string, unknown> {
  const body = request.body
  if (body === undefined && !required) return {}
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'BAD_REQUEST', 'request body must be a JSON object')
  }
  return body as Record<string, unknown>
}

function hasNodeEdits(previous: WorkflowGraphNode[], nodes: WorkflowGraphNode[]): boolean {
  const byId = new Map(previous.map(node => [node.id, node]))
  return nodes.some(node => {
    const old = byId.get(node.id)
    return !old || old.type !== node.type || canonicalJson(old.config ?? {}) !== canonicalJson(node.config ?? {})
  })
}

export function apply(ctx: Context): void {
  const server: ServerService = ctx.server
  const workflows = ctx.workflows
  const definitions = ctx.definitions
  const activeStreams = new Set<SseStream>()
  ctx.on('flowx/nodes-changed', () => {
    for (const stream of activeStreams) stream.send('nodes-changed', {})
  })
  ctx.effect(() => () => {
    for (const stream of activeStreams) stream.close()
    activeStreams.clear()
  })

  const add = (
    method: string,
    path: string,
    handler: (request: FlowxRequest) => unknown | Promise<unknown>,
  ): void => {
    server.route(method, path, async (request) => {
      try {
        return await handler(request)
      } catch (error) {
        fail(error)
      }
    })
  }

  add('GET', '/api/definitions', () => ({ definitions: definitions.list() }))

  const workflowView = (record: ReturnType<typeof definitions.list>[number]) => {
    const definition = definitions.load(definitions.get(record.id, record.revision)!)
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
  const editorView = (record: ReturnType<typeof definitions.list>[number]) => {
    const workflow = workflowView(record)
    const registry = ctx.get<{ list(): { config?: unknown }[] }>('triggers')
    const hasExternalTrigger = registry?.list().some(({ config }) =>
      config && typeof config === 'object' && 'action' in config && config.action === 'start' &&
      'definitionId' in config && config.definitionId === record.id,
    ) ?? false
    return { ...workflow, hasExternalTrigger, triggersEnabled: definitions.triggersEnabled(record.id) }
  }

  add('GET', '/api/workflows', () => ({
    workflows: definitions.list().map(editorView),
  }))

  const currentWorkflow = (request: FlowxRequest) => {
    const id = request.params.id ?? ''
    const record = definitions.get(id)
    if (!record) throw new HttpError(404, 'DEFINITION_NOT_FOUND', `workflow "${id}" was not found`)
    return record
  }

  add('GET', '/api/workflows/:id', (request) => ({ workflow: editorView(currentWorkflow(request)) }))

  add('GET', '/api/workflows/:id/export', (request) => {
    const record = currentWorkflow(request)
    const { id, title, description } = record
    const { graph } = definitions.load(record)
    const filename = id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)
    return HttpResult.json({ id, title, description, graph }, {
      headers: {
        'content-disposition': `attachment; filename="${filename}.flowx.json"`,
        'cache-control': 'no-store',
      },
    })
  })

  add('POST', '/api/workflows/import', (request) => {
    const record = definitions.importGraph(request.body as GraphWorkflowSpec)
    return { ok: true, workflow: editorView(record) }
  })

  add('POST', '/api/workflows/:id/clone', (request) => {
    const copy = definitions.cloneGraph(request.params.id ?? '')
    return { ok: true, workflow: editorView(copy) }
  })

  add('DELETE', '/api/workflows/:id', (request) => {
    definitions.deleteGraph(request.params.id ?? '')
    return { ok: true }
  })

  add('PUT', '/api/workflows/:id/title', (request) => {
    const { title } = objectBody(request)
    if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'BAD_REQUEST', 'title is required')
    definitions.setDisplayTitle(request.params.id ?? '', title.trim())
    return { ok: true, title: title.trim() }
  })

  add('PUT', '/api/workflows/:id/triggers', (request) => {
    const { enabled } = objectBody(request)
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'BAD_REQUEST', 'enabled must be a boolean')
    definitions.setTriggersEnabled(request.params.id ?? '', enabled)
    return { ok: true, enabled }
  })

  // Save the canvas and register its immutable graph revision.
  add('PUT', '/api/workflows/:id/graph', async (request) => {
    const id = request.params.id ?? ''
    const body = objectBody(request)
    // A delayed autosave from another tab must not recreate a deleted workflow.
    const current = definitions.get(id)
    if (request.headers['if-match'] === '*' && !current) {
      throw new HttpError(412, 'DEFINITION_NOT_FOUND', `workflow "${id}" no longer exists`)
    }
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
    let disableTriggers = false
    let active: RunSummary[] = []
    if (current) {
      const previous = editorView(current)
      // Validate before asking for confirmation or changing any live state.
      const next = parseWorkflowCanvas({ id, graph: { nodes: spec.nodes, edges: spec.edges } })
      if (hasNodeEdits(previous.graph.nodes, spec.nodes)) {
        const runs = await workflows.listSummaries({ definitionId: id })
        active = runs.filter(run => run.status === 'running' || run.status === 'waiting')
        // A live manual run can also be edited to add its first timer.
        const automatic = previous.hasExternalTrigger || previous.triggers.some(trigger => trigger.type !== 'manual') ||
          (active.length > 0 && next.triggers.some(trigger => trigger.type !== 'manual'))
        disableTriggers = automatic && previous.triggersEnabled
        if ((disableTriggers || active.length) && body.confirmStop !== true) {
          throw new HttpError(409, disableTriggers ? 'TRIGGERS_ENABLED' : 'RUN_ACTIVE',
            'Saving these node edits requires confirmation to stop the workflow')
        }
      }
    }
    // Switch off automatic starts in the revision transaction. A rejected
    // graph or failed file write must leave existing executions alone.
    const record = definitions.saveGraph(spec, { disableTriggers })
    await Promise.all(active.map(run => workflows.cancel(run.runId, 'workflow edited')))
    return { ok: true, workflow: editorView(record) }
  })

  // Metadata for the visual editor's node palette.
  add('GET', '/api/nodes', () => {
    const schemaOf = (schema: unknown): unknown => {
      const candidate = schema as { toJSONSchema?: () => unknown } | undefined
      if (!candidate || typeof candidate.toJSONSchema !== 'function') return null
      try {
        return candidate.toJSONSchema()
      } catch {
        return null
      }
    }
    return {
      nodes: ctx.nodes.entries().map(({ definition: node, plugin, builtin }) => ({
        name: node.name,
        title: node.title ?? node.name,
        description: node.description ?? '',
        help: node.help ?? '',
        effect: node.effect,
        builtin,
        plugin,
        inputSchema: schemaOf(node.input),
        outputSchema: schemaOf(node.output),
      })),
      triggers: [
        {
          type: 'trigger.schedule',
          title: '定时触发',
          description: '按指定时间或固定间隔启动工作流。',
          help: '在面板选择频率，或直接填写 Cron 表达式。时间按下方时区计算，固定间隔从整点或午夜起算。保存后重新调度。上一次定时运行仍在执行或等待时，本次触发会跳过。手动运行不经过此节点。',
          builtin: true,
          plugin: 'flowx-schedule',
          configSchema: {
            type: 'object',
            required: ['cron'],
            properties: {
              cron: {
                type: 'string',
                title: 'cron 表达式',
                description: '5 段（分 时 日 月 周）或 6 段（含秒）',
                default: '0 * * * *',
              },
              timezone: {
                type: 'string',
                title: '时区',
                default: 'Asia/Shanghai',
              },
              input: {
                type: 'object',
                title: '触发时传入的 input',
                description: '可选，作为工作流 input 传给 run(ctx)',
              },
            },
          },
        },
        {
          type: 'trigger.manual',
          title: '手动触发',
          description: '入口标记；手动运行会跳过所有触发器。',
          help: '只声明工作流入口，不参与实际调度。点击「手动运行」或调用 POST /api/runs 时不会执行任何触发器节点。',
          builtin: true,
          plugin: 'flowx-api',
          configSchema: { type: 'object', properties: {} },
        },
      ],
    }
  })

  add('GET', '/api/triggers', () => {
    const triggers = ctx.get<{ list(): unknown[] }>('triggers')
    return { triggers: triggers?.list() ?? [] }
  })

  // Server-Sent Events: a lightweight "something changed" notification.  The
  // full run snapshot is always fetched from the normal JSON API; clients
  // should also keep a polling fallback.  There is no replay (no Last-Event-ID
  // buffer): a reconnecting client fetches a fresh snapshot.
  add('GET', '/api/events', (request) => {
    const stream = openSse(request)
    activeStreams.add(stream)
    stream.send('hello', { now: new Date().toISOString() })
    const unsubscribe = ctx.on('flowx/run-event', (payload: unknown) => {
      const { runId, event } = payload as {
        runId: string
        event: { seq: number; ts: string; type: string; data?: Record<string, unknown> }
      }
      stream.send('run-event', {
        runId,
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        callIndex: event.data?.callIndex,
        node: event.data?.node,
      })
    })
    const heartbeat = setInterval(() => {
      if (stream.closed) return
      stream.comment('ping')
    }, 15000)
    heartbeat.unref?.()
    stream.onClose(() => {
      clearInterval(heartbeat)
      unsubscribe()
      activeStreams.delete(stream)
    })
    return undefined
  })

  add('POST', '/api/runs', async (request) => {
    const body = objectBody(request)
    if (typeof body.definitionId !== 'string' || body.definitionId.length === 0) {
      throw new HttpError(400, 'BAD_REQUEST', 'definitionId is required')
    }
    return workflows.start(body.definitionId, body.input, {
      trigger: { type: 'manual', source: 'http' },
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
    const filter = withOverview ? undefined : { definitionId, status: status ?? undefined }
    const all = paged ? await workflows.listSummaries(filter) : await workflows.list(filter)
    const matches = all.filter((run) =>
      (definitionId === undefined || run.definitionId === definitionId) &&
      (!trigger || triggerKind(run) === trigger) &&
      (!search || run.runId.toLowerCase().includes(search)))
    const offset = (page - 1) * pageSize
    const result = paged
      ? { runs: matches.slice(offset, offset + pageSize), total: matches.length, page, pageSize }
      : { runs: matches }
    if (!withOverview) return result

    // Keep live runs visible even when newer, completed runs fill the first page.
    const active = new Map<string, string>()
    const activeRuns: RunSummary[] = []
    for (const run of all) {
      if (run.status !== 'running' && run.status !== 'waiting') continue
      if (run.definitionId === definitionId) activeRuns.push(run)
      if (run.status === 'running' || !active.has(run.definitionId)) {
        active.set(run.definitionId, run.status)
      }
    }
    const times = ctx.get<{ nextRuns(): Map<string, string> }>('schedule')?.nextRuns()
    const overview = definitions.list().map(({ id }) => {
      const triggersEnabled = definitions.triggersEnabled(id)
      return {
        id, triggersEnabled, status: active.get(id) ?? null,
        nextRunAt: triggersEnabled ? times?.get(id) ?? null : null,
      }
    })
    return paged ? { ...result, overview, activeRuns } : { ...result, overview }
  })

  add('GET', '/api/runs/:runId', async (request) => {
    const runId = request.params.runId ?? ''
    const run = await workflows.get(runId)
    if (!run) throw new HttpError(404, 'RUN_NOT_FOUND', `run "${runId}" was not found`)
    const events = await workflows.getEvents(runId)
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
    return { run, events, workflow }
  })

  add('POST', '/api/runs/:runId/cancel', async (request) => {
    const body = objectBody(request, false)
    const reason = typeof body.reason === 'string' ? body.reason : undefined
    await workflows.cancel(request.params.runId ?? '', reason)
    return { ok: true }
  })

  add('POST', '/api/runs/:runId/retry', async (request) => {
    await workflows.retry(request.params.runId ?? '')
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
    const body = objectBody(request)
    if (!('payload' in body)) {
      throw new HttpError(400, 'BAD_REQUEST', 'payload is required')
    }
    return workflows.resume(request.params.waitId ?? '', body.payload)
  })
}

export const inject = ['server', 'workflows', 'definitions']
