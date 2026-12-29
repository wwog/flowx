import type { Context } from '@flowx/kernel'
import { temporary, workflow } from './providers/workflows.ts'
import { run } from './providers/runs.ts'
import { development, plugin } from './providers/plugins.ts'
import { fields } from './providers/helpers.ts'
import type { Approve, Args } from './types.ts'

const string = { type: 'string', minLength: 1, maxLength: 256 }
const number = { type: 'integer', minimum: 0 }
const graph = { type: 'object', required: ['nodes', 'edges'], properties: {
  nodes: { type: 'array', items: { type: 'object' }, description: '{id,type,config?,position?:{x,y}}' },
  edges: { type: 'array', items: { type: 'object' }, description: '{id,from,to,fromPort?}' },
} }
const edit = { id: string, graph, title: { type: 'string' }, description: { type: 'string' } }
const save = {
  ...edit,
  verify: { type: 'boolean', description: 'Validate first. Save only if valid.' },
  run: { type: 'object', properties: { input: {} }, additionalProperties: false,
    description: 'Only when execution is requested. Validate, save, then run under the current approval policy and return status and output.' },
}
const version = { id: string, revision: string }
const runId = { runId: string }
const name = { name: string }

export type Action = {
  id: string
  description: string
  group: 'plugin' | 'workflow' | 'run' | 'extension'
  write: boolean
  inputSchema: Args
  execute(args: Args, approve: Approve, signal: AbortSignal): Promise<unknown>
}

export function actions(ctx: Context, manage: boolean, guardCommands: boolean) {
  const result: Action[] = []
  function add(key: string, description: string, write: boolean, properties: Args, required = Object.keys(properties)) {
    if (write && !manage) return
    const [domain, op] = key.split('.')
    if (domain !== 'workflow' && domain !== 'run' && domain !== 'plugin') throw new Error('Unknown action group')
    result.push({
      id: 'action:' + key, description, write, group: domain,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      async execute(args, approve, signal) {
        fields(args, ...Object.keys(properties))
        for (const key of required) if (args[key] === undefined) throw new Error('Missing argument ' + key)
        if (domain === 'workflow') return workflow(ctx, op, args, approve, signal, guardCommands)
        if (domain === 'run' && (op === 'node' || op === 'temporary')) return temporary(ctx, op, args, approve, signal, guardCommands)
        if (domain === 'run') return run(ctx, op, args, approve, guardCommands)
        return plugin(ctx, op as 'check' | 'test' | 'install' | 'reload', args, approve, signal)
      },
    })
  }
  if (ctx.nodes && ctx.definitions && ctx.workflows) {
    add('workflow.get', 'Get graph by id and optional revision', false, version, ['id'])
    add('workflow.validate', 'Validate id, graph and local dependencies', false, edit, ['id', 'graph'])
    add('workflow.create', 'Create a graph with automatic triggers off', true, save, ['id', 'graph'])
    add('workflow.update', 'Update at the current revision. Replacing the graph may stop runs.', true, { ...save, ...version }, ['id', 'revision'])
    add('workflow.delete', 'Delete graph and retain history', true, version)
    add('workflow.triggers', 'Enable or disable automatic triggers', true, { ...version, enabled: { type: 'boolean' } })
    if (ctx.runStore?.recentRuns) add('run.recent', 'Find recent runs by workflow id', false,
      { id: string, limit: { type: 'integer', minimum: 1, maximum: 50 } }, [])
    add('run.inspect', 'Get status and steps. Add callIndex for step data or outputOffset for a page of final output JSON.', false,
      { ...runId, callIndex: { type: 'integer', minimum: 1 }, offset: number, outputOffset: number }, ['runId'])
    add('run.node', 'Execute one real node once using its inputSchema as config. Returns runId, status and output. No saved canvas.',
      true, { type: string, config: { type: 'object' } }, ['type'])
    add('run.temporary', 'Execute a one-off graph without triggers. Returns runId, status and last output. Keeps run history only.',
      true, { graph, input: {} }, ['graph'])
    add('run.start', 'Start a real manual run by workflow id', true, { id: string, input: {} }, ['id'])
    add('run.cancel', 'Cancel a run', true, runId)
    add('run.resume', 'Answer the current wait and resume', true, { ...runId, waitId: string, input: {} })
    add('run.retry', 'Retry an interrupted run. Side effects may repeat.', true, runId)
  }
  if (development(ctx)) {
    add('plugin.check', 'Statically check plugin source', true, name)
    add('plugin.test', 'Test in a separate process with optional node and input', true, { ...name, node: string, input: {} }, ['name'])
    const publish = { ...name,
      verify: { type: 'boolean', description: 'Check and test the staged copy before publishing. Stop on failure. Test and publish can require separate approvals.' },
      node: { ...string, description: 'Node to test. Requires verify=true, input and expected.' },
      input: {}, expected: { description: 'Exact expected JSON output' },
    }
    add('plugin.install', 'Install a new external plugin', true, publish, ['name'])
    add('plugin.reload', 'Update an installed or external plugin', true, publish, ['name'])
  }
  return result
}
