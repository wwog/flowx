import type { GraphRunTarget, SerializedError } from '@flowx/sdk'
import type { TriggerPause } from './definitions.ts'

export interface JournalEvent {
  runId: string
  seq: number
  ts: string
  type: string
  data: Record<string, unknown>
}

export interface NewJournalEvent {
  type: string
  data: Record<string, unknown>
}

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
  listSummaries?(definitionId?: string): RunSummary[]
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
  'runId' | 'definitionId' | 'revision' | 'status' | 'createdAt' | 'updatedAt' | 'callCount' | 'trigger' | 'target'
>>

export interface ListRunsFilter {
  definitionId?: string
  status?: RunStatus
}

export interface ListWaitsFilter {
  runId?: string
  onlyOpen?: boolean
}

export interface StartOptions {
  target?: GraphRunTarget
  trigger?: unknown
  /**
   * Explicit run id, used by idempotent callers such as a durable subflow
   * node.  Starting with an id that already has a journal fails with
   * RUN_ALREADY_EXISTS.
   */
  runId?: string
}

export interface WorkflowsService {
  activity(): Record<'running' | 'waiting' | 'retry_wait' | 'interrupted', number>
  start(definitionId: string, input?: unknown, options?: StartOptions): Promise<{ runId: string }>
  resume(waitId: string, payload: unknown, key?: symbol): Promise<{ runId: string }>
  cancel(runId: string, reason?: string): Promise<void>
  /** Only valid for a run in state `interrupted`. */
  retry(runId: string, expected: { callIndex: number; attempt: number }): Promise<void>
  /** Supply a verified external result without re-executing the action. */
  confirm(runId: string, callIndex: number, attempt: number, output: unknown): Promise<void>
  get(runId: string): Promise<RunView | undefined>
  list(filter?: ListRunsFilter): Promise<RunView[]>
  listSummaries(filter?: ListRunsFilter): Promise<RunSummary[]>
  listWaits(filter?: ListWaitsFilter): Promise<WaitView[]>
  getWait(waitId: string): Promise<WaitView | undefined>
  getEvents(runId: string): Promise<JournalEvent[]>
  /** Enabled canvas automations that will be turned off when this app is disconnected. */
  schedulesUsingApp(id: string): { id: string; title: string }[]
  takeReadyWorkflows(restored: TriggerPause): { id: string; title: string }[]
  /** Pinned revisions that can still call one of these types. Unknown revisions block unloading. */
  runsUsingNodes(types: ReadonlySet<string>): RunSummary[] | undefined
  canChangePlugins?(unloading?: ReadonlySet<string>): boolean
  /** Wait for all drivers, or just the specified runs, to finish. */
  waitForIdle(runIds?: ReadonlySet<string>, signal?: AbortSignal): Promise<void>
}

declare module '@flowx/kernel' {
  interface Context {
    runStore: RunStore
    workflows: WorkflowsService
  }
}
