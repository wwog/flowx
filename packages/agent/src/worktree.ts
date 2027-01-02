import { execFile } from 'node:child_process'
import { mkdtemp, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import type { TurnSink } from './provider.ts'

const exec = promisify(execFile)
const merging = new Map<string, Promise<void>>()

// Linked worktrees share a repository. Only serialize the short Git operations
// that inspect or change the checkout, never the Agent or a human decision.
async function withMergeLock<T>(repo: string, signal: AbortSignal, action: () => Promise<T>) {
  const previous = merging.get(repo)
  const slot = Promise.withResolvers<void>()
  merging.set(repo, slot.promise)
  try {
    await previous
    signal.throwIfAborted()
    return await action()
  } finally {
    if (merging.get(repo) === slot.promise) merging.delete(repo)
    slot.resolve()
  }
}

export interface Workspace {
  repo: string
  branch: string
  path: string
  base: string
  candidate?: string
  before?: string
  proposed?: string
  applying?: boolean
  merged?: string
  cleaned?: boolean
}

async function git(cwd: string, ...args: string[]) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'] as const) {
    Reflect.deleteProperty(env, key)
  }
  const { stdout } = await exec('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Flowx Agent', '-c', 'user.email=agent@flowx.local', ...args],
    { cwd, env, timeout: 60000, maxBuffer: 512 * 1024, encoding: 'utf8' })
  return stdout.trimEnd()
}

async function repository(cwd: string) {
  return realpath(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
}

async function target(cwd: string) {
  const root = await git(cwd, 'rev-parse', '--show-toplevel')
  if (await realpath(root) !== cwd) throw new Error('请将 Git 仓库根目录添加为智能体项目')
  const repo = await repository(cwd)
  const branch = await git(cwd, 'symbolic-ref', '--quiet', 'HEAD')
  if (!branch.startsWith('refs/heads/')) throw new Error('请先切换到本地分支')
  return { repo, branch, head: await git(cwd, 'rev-parse', 'HEAD') }
}

export async function prepare(cwd: string, original?: Workspace): Promise<Workspace> {
  const { repo, branch, head } = await target(cwd)
  if (original) {
    if (original.repo !== repo || original.branch !== branch || !original.merged) throw new Error('原修复的仓库或分支已变化')
    await git(cwd, 'merge-base', '--is-ancestor', original.merged, head)
      .catch(() => { throw new Error('当前分支不包含原修复提交') })
  }
  const parent = await realpath(tmpdir())
  if (parent === cwd || parent.startsWith(cwd + sep)) throw new Error('临时目录必须位于项目以外')
  const path = await mkdtemp(join(parent, 'flowx-agent-'))
  await git(cwd, 'worktree', 'add', '--detach', path, head)
  return { repo, branch, path, base: head }
}

async function verifyTarget(cwd: string, ws: Workspace) {
  const current = await target(cwd)
  if (current.repo !== ws.repo || current.branch !== ws.branch) throw new Error('目标仓库或分支已变化，已保留 worktree')
  if (await git(cwd, 'status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('目标工作区有未提交的改动，已保留 worktree')
  }
  return current.head
}

export async function review(cwd: string, ws: Workspace, sink: TurnSink, record: () => void,
  { undo, automatic }: { undo: boolean; automatic: boolean }) {
  const { path, base } = ws
  const { signal } = sink
  signal.throwIfAborted()
  if (await realpath(path) !== path || await git(path, 'rev-parse', '--show-toplevel') !== path || await repository(path) !== ws.repo ||
      await git(path, 'rev-parse', 'HEAD') !== base || await git(path, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'HEAD') {
    throw new Error('智能体改变了工作区或提交，需人工核对')
  }
  await git(path, 'add', '--all')
  const tree = await git(path, 'write-tree')
  if (tree === await git(path, 'rev-parse', 'HEAD^{tree}')) {
    if (undo) throw new Error('没有可撤回的改动')
  } else {
    const message = undo ? 'Flowx 智能体撤回' : 'Flowx 智能体修复'
    await git(path, 'diff', '--cached', '--check', base)
    // Keep the candidate reachable in the linked worktree even on refusal or crash.
    await git(path, 'commit', '-m', message)
    const candidate = ws.candidate = await git(path, 'rev-parse', 'HEAD')
    record()
    async function propose() {
      const before = ws.before = await verifyTarget(cwd, ws)
      let proposed = candidate
      if (before !== base) {
        await git(cwd, 'merge-base', '--is-ancestor', base, before)
        const integrated = await git(cwd, 'merge-tree', '--write-tree', before, candidate)
          .catch(() => { throw new Error('与目标分支冲突，已保留 worktree') })
        proposed = await git(cwd, 'commit-tree', integrated, '-p', before, '-m', message)
      }
      ws.proposed = proposed
      record()
      await git(cwd, 'diff', '--check', before, proposed)
      const diff = await git(cwd, 'diff', '--no-color', '--no-ext-diff', '--no-textconv', before, proposed)
      if (!diff) throw new Error('目标分支上没有可合并的差异')
      return { before, proposed, diff, summary: await git(cwd, 'diff', '--stat', before, proposed) }
    }
    type Proposal = Awaited<ReturnType<typeof propose>>
    async function confirm({ before, proposed, diff, summary }: Proposal) {
      signal.throwIfAborted()
      const answer = await sink.ask({
        kind: 'merge', title: undo ? '确认合并撤回改动' : '确认合并修复',
        reason: ws.branch.slice(11) + ' · ' + before.slice(0, 10) + ' → ' + proposed.slice(0, 10),
        summary, detail: diff,
      }, signal)
      signal.throwIfAborted()
      if (!answer.accept) throw new Error('已拒绝合并，保留 worktree')
    }
    async function apply({ before, proposed }: Proposal) {
      if (await verifyTarget(cwd, ws) !== before) throw new Error('审批后目标提交已变化，已保留 worktree')
      signal.throwIfAborted()
      // Once Git starts, observe the actual outcome even if cancellation arrives.
      ws.applying = true
      record()
      await git(cwd, 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', proposed)
      if (await git(cwd, 'rev-parse', 'HEAD') !== proposed) throw new Error('请核实目标分支的合并结果')
      ws.applying = false
      ws.merged = proposed
      record()
    }
    if (automatic) {
      await withMergeLock(ws.repo, signal, async () => {
        const proposal = await propose()
        await confirm(proposal)
        await apply(proposal)
      })
    } else {
      const proposal = await withMergeLock(ws.repo, signal, propose)
      await confirm(proposal)
      await withMergeLock(ws.repo, signal, () => apply(proposal))
    }
  }
  // Never force-remove unexpected edits or untracked files.
  await git(cwd, 'worktree', 'remove', path).then(() => { ws.cleaned = true }, () => { ws.cleaned = false })
  record()
}
