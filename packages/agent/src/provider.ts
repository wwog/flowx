import type { Disposer } from '@flowx/kernel'

export interface Model {
  id: string
  name: string
  default: boolean
  efforts: string[]
  defaultEffort?: string
  images: boolean
}

export interface HistoryMessage {
  role: 'user' | 'assistant'
  text: string
}

/** Stable only while this channel is attached. A reconnect creates a new binding. */
export interface ChannelBinding {
  readonly name: string
  readonly chat: string
  readonly project: string
  readonly space?: string
  readonly spaceOwner?: string
  /** Opaque host identity for this channel, account and project. */
  readonly memoryScope: string
  readonly signal: AbortSignal
}

export interface Prompt {
  cwd: string
  /** Set by the host for both local and incoming turns on a communication channel. */
  channel?: ChannelBinding
  session?: string
  /** Completed messages from this Flowx chat only. Never accepted from HTTP or graph inputs. */
  history?: HistoryMessage[]
  model?: string
  effort?: string
  mode: string
  text: string
  images: string[]
  /** Streamable HTTP endpoint, valid for this turn only. Never send headers to the model. */
  mcp?: RuntimeMcp
}

export interface RuntimeMcp {
  name: string
  url: string
  headers: Record<string, string>
  labels: Record<string, string>
}

export interface Item {
  id: string
  type: 'message' | 'activity' | 'plan'
  text: string
  detail?: string
  status?: string
  phase?: 'commentary' | 'partial_answer' | 'final_answer'
  action?: {
    type: 'command' | 'read' | 'search' | 'list' | 'edit' | 'web' | 'image'
    target?: string
    path?: string
  }
  exitCode?: number
}

export interface Question {
  id: string
  text: string
  options?: string[]
  secret?: boolean
}

export interface Approval {
  title: string
  detail: string
  itemId?: string
  questions?: Question[]
  kind?: 'command' | 'network' | 'edit' | 'permissions' | 'merge'
  reason?: string
  /** Readable representation of detail. The original remains available for inspection. */
  summary?: string
  once?: boolean
  /** Only the hint is sent to clients. The provider defines the exact reusable grant. */
  session?: { key: string; hint: string }
}

export interface Answer {
  accept: boolean
  scope?: 'once' | 'session'
  answers: Record<string, string>
}

export interface TurnSink {
  signal: AbortSignal
  session(id: string): void
  item(item: Item): void
  ask(request: Approval, signal: AbortSignal): Promise<Answer>
}

export interface AgentProvider {
  id: string
  name: string
  /** Apps connector required to start a turn. Local session lookup does not need it. */
  readonly requiresApp?: string
  supportsMcp?: boolean
  /** Only for tools the provider subjects to its own approval policy before dispatch. */
  reviewsMcpTool?(mode: string, name: string): boolean
  /** Restore context from Flowx messages instead of a provider session handle. */
  history?: 'messages'
  canResume?(session: string): boolean
  /** Manual chats only. Workflow calls default to the first mode. */
  defaultChatMode?: string
  modes: { id: string; name: string; hint?: string; confirmation?: string }[]
  models(channel?: ChannelBinding): Promise<Model[]>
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
  worktree?: boolean
  project?: string
  provider: string
  text: string
  strategy: 'new' | 'resume' | 'reuse'
  taskKey?: string
  chat?: string
  model?: string
  effort?: string
  mode?: string
}

export interface WorkflowOrigin {
  definitionId?: string
  workflowTitle?: string
  attempt?: number
  runId: string
  callIndex: number
  taskKey?: string
}

export interface AgentChannel {
  /** Opt in to a durable provider project rooted in the selected Flowx directory. */
  space?: string
  /** Opaque, stable identifier for a channel account. Never exposed to clients. */
  spaceOwner?: string
  /** A display-safe reason the connected channel cannot send yet. */
  sendBlocked?(): string | undefined
  send(text: string, signal: AbortSignal): Promise<void>
}

export interface ChannelMessage {
  id: string
  text: string
  onAccept?(): void
  /** Fetch attachments only after reserving the turn and recording the message ID. */
  loadImages?(signal: AbortSignal): Promise<string[]>
}

export interface AgentsService {
  register(provider: AgentProvider): Disposer
  requiredApp(provider: string): string | undefined
  checkWorkflow(config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>): string | undefined
  channelProjects(): { id: string; name: string; cwd: string; self: boolean }[]
  /** Validate before showing a QR code. Invoke the returned function inside the grant transaction. */
  prepareChannel(input: { name: string; title: string; project: string; provider: string; mode: string }): () => string
  attachChannel(chat: string, signal: AbortSignal, channel: AgentChannel): {
    received(messageId: string): boolean
    refresh(): void
    receive(message: ChannelMessage): Promise<void>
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
