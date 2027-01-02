import type { TestContext } from 'node:test'
import { mockApi, type setupClient } from './dom.ts'

// Keep the standard project, model lookup and navigation in one place. History
// is read on every reconnect so a test can change it while the chat is open.
export async function openChat(t: TestContext, mount: ReturnType<typeof setupClient>, options: {
  project: { id: string }
  chat: { id: string; provider: string }
  provider: object
  models?: object[]
  settings?: object
  plugins?: string[]
  history: () => unknown
}, route?: Parameters<typeof mockApi>[1]) {
  const { project, chat, provider, models = [], settings, plugins = [], history } = options
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], providers: [provider], tasks: [], channels: [], settings }
    if (url === '/api/agent/models/' + chat.provider) return models
    if (url === '/api/agent/chats/' + chat.id) return history()
    return route?.(url, init)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', ...plugins])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  return kernel
}
