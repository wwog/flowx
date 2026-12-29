import type { AgentUsage, ChannelBinding, Model } from '@flowx/agent'
import type { PluginStorage } from '@flowx/kernel'
import type { Connection, Payload } from './rpc.ts'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface ChannelOptions {
  channelThreadTurns?: number
  channelThreadKeep?: number
}

export function channelHome(dataDir: string, { space, memoryScope }: Pick<ChannelBinding, 'space' | 'memoryScope'>) {
  if ((space !== undefined && !/^[a-z][a-z0-9_-]{0,63}$/.test(space)) || !/^[0-9a-f]{64}$/.test(memoryScope)) {
    throw new Error('无效的 Codex 通讯目录')
  }
  const local = process.env.CODEX_HOME || join(homedir(), '.codex')
  let path = realpathSync(dataDir)
  for (const part of ['codex', 'messaging', space ?? 'ephemeral', memoryScope]) {
    path = join(path, part)
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
    if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) {
      throw new Error('Codex 通讯目录必须是独立的本地目录')
    }
  }
  if ((existsSync(local) && realpathSync(local) === path) ||
      readdirSync(path, { withFileTypes: true }).some(entry => entry.isSymbolicLink() || entry.name === 'auth.json')) {
    throw new Error('Codex 通讯目录不能共用登录文件或记忆目录')
  }
  return path
}

export function channelModels(models: Model[]) {
  // Compare numeric releases first. Catalog order breaks remaining ties.
  const rank = (model: Model) => {
    const version = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/i.exec(model.id)
    return [Number(version?.[1] ?? 0), Number(version?.[2] ?? 0), Number(model.efforts.includes('medium')),
      Number(!/-(mini|nano|spark)(-|$)/i.test(model.id)), Number(!!model.default)]
  }
  const selected = models.toSorted((a, b) => {
    const left = rank(a)
    return rank(b).map((value, i) => value - left[i]).find(Boolean) ?? 0
  })[0]
  return models.map(m => ({ ...m, default: m === selected,
    defaultEffort: m.efforts.includes('medium') ? 'medium' : m.defaultEffort ?? m.efforts[0] }))
}

interface Space {
  projectId: string
  // Newest first. Only IDs returned by this provider's thread/start are eligible.
  threads: string[]
  active?: { chat: string; threadId: string; turnId: string; turns: number; usage?: AgentUsage }
}

export async function channelProject(rpc: Connection, storage: PluginStorage, binding: ChannelBinding,
  cwd: string, options: ChannelOptions) {
  const { channelThreadTurns = 32, channelThreadKeep = 10 } = options
  if (!Number.isSafeInteger(channelThreadTurns) || channelThreadTurns < 1 ||
      !Number.isSafeInteger(channelThreadKeep) || channelThreadKeep < 1) {
    throw new Error('请检查 Codex 通讯会话的线程轮数和保留数量')
  }
  if (!binding.space || !/^[a-z][a-z0-9_-]{0,63}$/.test(binding.space)) throw new Error('无效的通讯项目名称')
  const key = 'flowx:native:' + binding.space + ':' + binding.memoryScope
  const saved = storage.get(key) as Space | undefined
  const { project } = saved
    ? await rpc.call('project/read', { projectId: saved.projectId })
    : await rpc.call('project/create', { name: binding.space, roots: [{ path: cwd }],
      metadata: { flowx: key }, idempotencyKey: key })
  if (!project?.id || (saved && project.id !== saved.projectId) || project.metadata?.flowx !== key ||
      project.roots?.length !== 1 || project.roots[0].path !== cwd) {
    throw new Error('Codex 通讯项目或工作目录不匹配，已停止发送')
  }
  const state: Space = saved ?? { projectId: project.id, threads: [] }
  const { projectId, active } = state
  function save() {
    binding.signal.throwIfAborted()
    storage.set(key, state)
  }
  function belongs(t: Payload) {
    return t.projectId === projectId && t.ephemeral === false && t.cwd === cwd &&
      !t.parentThreadId && !t.attachedToThreadId && !t.forkedFromId
  }
  // A user can move, archive or open a thread in Codex independently of Flowx.
  async function listed(threads: string[]) {
    const statuses = new Map<string, string>()
    for (let i = 0; i < threads.length; i += 100) {
      const ids = threads.slice(i, i + 100)
      let cursor: string | undefined
      do {
        const page = await rpc.call('thread/list', { projectId, cwd, includedThreadIds: ids, cursor,
          sourceKinds: ['appServer', 'vscode', 'cli', 'unknown'], currentAccountOnly: true,
          modelProviders: [], archived: false, useStateDbOnly: true, limit: 100 })
        for (const t of page.data) {
          if (ids.includes(t.id) && belongs(t)) statuses.set(t.id, t.status?.type)
        }
        cursor = page.nextCursor
      } while (cursor)
    }
    return statuses
  }
  const idle = (status?: string) => status === 'idle' || status === 'notLoaded'
  let resume: string | undefined
  if (active?.chat === binding.chat &&
      active.turns < channelThreadTurns && state.threads[0] === active.threadId &&
      idle((await listed([active.threadId])).get(active.threadId))) {
    const { data } = await rpc.call('thread/turns/list', {
      threadId: active.threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
    })
    if (data[0]?.id === active.turnId && data[0].status === 'completed') resume = active.threadId
    else state.threads.shift() // Another client continued this thread. Leave it alone.
  }
  return {
    resume, projectId,
    usage: resume ? active?.usage : undefined,
    async begin(thread: Payload) {
      if (!thread.id || !belongs(thread) || !idle(thread.status?.type) || (resume && thread.id !== resume)) {
        throw new Error('Codex 未确认通讯项目的持久线程，已停止发送')
      }
      // Never resume a partially recorded, cancelled or failed turn after a restart.
      delete state.active
      if (!resume) state.threads.unshift(thread.id)
      save()
      await rpc.call('thread/memoryMode/set', { threadId: thread.id, mode: 'enabled' })
    },
    async complete(threadId: string, turnId: string, usage?: AgentUsage) {
      state.active = { chat: binding.chat, threadId, turnId, turns: resume && active ? active.turns + 1 : 1 }
      if (usage) state.active.usage = usage
      save()
      if (state.threads.length <= channelThreadKeep) return
      // Keep failed cleanups in the registry for the next turn. Never retry the message.
      const old = await listed(state.threads.slice(1)).catch(() => undefined)
      if (!old) return
      state.threads = state.threads.filter(id => id === threadId || old.has(id))
      save()
      for (const id of state.threads.slice(channelThreadKeep).reverse()) {
        if (id === threadId || !idle(old.get(id))) continue
        try {
          await rpc.call('thread/archive', { threadId: id }, 2500)
        } catch { break }
        state.threads = state.threads.filter(t => t !== id)
        save()
      }
    },
  }
}
