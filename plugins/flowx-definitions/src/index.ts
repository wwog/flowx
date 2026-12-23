import type { Context } from '@flowx/kernel'
import { SqliteDefinitions } from '@flowx/runtime'
import { openFlowxDatabase } from '@flowx/sqlite'

export const inject: string[] = []

interface Config {
  dataDir?: string
  workflowDir?: string
}

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = rawConfig as Config | undefined
  if (typeof config?.dataDir !== 'string' || config.dataDir.length === 0) {
    throw new Error('flowx-definitions requires config.dataDir')
  }
  if (typeof config.workflowDir !== 'string' || config.workflowDir.length === 0) {
    throw new Error('flowx-definitions requires config.workflowDir')
  }
  const db = openFlowxDatabase(config.dataDir)
  const notify = (id?: string) => ctx.emit('flowx/definitions-changed', id)
  const definitions = new SqliteDefinitions(db, {
    workflowDir: config.workflowDir,
    onGraphSaved: record => notify(record.id),
    onGraphDeleted: notify,
  })
  ctx.provide('definitions', definitions)
  const errors = definitions.registerDirectory(config.workflowDir)
  for (const failure of errors) {
    console.error(`[flowx] failed to register workflow ${failure.file}: ${failure.error}`)
  }
  notify()
}
