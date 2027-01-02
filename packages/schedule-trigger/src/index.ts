import { Cron } from 'croner'
import { checkWorkflow, type DefinitionSummary } from '@flowx/runtime'
import { atDeadline, type Context } from '@flowx/kernel'
import { errorMessage, type WorkflowDefinition, type WorkflowTriggerSpec } from '@flowx/sdk'

export const inject = ['definitions', 'workflows']

// Only a live run of the same workflow instance and trigger blocks a tick.
export function apply(ctx: Context, rawConfig?: unknown): void {
  const { defaultTimezone } = (rawConfig ?? {}) as { defaultTimezone?: string }
  const jobs = new Map<string, Map<string, Cron>>()
  const keyFor = (instanceId: string, triggerId: string) => JSON.stringify([instanceId, triggerId])
  let disposed = false

  // The host restores the runtime index before arming timers.
  function occupied() {
    const keys = new Set<string>()
    for (const run of ctx.workflows.unfinished()) {
      if (run.triggerType === 'schedule' && run.triggerId) keys.add(keyFor(run.workflowInstanceId, run.triggerId))
    }
    return keys
  }

  function schedule(definition: WorkflowDefinition, instanceId: string, trigger: WorkflowTriggerSpec, timers: Map<string, Cron>) {
    const { id } = definition
    const { id: triggerId, config: { cron, timezone, input } } = trigger
    if (typeof cron !== 'string' || !cron.trim()) {
      console.error(`[flowx] schedule: trigger "${triggerId}" of workflow "${id}" needs config.cron`)
      return
    }
    const key = keyFor(instanceId, triggerId)
    try {
      const job = new Cron(cron, {
        timezone: typeof timezone === 'string' && timezone ? timezone : defaultTimezone,
      }, () => {
        if (disposed || occupied().has(key) || !ctx.definitions.triggersEnabled(id)) return
        // A local reference (e.g. a subworkflow) can disappear between two ticks.
        if (checkWorkflow(ctx.nodes, definition, { stepsOnly: true }).issues.length) return
        // start publishes run/created synchronously before dispatching a node.
        void ctx.workflows.start(id, input ?? null, {
          trigger: { type: 'schedule', definitionId: id, triggerId },
        }).catch(error => console.error(
          `[flowx] schedule: could not start workflow "${id}" (trigger "${triggerId}"): ${errorMessage(error)}`,
        ))
      })
      timers.set(key, job)
    } catch (error) {
      console.error(`[flowx] schedule: invalid cron for trigger "${triggerId}" of workflow "${id}": ${errorMessage(error)}`)
    }
  }

  function stop(id: string) {
    for (const job of jobs.get(id)?.values() ?? []) job.stop()
    jobs.delete(id)
  }

  function syncWorkflow(id: string, summary?: DefinitionSummary) {
    try {
      const record = summary ?? ctx.definitions.get(id)
      if (!record) return
      const definition = ctx.definitions.load(record)
      const triggers = definition.triggers.filter(t => t.type === 'schedule')
      if (definition.incompleteReason || !triggers.length) return
      const instanceId = ctx.definitions.instanceId(id)
      if (!instanceId) return
      // An already enabled file can have multiple independent timers. Cron isolates a
      // malformed trigger below. A broken step, however, affects every timer.
      if (checkWorkflow(ctx.nodes, definition, { stepsOnly: true }).issues.length) return
      const timers = new Map<string, Cron>()
      for (const trigger of triggers) schedule(definition, instanceId, trigger, timers)
      if (timers.size) jobs.set(id, timers)
    } catch (error) {
      console.error(`[flowx] schedule: cannot load workflow "${id}": ${errorMessage(error)}`)
    }
  }

  function sync(id?: string) {
    if (disposed || ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) return
    if (id !== undefined) {
      stop(id)
      return syncWorkflow(id)
    }
    for (const key of jobs.keys()) stop(key)
    for (const summary of ctx.definitions.list()) syncWorkflow(summary.id, summary)
  }

  ctx.provide('schedule', {
    at(deadline: number, wake: () => void) {
      const cancel = ctx.effect(() => atDeadline(deadline, () => { cancel(); wake() }))
      return cancel
    },
    nextRuns(): Map<string, string> {
      const times = new Map<string, string>()
      const inFlight = occupied()
      for (const [id, timers] of jobs) {
        for (const [key, job] of timers) {
          if (inFlight.has(key)) continue
          const time = job.nextRun()?.toISOString()
          const earliest = times.get(id)
          if (time && (!earliest || time < earliest)) times.set(id, time)
        }
      }
      return times
    },
  })
  sync()
  ctx.on('flowx/host-ready', sync)
  ctx.on('flowx/definitions-changed', sync)
  ctx.on('flowx/triggers-enabled', sync)
  ctx.on('flowx/nodes-changed', () => sync())
  ctx.on('flowx/bindings-changed', () => sync())
  ctx.effect(() => () => {
    disposed = true
    for (const key of jobs.keys()) stop(key)
  })
}
