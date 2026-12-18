import type { Context } from '@flowx/kernel'
import {
  SqliteDefinitions,
  typecheckWorkflowDirectory,
  writeTypeEnvironment,
} from '@flowx/runtime'
import { openFlowxDatabase } from '@flowx/sqlite'

export const inject: string[] = []

interface Config {
  dataDir?: string
  workflowDir?: string
  types?: string[]
  typecheck?: boolean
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
  const definitions = new SqliteDefinitions(db, {
    workflowDir: config.workflowDir,
    onGraphSaved: () => {
      ctx.emit('flowx/definitions-changed')
    },
  })
  ctx.provide('definitions', definitions)
  const errors = definitions.registerDirectory(config.workflowDir)
  for (const failure of errors) {
    console.error(`[flowx] failed to register workflow ${failure.file}: ${failure.error}`)
  }
  ctx.emit('flowx/definitions-changed')

  const typeEntries = Array.isArray(config.types)
    ? config.types.filter((entry): entry is string => typeof entry === 'string')
    : []
  try {
    writeTypeEnvironment({ workflowDir: config.workflowDir, typeEntries })
    if (config.typecheck !== false) {
      const result = typecheckWorkflowDirectory(config.workflowDir)
      if (!result.ok && result.output.length > 0) {
        console.error(`[flowx] TypeScript diagnostics for workflows:\n${result.output}`)
      }
    }
  } catch (error) {
    console.error(
      `[flowx] failed to generate workflow type environment: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}
