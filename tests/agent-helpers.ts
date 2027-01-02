import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from './helpers.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import type { DiscoveryTool } from '../packages/discovery/src/types.ts'
import type { TestHost } from './host-helpers.ts'

export async function actionCatalog(search: DiscoveryTool) {
  const items: { id: string }[] = []
  for (;;) {
    const result = await search.execute({ kind: 'action', offset: items.length })
    assert.equal(result.success, true, result.text)
    const page = JSON.parse(result.text)
    items.push(...page.items)
    if (page.nextOffset === undefined) return items
    assert.ok(page.items.length)
    assert.equal(page.nextOffset, items.length)
  }
}

export function codexOptions(fixture = 'agent-server') {
  const binary = join(makeTempDir('codex-'), 'codex.mjs')
  writeFileSync(binary, readFileSync('tests/fixtures/' + fixture + '.mjs'), { mode: 0o700 })
  return {
    enabledPlugins: ['flowx-server', 'flowx-agent', 'flowx-agent-codex'],
    plugins: { 'flowx-agent-codex': { binary } },
  }
}

export function agentRequest(host: TestHost, path = '', body?: unknown) {
  return host.url('/api/agent' + path, body === undefined ? {} :
    { headers: { 'x-flowx-agent': '1' }, method: 'POST', body })
}

export async function agentJson(host: TestHost, path = '', body?: unknown) {
  const res = await agentRequest(host, path, body)
  const data = await res.json()
  assert.equal(res.status, 200, JSON.stringify(data))
  return data
}

export async function gitProject(h: TestHost) {
  const cwd = makeTempDir('worktree-repo-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  const file = join(cwd, 'file')
  writeFileSync(file, 'old\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  const project = (await agentJson(h, '/projects', { cwd })).id
  const bindings = { tapd: { site: '', key: '42', name: 'Test' } }
  openFlowxDatabase(h.dataDir).prepare('UPDATE agent_projects SET bindings=? WHERE id=?').run(JSON.stringify(bindings), project)
  return { cwd, git, file, project }
}
