import type { Context } from '@flowx/kernel'
import {
  checkWorkflow, commitGraphSave, foldRun, externalTriggerIds, inspectCanvas, nodeCatalog, planGraphSave, setWorkflowTriggers,
  type DefinitionRecord, type SaveGraphSpec,
} from '@flowx/runtime'
import { isPluginCommand } from './context.ts'
import type { AsyncAgentTool } from './mcp.ts'
import type { AgentProvider, Prompt, TurnSink } from './provider.ts'

type Args = Record<string, unknown>
type Approve = (title: string, detail: string) => Promise<void>
const identifier = { type: 'string', minLength: 1, maxLength: 256 }
const offset = { type: 'integer', minimum: 0 }

function id(value: unknown, key: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('请检查 ' + key)
  return value
}

function index(value: unknown, fallback = 0) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('需要非负整数')
  return value
}

function fields(args: Args, ...allowed: string[]) {
  const bad = Object.keys(args).find(k => k !== 'action' && !allowed.includes(k))
  if (bad !== undefined) throw new Error('不支持参数 ' + bad)
}

function page<T>(rows: T[], start: number, size: number) {
  return { total: rows.length, items: rows.slice(start, start + size),
    nextOffset: start + size < rows.length ? start + size : undefined }
}

function preview(value: unknown, max = 1024) {
  if (value === undefined) return
  const text = JSON.stringify(value)
  return text.length <= max ? value : { truncated: true, preview: text.slice(0, max) }
}

function snapshot(ctx: Context, record: DefinitionRecord) {
  const { id, revision, title, description } = record
  return { id, revision, title, description, triggersEnabled: ctx.definitions.triggersEnabled(id),
    hasExternalTrigger: externalTriggerIds(ctx).has(id) }
}

function current(ctx: Context, workflowId: string, revision?: string) {
  const record = ctx.definitions.get(workflowId, revision)
  if (!record) throw new Error('未找到该工作流或版本')
  return record
}

function guard(ctx: Context, workflowId: string) {
  function version() {
    const record = ctx.definitions.get(workflowId)
    return record && JSON.stringify(snapshot(ctx, record))
  }
  const expected = version()
  return () => {
    if (version() !== expected) throw new Error('工作流已变化，请重新读取')
  }
}

function catalog(ctx: Context, args: Args) {
  fields(args, 'node', 'offset')
  const { nodes, triggers } = nodeCatalog(ctx.nodes)
  if (args.node !== undefined) {
    const found = nodes.find(n => n.name === args.node) ?? triggers.find(n => n.type === args.node)
    if (!found) throw new Error('未找到节点')
    return found
  }
  return page([
    ...triggers.map(({ type, title, plugin, builtin }) => ({ name: type, title, plugin, builtin })),
    ...nodes.map(({ name, title, plugin, builtin, effect }) => ({ name, title, plugin, builtin, effect })),
  ], index(args.offset), 50)
}

