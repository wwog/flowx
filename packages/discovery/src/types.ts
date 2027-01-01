import type { Disposer } from '@flowx/kernel'

export type Args = Record<string, unknown>
export type Approve = (title: string, detail: string, channelDetail?: string) => Promise<void>
export interface DiscoveryTool {
  name: string
  label: string
  uiLabel: string
  description: string
  readOnly: boolean
  inputSchema: Args
  execute(input: unknown, signal?: AbortSignal): Promise<{ success: boolean; text: string; image?: { data: string; mimeType: 'image/jpeg' | 'image/png' } }>
}

export interface DiscoverySession {
  instructions: string
  tools: DiscoveryTool[]
  signal: AbortSignal
}

/** A host-produced result, independent of provider tool events and assistant text. */
export interface DiscoveryCard {
  kind: string
  id: string
  title: string
  data: Args
}

/** A live, owner-bound private conversation. No account or recipient identifiers. */
export interface BoundChannel {
  name: string
  current: boolean
  signal: AbortSignal
  sendBlocked?(): string | undefined
  send(text: string, signal: AbortSignal): Promise<unknown>
}

export interface SessionOptions {
  scope: 'summary' | 'read' | 'manage'
  /** Preferred installation UI only. The scope determines access. */
  marketplaceUI?: 'card' | 'approval'
  signal: AbortSignal
  /** Provider review covers workflow/run writes. Full access covers every action. */
  approval?: 'user' | 'provider' | 'full-access'
  /** Host-provided origin used only to select the requesting private chat. */
  currentChannel?: string
  /** Supplied only by a Personal Agent turn. Only report compact summaries of dispatched or watched work. */
  personal?: {
    memoryMode?: 'auto' | 'manual' | 'local'
    overview: Record<string, unknown>
    summary(scope: 'tasks' | 'sessions'): { text: string; counts: Record<string, number>; total: number }
    organize(action: string, args: Args, approve: Approve, signal: AbortSignal): Promise<unknown>
    reports(offset: number): unknown
    watches(): unknown
    watch(scope: 'chat' | 'project', target: string, enabled: boolean, approve: Approve, signal: AbortSignal): Promise<unknown>
    control(chat: string, turn: string, action: string, text: string | undefined, approve: Approve, signal: AbortSignal): Promise<unknown>
    list(): { chat: string; turn: string | null; title: string; project: string; status: string; dispatchable: boolean }[]
    projects(): { project: string; title: string; current: boolean }[]
    create(project: string, title: string, text: string, approve: Approve, signal: AbortSignal): Promise<unknown>
    dispatch(chat: string, text: string, approve: Approve, signal: AbortSignal): Promise<unknown>
  }
  present?(card: DiscoveryCard): void
  approve(title: string, detail: string, signal: AbortSignal, channelDetail?: string): Promise<boolean>
}

export interface Contribution {
  name: string
  description: string
  /** Public JSON only. Never include configuration, credentials or private state. */
  documentation?: string
  operation?: {
    input: {
      toJSONSchema(options: { io: 'input' }): Args
      safeParse(value: unknown): { success: true; data: Args } | { success: false }
    }
    execute(input: Args, signal: AbortSignal): Promise<unknown> | unknown
  }
}

export interface DiscoveryService {
  register(resource: Contribution): Disposer
  session(options: SessionOptions): DiscoverySession
}

declare module '@flowx/kernel' {
  interface Context {
    discovery?: DiscoveryService
  }
}
