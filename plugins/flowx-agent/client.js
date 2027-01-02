import { t } from './client.modules/locale.js'
import { createElement as h, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { api, PreviewContext } from './client.modules/ui.js'
import { ModeConfirmation } from './client.modules/pickers.js'
import { WikiSettings } from './client.modules/wiki.js'
import { AgentSettings } from './client.modules/settings.js'
import { mountIssueTasks, scheduleSummary } from './client.modules/tasks.js'
import { TaskCenter } from './client.modules/center.js'
import { Agent } from './client.modules/agent.js'
import { personalProfile, randomPrompt } from './client.modules/personal.js'
import { css } from './client.modules/style.js'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  const profile = personalProfile(ctx)
  const state = { drafts: new Map(), storage: ctx.storage }
  const personal = { drafts: new Map(), storage: ctx.storage, selection: {}, personal: true }
  let restoring
  async function restoreView() {
    const view = await ctx.storage.get('view').catch(() => null)
    // Only navigation IDs survive a restart. Prompts and turn jumps belong to one visit.
    const { section, project, chat, provider } = view ?? {}
    state.selection = state.savedSelection = { section, project, chat, provider }
    state.folds = { openProjects: view?.openProjects ?? {}, more: view?.more ?? {}, recentOpen: view?.recentOpen !== false }
  }
  ctx.provide('workbench.nodes.flowx-agent', {
    summary(node) {
      if (node.type === 'agent.queue') return scheduleSummary(node.config)
    },
  })
  ctx.provide('agent.projectDirectory', () => state.directory)
  let nextDraft = 0
  // Keep the grid tracks for scroll restoration, without retaining a source,
  // an in-flight read or the viewer portal while the cached page is detached.
  function Placeholders({ images, renderThumbnail, inline }) {
    const Preview = ctx.get('mediaPreview')
    return Preview && h(Preview, { images: images.map(({ alt }) => ({ alt })), renderThumbnail, inline })
  }
  function MediaProvider({ children, visit }) {
    const preview = useSyncExternalStore(listener => {
      const off = ctx.on('modules-changed', listener)
      visit.addEventListener('abort', listener, { once: true })
      return () => { off(); visit.removeEventListener('abort', listener) }
    }, () => {
      const Preview = ctx.get('mediaPreview')
      return visit.aborted && Preview ? Placeholders : Preview
    })
    return h(PreviewContext.Provider, { value: preview }, children)
  }
  const festivals = {
    subscribe: listener => ctx.on('festivals/change', listener),
    snapshot: () => ctx.get('festivals')?.current(),
    replay: () => ctx.get('festivals')?.replay(),
  }
  const resources = {
    subscribe: listener => ctx.on('modules-changed', listener),
    snapshot: () => ctx.get('resourceBrowser'),
    subscribeBrowser(listener) {
      const off = ctx.on('agent.browser.ready', listener)
      const modules = ctx.on('modules-changed', listener)
      return () => { off(); modules() }
    },
    browserAgent: () => ctx.get('agent.browser'),
  }
  const details = new Map()
  const listeners = new Set()
  let selected
  function current(id) {
    if (selected === id) return
    selected = id
    for (const notify of listeners) notify()
  }
  const conversations = {
    subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify) },
    snapshot: () => selected,
    open(chat, turn) {
      const browser = resources.snapshot()
      if (!browser?.openTab) return ctx.shell.navigate('agent', { chat: chat.id, turn })
      ctx.shell.closeSidebar()
      const existing = details.get(chat.id)
      if (existing) return existing.jump(turn)
      const child = { selection: { chat: chat.id, turn, detail: true }, drafts: new Map(), storage: ctx.storage }
      const page = chatPage(child)
      let controller
      const handle = browser.openTab({
        icon: 'chat', title: chat.title || t('聊天'),
        mount(rename) {
          child.detail = { rename, open() {
            handle.close()
            ctx.shell.navigate('agent', { chat: chat.id, turn: child.selection.turn })
          } }
          return {
            node: page.node,
            visible(value) {
              if (!value) {
                if (selected === chat.id) current()
                controller?.abort()
                controller = undefined
              } else if (!controller) {
                controller = new AbortController()
                current(chat.id)
                page.activate({ signal: controller.signal })
              }
            },
            dispose() {
              this.visible(false)
              details.delete(chat.id)
              page.dispose()
            },
          }
        },
      })
      details.set(chat.id, { close: handle.close, jump(next) {
        if (next) child.selection = { chat: chat.id, turn: next, detail: true }
        const active = controller
        handle.show()
        if (active && next) page.activate({ signal: active.signal })
      } })
    },
  }
  ctx.effect(() => () => { for (const tab of [...details.values()]) tab.close() })
  ctx.provide('agent.confirmWorkflowAccess', async (owner, workflow, option) => {
    if (!owner.isConnected) return
    if (workflow.project.includes('{{')) throw new Error(t('完全访问需要固定项目。请先选择本地项目或将项目留空。'))
    const doc = owner.ownerDocument
    const mount = doc.createElement('div')
    mount.className = 'fx-agent'
    mount.style.display = 'contents'
    doc.body.append(mount)
    const root = createRoot(mount)
    const accepted = await new Promise(resolve => {
      const observer = new doc.defaultView.MutationObserver(() => {
        if (!owner.isConnected) finish(false)
      })
      function finish(result) {
        observer.disconnect()
        resolve(result)
      }
      observer.observe(doc.body, { childList: true, subtree: true })
      root.render(h('div', null, h('style', null, css), h(ModeConfirmation, {
        option, workflow, trigger: { current: owner }, close: () => finish(false), change: () => finish(true),
      })))
    })
    root.unmount()
    mount.remove()
    if (!accepted || !owner.isConnected) return
    const { definitionId, nodeId, provider, project } = workflow
    const result = await api('/workflow-access', { definitionId, nodeId, provider, project, mode: option.id, confirmed: true })
    return result.accessGrant
  })
  ctx.provide('agent.openStep', async step => {
    const target = await api('/tasks/step', step)
    if (ctx.shell.activeView() === 'main') ctx.shell.navigate('agent', target)
  })
  ctx.provide('agent.workflows', () => ctx.shell.navigate('settings', { section: 'personal-agent' }))
  ctx.provide('agent.issueTasks', (node, issue) => mountIssueTasks(node, issue, ctx.shell))
  ctx.shell.registerSettings('personal-agent', 'Personal Agent', 'M5 4h14v16H5zM9 4v16m3-11h4m-4 4h4', () => {
    const node = document.createElement('div')
    node.style.width = '100%'
    const root = createRoot(node)
    root.render(h(WikiSettings, { ctx, profile, agentCss: css }))
    return { node, dispose: () => root.unmount() }
  })
  ctx.shell.registerSettings('agent', t.label('智能体设置'), 'M4 5h16v14H4zM8 9l3 3-3 3m5 0h3', () => {
    const node = document.createElement('div')
    node.style.width = '100%'
    const root = createRoot(node)
    root.render(h(AgentSettings, { shell: ctx.shell, css, FilePicker: ctx.get('filePicker') }))
    return { node, dispose: () => root.unmount() }
  })
  const personalLabel = () => profile.snapshot() || t.label('个人助理')
  const personalPage = ctx.shell.registerPage({
    id: 'personal', label: personalLabel(), order: -2, sidebar: true,
    iconPath: 'M12 3l2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3L12 3ZM19 2v5m-2.5-2.5h5',
  }, ({ sidebar }) => chatPage(personal, sidebar))
  ctx.effect(() => profile.subscribe(() => personalPage.setLabel(personalLabel())))
  ctx.shell.registerPage({
    id: 'agent', label: t.label('智能体'), order: -1, sidebar: true, cache: 'pinned',
  }, ({ sidebar }) => chatPage(state, sidebar))

  ctx.shell.registerPage({
    id: 'tasks', label: t.label('任务中心'), order: -0.5,
    iconPath: 'M9 5h12M9 12h12M9 19h12M2 5l1.5 1.5L6 3.5M2 12l1.5 1.5L6 10.5M2 19l1.5 1.5L6 17.5',
  }, () => {
    const node = document.createElement('div')
    node.className = 'fx-agent'
    const root = createRoot(node)
    return { node, activate: ({ signal }) => root.render(h(TaskCenter, { shell: ctx.shell, conversations, profile, css, visit: signal })),
      dispose: () => root.unmount() }
  })

  function chatPage(state, sidebar) {
    const node = document.createElement('div')
    node.className = 'fx-agent'
    const root = createRoot(node)
    function render(signal, loadingView) {
      root.render(h(MediaProvider, { visit: signal }, h(Agent, { sidebar, shell: ctx.shell, state, css, festivals, resources, conversations, profile, visit: signal,
        loadingView, desktop: ctx.get('desktop'), FilePicker: ctx.get('filePicker'), cardView: kind => ctx.get('agent.card.' + kind) })))
    }
    async function activate({ target, signal }) {
      if (state.detail) return render(signal, false)
      if (state.personal) {
        state.prompt = randomPrompt(state.prompt)
        if (target?.chat) state.selection = { chat: target.chat, turn: target.turn }
        return render(signal, false)
      }
      if (!state.folds) {
        // The sidebar request does not depend on the saved selection.
        render(signal, true)
        await (restoring ??= restoreView())
      }
      if (signal.aborted) return
      if (typeof target?.newChatPrompt === 'string' && target.newChatPrompt.trim()) {
        // Keep this new conversation separate from the project's unfinished draft.
        const compose = { key: 'prompt:' + ++nextDraft, draft: { text: target.newChatPrompt } }
        state.selection = { section: 'project', compose }
      } else if (target?.project || target?.chat) {
        state.selection = { project: target.project, chat: target.chat, turn: target.turn, section: 'project' }
      }
      render(signal, false)
    }
    return { node, activate, dispose: () => root.unmount() }
  }
}