async function workflow(ctx: Context, action: string, args: Args, approve: Approve, signal: AbortSignal) {
  if (action === 'nodes') return catalog(ctx, args)
  const definitions = ctx.definitions
  const key = id(args.id, 'id')
  if (action === 'get') {
    fields(args, 'id', 'revision')
    const record = current(ctx, key, args.revision === undefined ? undefined : id(args.revision, 'revision'))
    const { graph, incompleteReason } = definitions.load(record)
    return { ...snapshot(ctx, record), graph, incompleteReason }
  }
  const previous = definitions.get(key)
  const check = guard(ctx, key)
  if (action === 'create') {
    if (previous) throw new Error('工作流已存在，请先 get 再 update')
  } else if (action !== 'validate') {
    if (!previous || previous.revision !== args.revision) throw new Error('请先 get 并提供当前 revision')
  }
  if (action === 'delete' || action === 'triggers') {
    fields(args, 'id', 'revision', ...(action === 'triggers' ? ['enabled'] : []))
    if (action === 'delete') {
      await approve('删除工作流', key + ' ' + (previous?.title ?? '') + '\n将删除画布文件，保留运行历史。')
      check()
      definitions.deleteGraph(key)
      return { deleted: key }
    }
    if (typeof args.enabled !== 'boolean') throw new Error('需要布尔值 enabled')
    await approve(args.enabled ? '开启自动触发' : '关闭自动触发', key + ' ' + (previous?.title ?? ''))
    check()
    setWorkflowTriggers(ctx, key, args.enabled)
    return { id: key, triggersEnabled: args.enabled }
  }
  fields(args, 'id', 'title', 'description', 'graph', ...(action === 'update' ? ['revision'] : []))
  const graph = action === 'update' && args.graph === undefined && previous
    ? definitions.load(previous).graph : args.graph
  if (!graph || typeof graph !== 'object' || !('nodes' in graph) || !('edges' in graph) ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('需要完整 graph.nodes 和 graph.edges')
  if (args.title !== undefined && typeof args.title !== 'string') throw new Error('title 必须是字符串')
  if (args.description !== undefined && typeof args.description !== 'string') throw new Error('description 必须是字符串')
  const spec: SaveGraphSpec = { id: key, title: args.title, description: args.description, nodes: graph.nodes, edges: graph.edges }
  const diagnostics = (definition: ReturnType<typeof inspectCanvas>) => {
    const check = checkWorkflow(ctx.nodes, definition)
    const missing = new Set(check.issues.filter(i => i.kind === 'plugin').map(i => i.nodeId))
    const missingNodes = [...new Set(spec.nodes.filter(n => missing.has(n.id)).map(n => n.type))]
    return { ...check, missingNodes }
  }
  if (action === 'validate') return diagnostics(inspectCanvas(spec))
  if (Buffer.byteLength(JSON.stringify(spec)) > 126 * 1024) throw new Error('工作流过大，请缩小到 126 KiB 以内')
  const plan = await planGraphSave(ctx, spec)
  const info = diagnostics(plan.next)
  // A new timer must not start just because an agent saved its configuration.
  const disableTriggers = plan.disableTriggers || (!previous && externalTriggerIds(ctx).has(key)) ||
    (plan.next.triggers.some(t => t.type !== 'manual') &&
      (!previous || !definitions.load(previous).triggers.some(t => t.type !== 'manual')))
  check()
  await approve(action === 'create' ? '创建工作流' : '更新工作流', [
    key, disableTriggers && '将关闭自动触发', plan.stop.length && '将停止运行 ' + plan.stop.join(', '),
    JSON.stringify(spec, null, 2),
  ].filter(Boolean).join('\n'))
  check()
  const latest = await planGraphSave(ctx, spec)
  signal.throwIfAborted()
  check()
  if (latest.disableTriggers !== plan.disableTriggers || JSON.stringify(latest.stop) !== JSON.stringify(plan.stop)) {
    throw new Error('在途运行已变化，请重新提交')
  }
  const record = await commitGraphSave(ctx, spec, { ...latest, disableTriggers })
  return { ...snapshot(ctx, record), ...info, stopped: plan.stop.length }
}

async function run(ctx: Context, action: string, args: Args, approve: Approve) {
  const workflows = ctx.workflows
  if (action === 'recent') {
    fields(args, 'id', 'limit')
    const limit = index(args.limit, 10)
    if (limit < 1 || limit > 50) throw new Error('limit 须为 1 到 50')
    return ctx.runStore.recentRuns!(limit, args.id === undefined ? undefined : id(args.id, 'id'))
  }
  if (action === 'start') {
    fields(args, 'id', 'input')
    const key = id(args.id, 'id')
    const record = current(ctx, key)
    const { incompleteReason, graph } = ctx.definitions.load(record)
    if (incompleteReason) throw new Error(incompleteReason)
    const check = guard(ctx, key)
    await approve('运行工作流', key + ' 将实际执行，可能产生外部副作用。\n' + JSON.stringify({ input: args.input, graph }, null, 2))
    check()
    return workflows.start(key, args.input, { trigger: { type: 'manual', source: 'agent' } })
  }
  const runId = id(args.runId, 'runId')
  if (action === 'inspect') {
    fields(args, 'runId', 'callIndex', 'offset')
    const events = await workflows.getEvents(runId)
    if (!events.length) throw new Error('未找到运行')
    const fold = foldRun(runId, events)
    const { definitionId, revision, status, input, output, error, wait, callCount } = fold
    const summary = { runId, definitionId, revision, status, callCount, error: preview(error, 2048),
      input: preview(input), output: preview(output), reason: preview(fold.cancellationReason),
      wait: wait && { ...wait, payload: preview(wait.payload), responseSchema: preview(wait.responseSchema) } }
    if (args.callIndex !== undefined) {
      const call = fold.calls.get(index(args.callIndex))
      if (!call) throw new Error('未找到调用')
      const history = call.history.map(({ seq, ts, type, data }) => ({
        seq, ts, type, node: data.node, graph: data.graph, attempt: data.attempt, effect: data.effect,
        input: preview(data.input, 4096), output: preview(data.output, 4096), error: preview(data.error, 2048),
      }))
      return { ...summary, callIndex: call.callIndex, events: page(history, index(args.offset), 3) }
    }
    const steps = [...fold.calls.values()].reverse().map(({ callIndex, latest: { type, data, ts } }) => ({
      callIndex, type, ts, node: data.node, graph: data.graph, attempt: data.attempt, error: preview(data.error, 512),
    }))
    return { ...summary, steps: page(steps, index(args.offset), 20) }
  }
  fields(args, 'runId', ...(action === 'resume' ? ['waitId', 'input'] : []))
  const view = await workflows.get(runId)
  if (!view) throw new Error('未找到运行')
  const target = view.definitionId + ' · ' + runId
  if (action === 'resume') {
    if (!view.wait || view.wait.waitId !== args.waitId || args.input === undefined) throw new Error('请提供当前 waitId 和 input')
    await approve('答复并继续工作流', target + '\n' + JSON.stringify({ wait: view.wait.payload, response: args.input }))
    return workflows.resume(view.wait.waitId, args.input)
  }
  if (action === 'retry') {
    if (view.status !== 'interrupted' || !view.interruption) throw new Error('仅 interrupted 可重试。失败后请重新 start')
    await approve('重试中断的工作流', target + '\n可能重复外部副作用。')
    await workflows.retry(runId, view.interruption)
  } else if (action === 'cancel') {
    await approve('取消运行', target)
    await workflows.cancel(runId, 'cancelled by agent')
  } else throw new Error('不支持该操作')
  return { runId, ok: true }
}

const operations = { check: '检查插件', test: '测试插件', install: '安装插件', reload: '更新插件' }
type Operation = keyof typeof operations
interface PluginDevelopment {
  list(): { name: string; source: string }[]
  run(action: Operation, name: string, node: string | undefined, input: unknown, signal: AbortSignal,
    approve: (detail: string) => Promise<boolean>): Promise<{ ok: boolean }>
}

export function managementTools(ctx: Context, input: Pick<Prompt, 'mode' | 'text'>, sink: TurnSink,
  reviewsMcpTool?: AgentProvider['reviewsMcpTool']) {
  const tools: AsyncAgentTool[] = []
  const readOnly = input.mode === 'read-only'
  function add(name: string, label: string, description: string, reads: string[], writes: string[],
    params: Args, execute: (action: string, args: Args, approve: Approve, signal: AbortSignal) => Promise<unknown>) {
    // A provider that reviews calls before dispatch must not prompt twice.
    const reviewedByProvider = reviewsMcpTool?.(input.mode, name)
    const actions = readOnly ? reads : [...reads, ...writes]
    const properties = { action: { type: 'string', enum: actions }, ...params }
    let remaining = name === 'flowx_plugins' ? 16 : 32
    let busy = false
    tools.push({
      name, label, description, readOnly,
      inputSchema: { type: 'object', properties, required: ['action'], additionalProperties: false },
      async execute(raw, signal) {
        if (busy || remaining-- <= 0) return { success: false, text: '请串行操作，或在下一轮继续' }
        busy = true
        try {
          signal.throwIfAborted()
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('需要参数对象')
          const args = raw as Args
          const action = args.action
          if (typeof action !== 'string' || !actions.includes(action)) throw new Error('不支持该操作')
          const approve: Approve = async (title, detail) => {
            signal.throwIfAborted()
            if (reviewedByProvider) return
            const reply = await sink.ask({ kind: 'permissions', title, detail }, signal)
            signal.throwIfAborted()
            if (!reply.accept) throw new Error('用户未批准操作')
          }
          const value = await execute(action, args, approve, signal)
          const text = JSON.stringify(value)
          if (Buffer.byteLength(text) > (name === 'flowx_plugins' ? 8192 : 128 * 1024)) {
            throw new Error('结果过长，请缩小范围')
          }
          return { success: !(value && typeof value === 'object' && 'ok' in value && value.ok === false), text }
        } catch (e) {
          return { success: false, text: (e instanceof Error ? e.message : String(e)).slice(0, 2048) }
        } finally { busy = false }
      },
    })
  }

  if (ctx.get('definitions') && ctx.get('workflows') && ctx.get('nodes')) {
    add('flowx_workflow', '管理工作流',
      'nodes 列节点，传 node 查参数。get 按 id 读图。validate 校验 id 和 graph。' +
      (readOnly ? '' : '创建用字母开头的英文 ID。修改须带当前 revision。update 的 graph 整图替换，修改节点可能停止在途运行。新建自动触发默认关闭，triggers 传 enabled 开关自动执行。delete 删除画布。'),
      ['nodes', 'get', 'validate'], ['create', 'update', 'delete', 'triggers'],
      {
        id: identifier, revision: identifier, node: identifier, offset,
        title: { type: 'string' }, description: { type: 'string' }, enabled: { type: 'boolean' },
        graph: { type: 'object', required: ['nodes', 'edges'], properties: {
          nodes: { type: 'array', items: { type: 'object' }, description: '{id,type,config?,position?:{x,y}}。模板 {{input}}、{{prev}}、{{节点ID.字段}}' },
          edges: { type: 'array', items: { type: 'object' }, description: '{id,from,to,fromPort?}。每出口一条，条件 true/false，循环 body/done' },
        } },
      }, (action, args, approve, signal) => workflow(ctx, action, args, approve, signal))
    const recent = !!ctx.runStore?.recentRuns
    add('flowx_run', '运行与调试',
      (recent ? 'recent 按工作流 id 查运行。' : '') + 'inspect 按 runId 查状态及步骤，传 callIndex 查输入输出。' +
      (readOnly ? '' : 'start 传 id 和 input。retry 仅限 interrupted。resume 传 runId、waitId 和答复 input。以上操作可能实际执行主机命令或发送消息。cancel 停止运行。'),
      recent ? ['recent', 'inspect'] : ['inspect'], ['start', 'cancel', 'retry', 'resume'],
      { id: identifier, runId: identifier, input: {}, waitId: identifier, callIndex: offset, offset,
        limit: { type: 'integer', minimum: 1, maximum: 50 } },
      (action, args, approve) => run(ctx, action, args, approve))
  }

  const dev = ctx.get<PluginDevelopment>('pluginDev')
  if (dev) {
    const creating = isPluginCommand(input.text)
    add('flowx_plugins', '外部插件',
      'list 列外部插件，传 name 查入口和源码目录。' +
      (readOnly ? '' : '编辑 sourceDir，缺失时从 dir 复制。插件测试代码只能放在该插件的 sourceDir 内。勿改安装副本。test 可传 node 和 input。新装用 /创建插件。'),
      ['list'], creating ? Object.keys(operations) : ['check', 'test', 'reload'],
      { name: identifier, node: identifier, input: {}, offset },
      async (action, args, approve, signal) => {
        fields(args, 'name', ...(action === 'list' ? ['offset'] : action === 'test' ? ['node', 'input'] : []))
        const plugins = dev.list().filter(p => p.source === 'external' || p.source === 'installed')
        if (action === 'list' && args.name === undefined) return page(plugins, index(args.offset), 10)
        const name = id(args.name, 'name')
        const plugin = plugins.find(item => item.name === name)
        if (!plugin && (!creating || action === 'list' || action === 'reload')) throw new Error('未找到外部插件')
        if (action === 'list') return plugin
        const node = args.node === undefined ? undefined : id(args.node, 'node')
        if (args.input !== undefined && !node) throw new Error('测试输入需要指定 node')
        const op = action as Operation
        return dev.run(op, name, node, args.input, signal, async detail => {
          await approve(operations[op], detail)
          return true
        })
      })
  }
  return tools
}
