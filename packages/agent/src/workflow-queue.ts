import { z } from '@flowx/sdk'
import { HttpError } from '@flowx/server'
import { issueKey, type TaskOrigin } from './tasks.ts'
import type { Active } from './turns.ts'

export const scheduling = z.strictObject({
  concurrency: z.number().int().min(1).max(8).default(1).meta({ title: '并发数', description: '可同时运行 1 到 8 个任务' }),
  maxQueued: z.number().int().min(0).max(1000).default(32).meta({ title: '最多等待数', description: '不含执行中的任务，填 0 表示忙时立即失败' }),
  worktree: z.boolean().default(false).meta({ title: '使用独立 Git worktree' }),
})

export type Scheduling = z.infer<typeof scheduling>

// Scheduled calls to the same checkout share one FIFO across workflow runs.
// Respect the limits of jobs already running, even across different revisions.
function slots(project: string) {
  const issues = new Set<string>()
  let limit = Infinity
  let count = 0
  return {
    get count() { return count },
    take(origin: TaskOrigin) {
      const key = origin.issue && issueKey(origin.issue)
      limit = Math.min(limit, project && !origin.worktree ? 1 : origin.schedule!.concurrency)
      if (count >= limit || (key && issues.has(key))) return false
      if (key) issues.add(key)
      count++
      return true
    },
  }
}

export function workflowQueues() {
  const projects = new Map<string, Set<Active>>()

  // Check capacity before allocating a chat or recording a turn.
  function admit(project: string, origin: TaskOrigin) {
    const queue = projects.get(project) ?? new Set<Active>()
    const available = slots(project)
    for (const job of queue) {
      if (job.turn.status === 'queued') break
      available.take(job.origin!)
    }
    const waiting = queue.size - available.count
    const ready = waiting === 0 && available.take(origin)
    if (!ready && waiting >= origin.schedule!.maxQueued) {
      throw new HttpError(409, 'BUSY', '工作流调度已达等待上限')
    }
    return (job: Active) => {
      projects.set(project, queue.add(job))
      if (ready) job.launch()
    }
  }

  function detach(job: Active) {
    const project = job.entry.project
    const queue = projects.get(project)
    if (queue?.delete(job) && !queue.size) projects.delete(project)
  }

  function dispatch(project: string) {
    const queue = projects.get(project)
    if (!queue) return
    const available = slots(project)
    for (const job of queue) {
      if (!available.take(job.origin!)) break
      if (job.turn.status === 'queued') job.launch()
    }
  }

  return { admit, detach, dispatch }
}
