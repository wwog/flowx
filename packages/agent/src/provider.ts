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
  modes: { id: string; name: string }[]
  models(): Promise<Model[]>
  /** Resolve after the terminal provider event. Reject on failure, including lost connections. */
  run(input: Prompt, sink: TurnSink): Promise<void>
}

declare module '@flowx/kernel' {
  interface Context {
    agents: { register(provider: AgentProvider): Disposer }
  }
}
