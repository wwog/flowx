import type { Scheduling } from './workflow-queue.ts'
import type { BoundChannel, DiscoveryCard, DiscoverySession } from '@flowx/discovery'
import type { NodeLocation } from '@flowx/sdk'
import type { Disposer } from '@flowx/kernel'
import type { Attachment } from './attachments.ts'

export interface Model {
  id: string
  name: string
  default: boolean
  efforts: string[]
  defaultEffort?: string
  serviceTiers?: { id: string; name: string; description?: string; kind?: 'fast' | 'ultrafast' }[]
  defaultServiceTier?: string | null
  images: boolean
}

export interface HistoryMessage {
  role: 'user' | 'assistant'
  text: string
}

/** Shared personal context, independent of the lifetime of any one connector. */
export interface ChannelBinding {
  readonly name: string
  readonly chat: string
  readonly project: string
  readonly space: string
  /** Independent of the route and account that originated a message. */
  readonly memoryScope: string
  readonly signal: AbortSignal
}

export const agentPolicies = ['ask', 'auto', 'full-access'] as const
export type AgentPolicy = typeof agentPolicies[number]

export interface AgentMode {
  id: string
  name: string
  hint?: string
  confirmation?: string
  /**
   * Host policy, independent of the provider's native mode id.
   * auto requires provider review before MCP writes. Full access requires a
   * confirmation and enforcement of the shared command policy before execution.
   */
  policy: AgentPolicy
}

export interface Prompt {
  cwd: string
  /** Set by the host only for interactive turns in a local project. */
  projectChat?: boolean
  /** Host-only independent goal check. Read-only, ephemeral, without delegated tools. */
  verification?: boolean
  /** Set by the host for both local and incoming turns on a communication channel. */
  channel?: ChannelBinding
  /** User-chosen assistant name for this turn. The shared channel keeps its stable identity. */
  personalName?: string
  session?: string
  /** Host-owned position before which to revert the current project thread. */
  editSession?: string
  /** Completed messages from this Flowx chat only. Never accepted from HTTP or graph inputs. */
  history?: HistoryMessage[]
  model?: string
  effort?: string
  /** Interactive speed override. null follows the provider, "default" selects standard speed. */
  serviceTier?: string | null
  mode: string
  /** Resolved by the host once per turn. Never taken from the request body. */
  policy: AgentPolicy
  text: string
  images: string[]
  /** Streamable HTTP endpoint, valid for this turn only. Never send headers to the model. */
  mcp?: RuntimeMcp
  /** In-process alternative to MCP. Valid only during run(). */
  tools?: DiscoverySession
}

export interface RuntimeMcp {
  name: string
  url: string
  headers: Record<string, string>
  labels: Record<string, string>
  writes: string[]
}

/** Display-only payload, fetched separately from the streamed transcript. */
export interface ToolDetails {
  arguments?: string
  result?: string
  /** Inline raster data URLs or base64 in output order. null marks an unsupported source. */
  images?: (string | null)[]
}

export interface FileChange {
  path: string
  added: number
  removed: number
  /** Complete, credential-free unified hunks, without file headers. Host only. */
  patch?: { kind: 'add' | 'delete' | 'update'; hunks: string; executable?: boolean }
  preview: {
    lines: (['+' | '-' | ' ', number, string] | ['gap', number])[]
    truncated?: boolean
  }
}

export interface Item {
  id: string
  type: 'message' | 'user' | 'activity' | 'plan' | 'card'
  /** Host timestamp in milliseconds for a user follow-up or assistant text. */
  sentAt?: number
  /** Local file references on an acknowledged user follow-up. */
  files?: Attachment[]
  /** Non-blocking questions on an assistant message. Secret fields must use ask(). */
  questions?: Question[]
  /** Ordered pairs for displaying a submitted async form. Model history uses text. */
  responses?: { question: string; answer: string }[]
  card?: DiscoveryCard
  text: string
  detail?: string
  /** Display headings for the run of tools starting at this item. */
  activityLabel?: { summary: string; past: string }
  /** Display-only metadata. Never include raw tool payloads or credentials. */
  tool?: {
    name: string
    /** Display name of the integration providing the tool. */
    integration?: string
    /** Only the public surface classification, never the MCP metadata. */
    surface?: 'browser' | 'computer'
    browser?: { action: string; session: string; tab?: string }
    input?: string
    result?: string
    durationMs?: number
    detailsVersion?: number
  }
  /** Only completed commentary messages are eligible for private progress updates. */
  status?: string
  phase?: 'commentary' | 'partial_answer' | 'final_answer'
  action?: {
    type: 'command' | 'read' | 'search' | 'list' | 'edit' | 'web' | 'image'
      | 'agent' | 'compact' | 'generate' | 'wait' | 'retry' | 'dynamic'
    target?: string
    path?: string
    cwd?: string
    /** Ordered actions reported for one shell invocation. Output and approval belong to the parent. */
    steps?: { type: 'read' | 'list' | 'search' | 'command'; command: string; path?: string; target?: string }[]
    durationMs?: number
    count?: number
    change?: 'add' | 'delete'
    /** Boundaries in the redacted detail for raw, moved or clipped file edits. */
    parts?: { path: string; change?: 'add' | 'delete'; start: number; end: number
      truncated?: boolean; added?: number; removed?: number }[]
    /** Wall clock time for the same generation across reconnects. */
    startedAt?: number
  }
  exitCode?: number
}

