import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { api } from './client.modules/ui.js'
import { AgentSettings } from './client.modules/settings.js'
import { mountIssueTasks } from './client.modules/tasks.js'
import { Agent } from './client.modules/agent.js'
import { css } from './client.modules/style.js'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  const state = { drafts: new Map() }
  const festivals = {
    subscribe: listener => ctx.on('festivals/change', listener),
    snapshot: () => ctx.get('festivals')?.current(),
  }
  ctx.provide('agent.openStep', async step => {
    const target = await api('/tasks/step', step)
    if (ctx.shell.activeView() === 'main') ctx.shell.navigate('agent', target)
  })
  ctx.provide('agent.issueTasks', (node, issue) => mountIssueTasks(node, issue, ctx.shell))
  ctx.shell.registerSettings('agent', 'Agent 设置', 'M4 5h16v14H4zM8 9l3 3-3 3m5 0h3', () => {
    const node = document.createElement('div')
    node.style.width = '100%'
    const root = createRoot(node)
    root.render(h(AgentSettings, { shell: ctx.shell, css, FilePicker: ctx.get('filePicker') }))
    return { node, dispose: () => root.unmount() }
  })
  ctx.shell.registerPage({
    id: 'agent', label: 'Agent', order: -1, sidebar: true,
    iconPath: 'M8 9l3 3-3 3m5 0h3M8 3h8a5 5 0 0 1 5 5v7a5 5 0 0 1-5 5H8l-5 2V8a5 5 0 0 1 5-5Z',
  }, ({ sidebar, target }) => {
    if (target?.project || target?.chat) state.selection = { project: target.project, chat: target.chat, turn: target.turn, section: 'project' }
    const node = document.createElement('div')
    node.className = 'fx-agent'
    const root = createRoot(node)
    root.render(h(Agent, { sidebar, shell: ctx.shell, state, css, festivals, FilePicker: ctx.get('filePicker') }))
    return { node, dispose: () => root.unmount() }
  })
}
