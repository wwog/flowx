import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface PluginState {
  disabled: string[]
  removed: string[]
}

export function readPluginState(dataDir: string): PluginState {
  const file = join(dataDir, 'plugin-state.json')
  if (!existsSync(file)) return { disabled: [], removed: [] }
  const state = JSON.parse(readFileSync(file, 'utf8'))
  for (const names of [state?.disabled, state?.removed]) {
    if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) {
      throw new Error(`Invalid plugin state in ${file}`)
    }
  }
  return state
}

export function writePluginState(dataDir: string, state: PluginState): void {
  const file = join(dataDir, 'plugin-state.json')
  writeFileSync(file + '.tmp', JSON.stringify(state, null, 2) + '\n')
  renameSync(file + '.tmp', file)
}
