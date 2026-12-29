import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@flowx/kernel'
import { development } from './providers/plugins.ts'

const skills = {
  'flowx-overview': 'Host features, apps and status',
  'app-usage': 'Use bound Apps and plugin nodes for live data, one-off queries and temporary workflows',
  'workflow-development': 'Build and validate workflows, edges and templates',
  'plugin-development': 'Develop and test external plugins with local sources and templates',
  'workflow-debugging': 'Debug, inspect waits and resume runs',
}
const templates = {
  'node-plugin': ['plugin.json', 'index.mjs'],
  'page-plugin': ['plugin.json', 'client.js'],
  'mixed-plugin': ['plugin.json', 'index.mjs', 'client.js'],
}
const references = { node: 'Node contract', client: 'Page components, view cache and lifecycle', lifecycle: 'Plugin lifecycle', storage: 'Runtime storage' }
const root = 'plugin-development/'

// The CLI ships exactly the resources reachable through discovery.
export const skillFiles = [
  ...Object.keys(skills).map(name => name + '/SKILL.md'),
  ...Object.keys(references).map(name => root + 'references/' + name + '.md'),
  ...Object.entries(templates).flatMap(([name, files]) => files.map(file => root + 'templates/' + name + '/' + file)),
]

// Only these release files are addressable. Never turn caller-supplied IDs into paths.
function read(path: string) {
  return readFileSync(join(import.meta.dirname, '../skills', path), 'utf8')
}

export function guides(ctx: Context) {
  return [
    ...Object.entries(skills).map(([name, description]) => ({
      id: 'skill:' + name, description,
      read: () => ({ content: read(name + '/SKILL.md'),
        ...(name === 'plugin-development' && { sourceRoot: development(ctx)?.sourceRoot, hostPlatform: development(ctx)?.hostPlatform }) }),
    })),
    ...Object.entries(references).map(([name, description]) => ({
      id: 'reference:' + name, description,
      read: () => ({ content: read(root + 'references/' + name + '.md') }),
    })),
    ...Object.entries(templates).map(([name, files]) => ({
      id: 'template:' + name, description: 'Plugin template ' + name,
      read: () => ({ files: Object.fromEntries(files.map(file => [file, read(root + 'templates/' + name + '/' + file)])) }),
    })),
  ]
}
