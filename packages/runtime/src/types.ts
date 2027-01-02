import type { GraphRunTarget, SerializedError } from '@flowx/sdk'
import type { RuntimeService } from './workflows.ts'

export interface JournalEvent {
  runId: string
  seq: number
  ts: string
  type: string
  data: Record<string, unknown>
}

export type NewJournalEvent = Pick<JournalEvent, 'type' | 'data'>

export interface RunStore {
  /** Append events atomically and assign per-run monotonically increasing seq. */
  append(runId: string, events: NewJournalEvent[]): JournalEvent[]
  /** Atomically append only if the current tail matches. Undefined means a stale writer. */
  appendIfSeq?(runId: string, expectedSeq: number, event: NewJournalEvent): JournalEvent | undefined
  /** All events of one run, ordered by seq. */
  read(runId: string): JournalEvent[]
  /** Ids of every run that has at least one event. */
  listRunIds(): string[]
  /** Optional index into the immutable step/waiting events. */
  findWaitRun?(waitId: string): string | undefined
  /** Optional lightweight projection for recovery and polling. */
  listSummaries?(definitionId?: string, unfinishedOnly?: boolean): RunSummary[]
  /** Select before decoding summaries. Stores without paging use the same in-memory filter. */
  summaryPage?(query: RunPageQuery): RunPage
  /** Newest starts first. No journal bodies or hydrated payloads. */
  recentRuns?(limit: number, definitionId?: string): RecentRun[]
}

export interface RecentRun {
  runId: string
  definitionId: string | null
  status: RunStatus
  createdAt: string
  updatedAt: string
}

export type RunStatus =
  | 'running'
  | 'retry_wait'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type WaitStatus = 'open' | 'resolved' | 'cancelled'

export interface WaitView {
  waitId: string
  runId: string
  callIndex: number
  node: string
  attempt: number
  payload: unknown
  responseSchema: unknown
  managed?: boolean
  status: WaitStatus
  createdAt: string
  resolvedAt?: string
  resolvedPayload?: unknown
}

export interface RunView {
  runId: string
  target?: GraphRunTarget
  definitionId: string
  workflowInstanceId: string
  revision: string
  status: RunStatus
  input: unknown
  output?: unknown
  error?: SerializedError
  /** A definitive node execution failure, eligible for an enclosing item's policy. */
  failedCallIndex?: number
  retryAt?: string
  interruption?: { callIndex: number; attempt: number; node: string; canConfirm: boolean }
  createdAt?: string
  updatedAt?: string
  callCount: number
  wait?: WaitView
  trigger?: unknown
}

export type RunSummary = Readonly<Pick<RunView,
  'runId' | 'definitionId' | 'workflowInstanceId' | 'revision' | 'status' | 'createdAt' | 'updatedAt' | 'callCount' | 'trigger' | 'target'
>>

export interface ListRunsFilter {
  definitionId?: string
  status?: RunStatus
}

export interface RunPageQuery extends ListRunsFilter {
  instanceId?: string
  trigger?: string
  search?: string
  offset: number
  limit: number
}

export interface RunPage {
  runs: RunSummary[]
  total: number
}

export interface ListWaitsFilter {
  runId?: string
  onlyOpen?: boolean
}

/** Restrictions can be added on continuation, never cleared during a run. */
export interface RunRestrictions {
  guardCommands?: boolean
}

export interface StartOptions extends RunRestrictions {
  target?: GraphRunTarget
  trigger?: unknown
  /**
   * Explicit run id, used by idempotent callers such as a durable subflow
   * node.  Starting with an id that already has a journal fails with
   * RUN_ALREADY_EXISTS.
   */
  runId?: string
}

export interface UnfinishedRun {
  runId: string
  definitionId: string
  workflowInstanceId: string
  status: 'running' | 'waiting' | 'retry_wait' | 'interrupted'
  createdAt?: string
  changedAt?: string
  triggerType?: string
  triggerId?: string
}

export type WorkflowsService = Pick<RuntimeService,
  | 'unfinished' | 'activeRuns' | 'activity' | 'running' | 'start' | 'builtin' | 'startTemporary'
  | 'resume' | 'cancel' | 'retry' | 'confirm' | 'get' | 'list' | 'listSummaries' | 'summaryPage' | 'listWaits' | 'getWait' | 'getEvents'
  | 'schedulesUsingApp' | 'takeReadyWorkflows' | 'runsUsingNodes' | 'waitForIdle'
> & Partial<Pick<RuntimeService, 'canChangePlugins'>>

declare module '@flowx/kernel' {
  interface Context {
    runStore: RunStore
    workflows: WorkflowsService
  }
}
