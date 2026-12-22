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

const TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled', 'interrupted'])
const IN_FLIGHT_POLL_MS = 150

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * Watches `trigger.schedule` nodes on the canvas and starts runs when the cron
 * fires.  These are the only starts that carry a `schedule` trigger; manual
 * runs and calls from another workflow never go through this plugin.
 *
 * A trigger does not stack runs: while a run it started is still running or
 * waiting, later ticks for that same trigger are skipped.  Manual runs or
 * subflow calls of the same workflow do not block the schedule.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = (rawConfig ?? {}) as Config
  const jobs = new Map<string, { definitionId: string; job: Cron }>()
  /** jobKey -> runId (or "starting" while start() is being called). */
  const inFlight = new Map<string, string>()
  let disposed = false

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

  const watchRun = async (key: string, runId: string): Promise<void> => {
    while (!disposed && inFlight.get(key) === runId) {
      let view
      try {
        view = await ctx.workflows.get(runId)
      } catch {
        if (inFlight.get(key) === runId) inFlight.delete(key)
        return
      }
      if (disposed || inFlight.get(key) !== runId) return
      if (!view || TERMINAL_RUN_STATUSES.has(view.status)) {
        inFlight.delete(key)
        return
      }
      await pause(IN_FLIGHT_POLL_MS)
    }
  }

  const startScheduledRun = async (
    key: string,
    definitionId: string,
    triggerId: string,
    input: unknown,
  ): Promise<void> => {
    try {
      const { runId } = await ctx.workflows.start(definitionId, input, {
        trigger: { type: 'schedule', definitionId, triggerId },
      })
      if (disposed || inFlight.get(key) !== 'starting') return
      inFlight.set(key, runId)
      void watchRun(key, runId)
    } catch (error) {
      if (inFlight.get(key) === 'starting') inFlight.delete(key)
      console.error(
        `[flowx] schedule: could not start workflow "${definitionId}" (trigger "${triggerId}"): ${errorText(error)}`,
      )
    }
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
    const key = `${summaryId}:${triggerId}:${index}`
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
          // Keep the in-flight guard intact across disable / enable.
          if (disposed || inFlight.has(key) || !ctx.definitions.triggersEnabled(summaryId)) return
          inFlight.set(key, 'starting')
          void startScheduledRun(
            key,
            summaryId,
            triggerId,
            triggerConfig.input === undefined ? null : triggerConfig.input,
          )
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
    // Only watchRun releases a running job. Its timer can temporarily
    // disappear while a connection is being edited.
  }

  ctx.provide('schedule', {
    nextRuns(): Map<string, string> {
      const times = new Map<string, string>()
      for (const [key, { definitionId, job }] of jobs) {
        if (inFlight.has(key)) continue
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
  })
}
