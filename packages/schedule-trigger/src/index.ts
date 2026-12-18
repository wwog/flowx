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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Watches workflow definitions for `trigger.schedule` declarations (normally
 * derived from trigger.schedule graph nodes) and starts runs when the cron
 * fires.  These are the only starts that carry a `schedule` trigger; manual
 * runs and calls from another workflow never go through this plugin.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = (rawConfig ?? {}) as Config
  let jobs = new Map<string, Cron>()
  let disposed = false

  const stopAll = (): void => {
    for (const job of jobs.values()) {
      try {
        job.stop()
      } catch {
        // A job that already stopped is fine.
      }
    }
    jobs.clear()
  }

  const sync = (): void => {
    if (disposed) return
    stopAll()
    for (const summary of ctx.definitions.list()) {
      const record = ctx.definitions.get(summary.id)
      if (!record) continue
      let definition
      try {
        definition = ctx.definitions.load(record)
      } catch (error) {
        console.error(`[flowx] schedule: cannot load workflow "${summary.id}": ${errorText(error)}`)
        continue
      }
      const triggers: WorkflowTriggerSpec[] = definition.triggers ?? []
      triggers.forEach((trigger, index) => {
        if (trigger.type !== 'schedule') return
        const triggerConfig = (trigger.config ?? {}) as ScheduleConfig
        if (typeof triggerConfig.cron !== 'string' || triggerConfig.cron.trim() === '') {
          console.error(
            `[flowx] schedule: trigger "${trigger.id ?? index}" of workflow "${summary.id}" needs config.cron`,
          )
          return
        }
        const triggerId = trigger.id ?? `schedule-${index}`
        const timezone =
          typeof triggerConfig.timezone === 'string' && triggerConfig.timezone.length > 0
            ? triggerConfig.timezone
            : config.defaultTimezone
        let job: Cron
        try {
          job = new Cron(
            triggerConfig.cron,
            {
              ...(timezone === undefined ? {} : { timezone }),
              protect: true,
              name: `${summary.id}:${triggerId}`,
            },
            () => {
              void ctx.workflows
                .start(summary.id, triggerConfig.input === undefined ? null : triggerConfig.input, {
                  trigger: { type: 'schedule', definitionId: summary.id, triggerId },
                })
                .catch((error: unknown) => {
                  console.error(
                    `[flowx] schedule: could not start workflow "${summary.id}" (trigger "${triggerId}"): ${errorText(error)}`,
                  )
                })
            },
          )
        } catch (error) {
          console.error(
            `[flowx] schedule: invalid cron for trigger "${triggerId}" of workflow "${summary.id}": ${errorText(error)}`,
          )
          return
        }
        jobs.set(`${summary.id}:${triggerId}:${index}`, job)
      })
    }
  }

  sync()
  const off = ctx.on('flowx/definitions-changed', () => sync())
  ctx.effect(() => () => {
    disposed = true
    off()
    stopAll()
  })
}