export interface Question {
  id: string
  text: string
  options?: string[]
  descriptions?: string[]
  secret?: boolean
}

export interface Approval {
  title: string
  detail: string
  itemId?: string
  questions?: Question[]
  kind?: 'command' | 'network' | 'edit' | 'permissions' | 'merge'
  /** Original command for policy checks. Never infer it from rendered text. */
  command?: string
  /** Exact directory of a simple command without additional permission grants. Host only. */
  commandCwd?: string
  /** Structured tool parameters, checked before automatic approval and never stored here. */
  toolInput?: Record<string, unknown>
  reason?: string
  /** Readable representation of detail. The original remains available for inspection. */
  summary?: string
  /** Text safe to use instead of local approval details in a linked private chat. */
  channelDetail?: string
  /** Explicit consent, even under full access. */
  manual?: boolean
  once?: boolean
  /** Only the hint is sent to clients. The provider defines the exact reusable grant. */
  session?: { key: string; hint: string }
}

export interface Answer {
  accept: boolean
  scope?: 'once' | 'session'
  answers: Record<string, string>
}

/** Per-turn snapshot, never a delta. Cached and reasoning tokens are subsets. */
export interface AgentUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens?: number
  reasoningOutputTokens?: number
  modelContextWindow?: number
  lastInputTokens?: number
  /** Only a lower bound could be established for this turn. */
  partial?: boolean
}

function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Only allow provider counters across the storage and browser boundary, not raw event payloads. */
export function normalizeAgentUsage(value: unknown): AgentUsage | undefined {
  if (!value || typeof value !== 'object' || !('inputTokens' in value) ||
    !('outputTokens' in value) || !('totalTokens' in value)) return
  const { inputTokens, outputTokens, totalTokens } = value
  if (!tokenCount(inputTokens) || !tokenCount(outputTokens) || !tokenCount(totalTokens) ||
    totalTokens !== inputTokens + outputTokens) return
  const usage: AgentUsage = { inputTokens, outputTokens, totalTokens }
  if ('cachedInputTokens' in value && tokenCount(value.cachedInputTokens) && value.cachedInputTokens <= inputTokens) {
    usage.cachedInputTokens = value.cachedInputTokens
  }
  if ('reasoningOutputTokens' in value && tokenCount(value.reasoningOutputTokens) && value.reasoningOutputTokens <= outputTokens) {
    usage.reasoningOutputTokens = value.reasoningOutputTokens
  }
  if ('modelContextWindow' in value && tokenCount(value.modelContextWindow) && value.modelContextWindow > 0) {
    usage.modelContextWindow = value.modelContextWindow
  }
  if ('lastInputTokens' in value && tokenCount(value.lastInputTokens) && value.lastInputTokens <= inputTokens) {
    usage.lastInputTokens = value.lastInputTokens
  }
  if ('partial' in value && value.partial === true) usage.partial = true
  return usage
}

export interface TurnSink {
  signal: AbortSignal
  /** A public progress heading for the current turn only. */
  activityTitle?(title: string): void
  /** First personal turn only. Suggest a short title separately from the transcript. */
  chatTitle?: { text: string; suggest(title: string): boolean }
  /** Resolve only after the active turn accepts the input. Opt in to image attachments per model. */
  setSteer?(send?: (text: string, images: string[]) => Promise<void>, supportsImages?: boolean): void
  /** Replace this turn's last usage snapshot. Missing data is distinct from zero. */
  usage?(snapshot: AgentUsage): void
  /** Switch the reviewer for subsequent steps of this turn, leaving open requests intact. */
  setAutoReview?(enable: () => Promise<void>): void
  /** A new snapshot replaces the previous one. Undo needs a patch for every file. */
  changes?(files: FileChange[]): void
  session(id: string): void
  /** Confirm the native revert before submitting the new user input. */
  reverted?(): void
  item(item: Item, details?: ToolDetails): void
  ask(request: Approval, signal: AbortSignal): Promise<Answer>
}

/** A finished turn appended to a host-recorded project session by another client. */
export interface ProjectTurn {
  session: string
  status: 'completed' | 'failed' | 'interrupted'
  input: { text: string; images: string[]; responses?: Item['responses']; followupImages?: Record<string, string[]> }
  items: Item[]
  startedAt?: number
  completedAt?: number
  durationMs?: number
}

export interface ProjectSessions {
  held(session: string): boolean
  /** When rechecking an unfinished import, the first result may finalize the same position. */
  sync(cwd: string, session: string, signal: AbortSignal, recheck: boolean): Promise<{ turns: ProjectTurn[]; occupied: boolean; inProgress?: boolean }>
  release(session: string): Promise<void>
  view(session: string, view: string, visible: boolean): void
}

