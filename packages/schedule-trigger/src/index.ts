import { Cron } from 'croner'
import type { Context } from '@flowx/kernel'
import type { WorkflowTriggerSpec } from '@flowx/sdk'

export const inject = ['definitions', 'workflows']

interface Config {
  /** Used when a schedule trigger doesn't specify its own timezone. */
  defaultTimezone?: string
}

interface ScheduleConfig {
  cron?: unknown
  timezone?: unknown
  input?: unknown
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
  const jobs = new Map<string, { definitionId: string; job: Cron }>()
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

  const stopAll = (): void => {
    for (const { job } of jobs.values()) {
      try {
        job.stop()
      } catch {
        // A job that already stopped is fine.
      }
    }
    jobs.clear()
  }

  const scheduleTrigger = (
    summaryId: string,
    trigger: WorkflowTriggerSpec,
    index: number,
  ): void => {
    if (trigger.type !== 'schedule') return
    const triggerId =
      typeof trigger.id === 'string' && trigger.id.length > 0 ? trigger.id : `schedule-${index}`
    const triggerConfig =
      trigger.config && typeof trigger.config === 'object' && !Array.isArray(trigger.config)
        ? (trigger.config as ScheduleConfig)
        : {}
    if (typeof triggerConfig.cron !== 'string' || triggerConfig.cron.trim() === '') {
      console.error(
        `[flowx] schedule: trigger "${triggerId}" of workflow "${summaryId}" needs config.cron`,
      )
      return
    }
    const timezone =
      typeof triggerConfig.timezone === 'string' && triggerConfig.timezone.length > 0
        ? triggerConfig.timezone
        : config.defaultTimezone
    const key = keyFor(summaryId, triggerId)
    let job: Cron
    try {
      job = new Cron(
        triggerConfig.cron,
        {
          ...(timezone === undefined ? {} : { timezone }),
          // protect only guards the synchronous callback below; the inFlight
          // map is what prevents overlapping runs for the same trigger.
          protect: true,
          name: `${summaryId}:${triggerId}`,
        },
        () => {
          if (!restored || disposed || inFlight.has(key) || !ctx.definitions.triggersEnabled(summaryId)) return
          // start publishes run/created synchronously before dispatching a node.
          void ctx.workflows.start(summaryId, triggerConfig.input ?? null, {
            trigger: { type: 'schedule', definitionId: summaryId, triggerId },
          }).catch(error => console.error(
            `[flowx] schedule: could not start workflow "${summaryId}" (trigger "${triggerId}"): ${errorText(error)}`,
          ))
        },
      )
    } catch (error) {
      console.error(
        `[flowx] schedule: invalid cron for trigger "${triggerId}" of workflow "${summaryId}": ${errorText(error)}`,
      )
      return
    }
    jobs.set(key, { definitionId: summaryId, job })
  }

  const sync = (): void => {
    if (disposed || ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) return
    stopAll()
    for (const summary of ctx.definitions.list()) {
      try {
        const record = ctx.definitions.get(summary.id)
        if (!record) continue
        const definition = ctx.definitions.load(record)
        if (definition.incompleteReason) continue
        const rawTriggers: unknown = definition.triggers
        const triggers = Array.isArray(rawTriggers) ? rawTriggers : []
        triggers.forEach((entry, index) => {
          try {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
              throw new Error('trigger entry must be an object')
            }
            const trigger = entry as WorkflowTriggerSpec
            if (typeof trigger.type !== 'string' || trigger.type.length === 0) {
              throw new Error('trigger.type must be a non-empty string')
            }
            scheduleTrigger(summary.id, trigger, index)
          } catch (error) {
            console.error(
              `[flowx] schedule: invalid trigger #${index} of workflow "${summary.id}": ${errorText(error)}`,
            )
          }
        })
      } catch (error) {
        console.error(`[flowx] schedule: cannot load workflow "${summary.id}": ${errorText(error)}`)
      }
    }
  }

  ctx.provide('schedule', {
    nextRuns(): Map<string, string> {
      const times = new Map<string, string>()
      for (const [key, { definitionId, job }] of jobs) {
        if (!restored || inFlight.has(key)) continue
        const time = job.nextRun()?.toISOString()
        const earliest = times.get(definitionId)
        if (time && (!earliest || time < earliest)) times.set(definitionId, time)
      }
      return times
    },
  })
  sync()
  ctx.on('flowx/host-ready', sync)
  const off = ctx.on('flowx/definitions-changed', () => sync())
  ctx.effect(() => () => {
    disposed = true
    off()
    stopAll()
    inFlight.clear()
    runKeys.clear()
    finished.clear()
  })
}
