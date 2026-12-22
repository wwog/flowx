import type { Disposer } from '@flowx/kernel'

export interface Model {
  id: string
  name: string
  default: boolean
  efforts: string[]
  defaultEffort?: string
  images: boolean
}

export interface Prompt {
  cwd: string
  session?: string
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
  questions?: Question[]
}

export interface Answer {
  accept: boolean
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
  supportsMcp?: boolean
  canResume?(session: string): boolean
  modes: { id: string; name: string; hint?: string; confirmation?: string }[]
  models(): Promise<Model[]>
  /** Resolve after the terminal provider event. Reject on failure, including lost connections. */
  run(input: Prompt, sink: TurnSink): Promise<void>
}

export interface SessionQuery {
  project: string
  provider: string
  taskKey: string
}

export interface AgentCall {
  project: string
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
  runId: string
  callIndex: number
  taskKey?: string
}

export interface AgentsService {
  register(provider: AgentProvider): Disposer
  sessions(query: SessionQuery): { chat: string; title: string; running: boolean; updated: number }[]
  call(input: AgentCall, origin: Pick<WorkflowOrigin, 'runId' | 'callIndex'>, signal: AbortSignal): Promise<{
    chat: string; turn: string; text: string; reused: boolean
  }>
}

declare module '@flowx/kernel' {
  interface Context {
    agents: AgentsService
  }
}