export interface AgentProvider {
  id: string
  name: string
  /** Apps connector required to start a turn. Local session lookup does not need it. */
  readonly requiresApp?: string
  supportsMcp?: boolean
  supportsTools?: boolean
  /** Restore context from Flowx messages instead of a provider session handle. */
  history?: 'messages'
  /** Same display rules on replay as during streaming. May omit control-only messages. */
  messageText?(text: string, phase?: Item['phase']): string
  /** Keep a native handle for project chats. Other turns still use message history. */
  projectSessions?: boolean
  sessions?: ProjectSessions
  /** Supports editing a project turn by its saved native session. */
  projectEdits?: boolean
  /** Read a generated image at a host-recorded project turn, never a client-supplied path. */
  generatedImage?(cwd: string, session: string, item: string, signal: AbortSignal): Promise<string | undefined>
  /** Recorded order of a finished project turn and its individual shell actions. */
  activityOrder?(cwd: string, session: string, signal: AbortSignal): Promise<Pick<Item, 'id' | 'action'>[]>
  /** Optional, display-only prediction for the latest finished project turn. Never submit a turn. */
  suggestPrompt?(cwd: string, session: string, trigger: 'live' | 'catch_up', signal: AbortSignal): Promise<string | undefined>
  canResume?(session: string): boolean
  /** Default for new chats and workflow calls. Falls back to the first mode. */
  defaultChatMode?: string
  modes: AgentMode[]
  models(channel?: ChannelBinding, cwd?: string): Promise<Model[]>
  /** Resolve after the terminal provider event. Reject on failure, including lost connections. */
  run(input: Prompt, sink: TurnSink): Promise<void>
}

export interface SessionQuery {
  project?: string
  provider: string
  taskKey: string
}

export interface IssueLink {
  app: 'tapd' | 'jira'
  site: string
  project: string
  kind?: string
  id: string
  title?: string
}

export interface AgentCall {
  issue?: IssueLink
  schedule?: Scheduling
  project?: string
  provider: string
  text: string
  strategy: 'new' | 'resume' | 'reuse'
  taskKey?: string
  chat?: string
  model?: string
  effort?: string
  mode?: string
  /** Reference to the full-access confirmation for this exact graph node. */
  accessGrant?: string
  /** Optional private channel for decisions only. Never the execution chat. */
  approvalChat?: string
}

export interface WorkflowOrigin {
  nodeId?: string
  definitionId?: string
  workflowTitle?: string
  attempt?: number
  runId: string
  callIndex: number
  taskKey?: string
}

export interface AgentChannel {
  /** Connector namespace used for binding identity only. */
  space?: string
  /** Opaque, stable identifier for a channel account. Never exposed to clients. */
  spaceOwner?: string
  /** A display-safe reason the connected channel cannot send yet. */
  sendBlocked?(): string | undefined
  /** Return message IDs if the channel supports quoting a prompt. */
  send(text: string, signal: AbortSignal): Promise<void | string[]>
}

export interface ChannelMessage {
  id: string
  text: string
  /** Earliest known receipt time, before workflow routing or the ordinary message queue. */
  receivedAt?: number
  createdAt?: number
  replyTo?: string
  onAccept?(): void
  /** Fetch attachments only after reserving the turn and recording the message ID. */
  loadImages?(signal: AbortSignal): Promise<string[]>
}

/** A connector receipt, separate from model input and private replies. */
export interface ChannelWorkflowMessage {
  id: string
  action: 'sent' | 'received' | 'edited' | 'deleted'
  runId: string
  definitionId: string
  workflowTitle?: string
  text?: string
  /** Existing local blob IDs or the bytes actually sent. */
  images?: (string | Uint8Array)[]
  filename?: string
  attachmentError?: string
}

export interface AgentsService {
  runningCount(scope?: 'personal'): number
  register(provider: AgentProvider): Disposer
  requiredApp(provider: string): string | undefined
  checkWorkflow(config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>, location?: NodeLocation): string | undefined
  channelProjects(): { id: string; name: string; cwd: string; self: boolean }[]
  /** Host-only delivery handles for live private conversations. */
  boundChannels(current?: string): BoundChannel[]
  /** Commit inside the grant transaction. The returned ID identifies the delivery route, not the transcript. */
  prepareChannel(input: { name: string; title: string; project: string; provider: string }): () => string
  channelChat(binding: string): { project: string; chat: string } | undefined
  attachChannel(binding: string, signal: AbortSignal, channel: AgentChannel): {
    readonly chat: string
    received(messageId: string): boolean
    refresh(): void
    recordWorkflowMessage(message: ChannelWorkflowMessage): void
    /** With approvalOnly, reserve exact commands for the active approval before matching workflow waits. */
    respond(message: ChannelMessage, options?: { approvalOnly: boolean }): boolean
    receive(message: ChannelMessage, options?: { queued: boolean }): Promise<void>
  }
  sessions(query: SessionQuery): { chat: string; title: string; running: boolean; updated: number }[]
  call(input: AgentCall, origin: Omit<WorkflowOrigin, 'taskKey'>, signal: AbortSignal): Promise<{
    chat: string; turn: string; text: string; reused: boolean
  }>
}

declare module '@flowx/kernel' {
  interface Context {
    agents: AgentsService
  }
}
