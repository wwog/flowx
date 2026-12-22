import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { Agent } from './client.modules/agent.js'
import { css } from './client.modules/style.js'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  const state = { drafts: new Map() }
  ctx.shell.registerPage({
    id: 'agent', label: 'Agent', order: 3, sidebar: true,
    iconPath: 'M8 9l3 3-3 3m5 0h3M8 3h8a5 5 0 0 1 5 5v7a5 5 0 0 1-5 5H8l-5 2V8a5 5 0 0 1 5-5Z',
  }, ({ sidebar }) => {
    const node = document.createElement('div')
    node.className = 'fx-agent'
    const root = createRoot(node)
    root.render(h(Agent, { sidebar, shell: ctx.shell, state, css }))
    return { node, dispose: () => root.unmount() }
  })
}
