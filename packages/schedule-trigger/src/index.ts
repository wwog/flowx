import { Cron } from 'croner'
import { checkWorkflow } from '@flowx/runtime'
import type { Context } from '@flowx/kernel'
import type { WorkflowDefinition, WorkflowTriggerSpec } from '@flowx/sdk'

export const inject = ['definitions', 'workflows']

interface Config {
  /** Used when a schedule trigger doesn't specify its own timezone. */
  defaultTimezone?: string
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Watches `trigger.schedule` nodes on the canvas and starts runs when the cron
 * fires.  These are the only starts that carry a `schedule` trigger; manual
 * runs and calls from another workflow never go through this plugin.
 *
 * A trigger does not stack runs: while its previous run is non-terminal, later ticks for that same trigger are skipped.  Manual runs or
 * subflow calls of the same workflow do not block the schedule.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = (rawConfig ?? {}) as Config
  const jobs = new Map<string, Map<string, Cron>>()
  const inFlight = new Map<string, Set<string>>()
  const runKeys = new Map<string, string>()
  const keyFor = (id: string, triggerId: string) => JSON.stringify([id, triggerId])
  let disposed = false
  let restored = false

  function track(runId: string, definitionId: string, trigger: unknown) {
    const data = trigger as { type?: string; triggerId?: string } | undefined
    if (data?.type !== 'schedule' || !data.triggerId) return
    const key = keyFor(definitionId, data.triggerId)
    if (!inFlight.has(key)) inFlight.set(key, new Set())
    inFlight.get(key)!.add(runId)
    runKeys.set(runId, key)
  }

  // Subscribe first. A run may finish between taking the snapshot and
  // receiving it, including during synchronous startup recovery.
  const finished = new Set<string>()
  ctx.on('flowx/run-event', ({ runId, event }) => {
    if (event.type === 'run/created') track(runId, event.data.definitionId, event.data.trigger)
    if (!event.type.startsWith('run/') || !TERMINAL.has(event.type.slice(4))) return
    if (!restored) finished.add(runId)
    const key = runKeys.get(runId)
    if (!key) return
    const active = inFlight.get(key)!
    active.delete(runId)
    if (!active.size) inFlight.delete(key)
    runKeys.delete(runId)
  })
  void ctx.workflows.listSummaries().then(runs => {
    if (disposed) return
    for (const run of runs) {
      if (!TERMINAL.has(run.status) && !finished.has(run.runId)) track(run.runId, run.definitionId, run.trigger)
    }
    finished.clear()
    restored = true
  }).catch(error => console.error('[flowx] schedule: cannot restore active runs, scheduling paused', error))

  function schedule(definition: WorkflowDefinition, trigger: WorkflowTriggerSpec, timers: Map<string, Cron>) {
    const { id } = definition
    const { id: triggerId, config: { cron, timezone, input } } = trigger
    if (typeof cron !== 'string' || !cron.trim()) {
      console.error(`[flowx] schedule: trigger "${triggerId}" of workflow "${id}" needs config.cron`)
      return
    }
    const key = keyFor(id, triggerId)
    try {
      const job = new Cron(cron, {
        timezone: typeof timezone === 'string' && timezone ? timezone : config.defaultTimezone,
      }, () => {
        if (!restored || disposed || inFlight.has(key) || !ctx.definitions.triggersEnabled(id)) return
        // A local reference (e.g. a subworkflow) can disappear between two ticks.
        if (checkWorkflow(ctx.nodes, definition, { stepsOnly: true }).issues.length) return
        // start publishes run/created synchronously before dispatching a node.
        void ctx.workflows.start(id, input ?? null, {
          trigger: { type: 'schedule', definitionId: id, triggerId },
        }).catch(error => console.error(
          `[flowx] schedule: could not start workflow "${id}" (trigger "${triggerId}"): ${errorText(error)}`,
        ))
      })
      timers.set(key, job)
    } catch (error) {
      console.error(`[flowx] schedule: invalid cron for trigger "${triggerId}" of workflow "${id}": ${errorText(error)}`)
    }
  }

  function stop(id: string) {
    for (const job of jobs.get(id)?.values() ?? []) job.stop()
    jobs.delete(id)
  }

  function syncWorkflow(id: string) {
    stop(id)
    try {
      const record = ctx.definitions.get(id)
      if (!record) return
      const definition = ctx.definitions.load(record)
      if (definition.incompleteReason || !definition.triggers.some(t => t.type === 'schedule')) return
      // An already enabled file can have multiple independent timers. Cron isolates a
      // malformed trigger below. A broken step, however, affects every timer.
      if (checkWorkflow(ctx.nodes, definition, { stepsOnly: true }).issues.length) return
      const timers = new Map<string, Cron>()
      for (const trigger of definition.triggers) {
        if (trigger.type === 'schedule') schedule(definition, trigger, timers)
      }
      if (timers.size) jobs.set(id, timers)
    } catch (error) {
      console.error(`[flowx] schedule: cannot load workflow "${id}": ${errorText(error)}`)
    }
  }

  function sync(id?: string) {
    if (disposed || ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) return
    if (id !== undefined) return syncWorkflow(id)
    for (const key of jobs.keys()) stop(key)
    for (const summary of ctx.definitions.list()) syncWorkflow(summary.id)
  }

  ctx.provide('schedule', {
    nextRuns(): Map<string, string> {
      const times = new Map<string, string>()
      if (!restored) return times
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
