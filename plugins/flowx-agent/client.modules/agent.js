import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, button, icon, Menu } from './ui.js'
import { Sidebar, Dialog } from './projects.js'
import { Queue } from './tasks.js'
import { Messages } from './messages.js'
import { Request } from './request.js'
import { Composer } from './composer.js'

const empty = { projects: [], providers: [], chats: [], channels: [], sources: [] }

function merge(history, change) {
  if (!change || history?.id !== change.turn.chat || !history.turns.some(t => t.id === change.turn.id)) return history
  return { ...history, requests: change.requests,
    turns: history.turns.map(t => t.id === change.turn.id ? { ...t, ...change.turn } : t) }
}

export function Agent({ sidebar, shell, state, css, FilePicker }) {
  const [data, setData] = useState(empty)
  const [selection, setSelection] = useState(state.selection || {})
  const [models, setModels] = useState([])
  const [modelError, setModelError] = useState('')
  const [retry, setRetry] = useState(0)
  const [history, setHistory] = useState(null)
  const [dialog, open] = useState(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [offline, disconnect] = useState(false)
  const [, edit] = useState(0)
  const input = useRef(null)
  const version = useRef(0)
  const chat = data.chats.find(c => c.id === selection.chat) ?? data.channels.find(c => c.id === selection.chat)
  const disconnected = chat?.connected === false
  const channelId = chat?.channel && chat.id
  const project = data.projects.find(p => p.id === (chat?.project || selection.project)) ?? data.projects[0]
  const provider = chat ? data.providers.find(p => p.id === chat.provider) :
    data.providers.find(p => p.id === selection.provider) ?? data.providers[0]
  const key = chat?.id || project?.id
  const draft = state.drafts.get(key) ?? chat ?? {}
  const turns = chat && history?.id === chat.id ? history.turns : []
  const running = ['queued', 'running'].includes(turns.at(-1)?.status)
  const queue = selection.section === 'queue'
  const pending = running ? history.requests[0] : null

  function change(fields) {
    state.drafts.set(key, { ...(state.drafts.get(key) ?? chat), ...fields })
    edit(n => n + 1)
  }
  function select(id, entry, agent = provider?.id, section = 'project') {
    state.selection = { section, project: id, chat: entry?.id, turn: entry?.turn, provider: entry?.provider || agent }
    setSelection(state.selection)
    fail('')
    shell.closeSidebar()
    input.current?.focus()
  }
  async function refresh() {
    const rev = ++version.current
    try {
      const result = await api()
      if (rev === version.current) setData(result)
    } catch (e) { fail(e.message) }
  }

  useEffect(() => {
    let live = true
    let generation = 0
    let latest
    const id = chat?.id
    async function snapshot() {
      if (!id) return
      const rev = ++generation
      try {
        const result = await api('/chats/' + id)
        if (live && rev === generation) setHistory(merge({ ...result, id }, latest))
      } catch (e) { if (live) fail(e.message) }
    }
    function sync() {
      latest = null
      refresh()
      snapshot()
    }
    sync()
    let fallback
    const events = window.EventSource ? new window.EventSource('/api/agent/events') : null
    if (events) {
      events.addEventListener('hello', () => {
        clearInterval(fallback)
        fallback = null
        disconnect(false)
        sync()
      })
      events.onerror = () => {
        disconnect(true)
        fallback ??= setInterval(sync, 2500)
      }
      events.addEventListener('refresh', e => {
        refresh()
        if (id && JSON.parse(e.data).started === id) {
          latest = null
          snapshot()
        }
      })
      events.addEventListener('turn', e => {
        const change = JSON.parse(e.data)
        if (!live || id !== change.turn.chat) return
        // A stream update may arrive while the initial history is still downloading.
        latest = change
        setHistory(old => merge(old, change))
      })
    } else fallback = setInterval(sync, 2500)
    return () => {
      live = false
      clearInterval(fallback)
      events?.close()
    }
  }, [chat?.id])
  useEffect(() => {
    let live = true
    setModels([])
    setModelError('')
    const query = channelId ? '?channel=' + encodeURIComponent(channelId) : ''
    if (provider && !queue && !disconnected) api('/models/' + provider.id + query).then(result => {
      if (!live) return
      setModels(result)
      if (!result.length) setModelError('没有可用模型')
    }).catch(e => { if (live) setModelError(e.message) })
    return () => { live = false }
  }, [provider?.id, retry, queue, disconnected, channelId])

  async function submit(payload) {
    const initial = state.selection
    wait(true)
    fail('')
    try {
      const result = await api('/turns', { ...payload, project: project.id, chat: chat?.id, provider: provider.id })
      if (state.drafts.get(key) === draft) state.drafts.delete(key)
      await refresh()
      if (state.selection === initial) select(project.id, { id: result.chat, provider: provider.id }, provider.id, initial?.section)
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }

  const settings = () => open({ type: 'project', project })
  function suggest(text) {
    change({ text: text + (draft.text || '') })
    input.current?.focus()
  }
  const newChat = () => project ? select(project.id) : open({ type: 'add' })
  const stop = () => api('/chats/' + chat.id + '/interrupt', { turn: turns.at(-1).id }).catch(e => fail(e.message))
  return h('div', { className: 'ag-main' },
    h('style', null, css),
    createPortal(h(Sidebar, { data, project, chatId: chat?.id, section: selection.section, select,
      showQueue: () => select(project?.id, null, provider?.id, 'queue'), open: dialog => { shell.closeSidebar(); open(dialog) } }), sidebar),
    queue ? h(Queue, { data, shell, open: t => select(t.project, { id: t.chat, turn: t.turn }) }) :
    h('header', { className: 'ag-head fx-titlebar' },
      chat && h('span', null, chat.title),
      chat?.channel ? h('small', { title: chat.projectName }, chat.space || chat.projectName)
        : chat && button(project.name, settings, [icon('folder', 15), project.name]),
      h('div', { className: 'ag-spacer' }),
      offline && h('small', null, '正在重新连接…'),
      chat && button('新建聊天', newChat, icon('new'))),
    queue ? null : chat ? h(Messages, { key: 'history-' + chat.id, turns, pending, shell, target: selection.turn, tasks: data.tasks,
      connected: chat.connected, restoreText: chat.connected && !draft.text && !draft.images?.length ? text => {
        change({ text })
        input.current?.focus()
      } : undefined }) :
      h('div', { className: 'ag-empty' }, icon('agent', 51),
        project ? h('h1', null, project.self ? '想怎样改进 ' : '想在 ',
          h(Menu, { title: '切换项目', trigger: project.name, className: 'ag-title' },
            data.projects.map(p => button(p.name, () => select(p.id), undefined, { key: p.id })),
            button('添加项目', () => open({ type: 'add' }))), project.self ? '？' : ' 中做什么？')
        : data !== empty && button('添加项目', newChat, undefined, { className: 'ag-primary' }),
        project && (project.self ? h('p', null, '你可以',
          button('创建工作流', () => suggest('帮我创建一个工作流，')), '、',
          button('创建插件', () => suggest('/创建插件 ')), '，或排查并修复 flowx 自身的问题。')
          : h('p', null, '可以了解项目代码、实现新功能、修复问题或运行测试。'))),
    (error || modelError) && h('div', { className: 'ag-error', role: 'alert' }, error || modelError,
      !error && shell.pages().includes('apps') && button('前往 Apps', () => shell.navigate('apps')),
      error ? button('关闭提示', () => fail(''), icon('close')) : button('重试', () => setRetry(retry + 1))),
    data !== empty && !provider && !disconnected && h('div', { className: 'ag-error' }, '未找到可用的 Agent，请启用对应插件并重启 host。'),
    pending && h(Request, { key: pending.id, request: pending, chat: chat.id, fail }),
    !queue && disconnected && h('div', { className: 'ag-hint ag-channel ag-disconnected' }, icon('chat', 15),
      h('span', null, chat.channel + '已断开，仅可查看历史。'),
      shell.pages().includes('apps') && button('前往 Apps', () => shell.navigate('apps'))),
    !queue && project && !disconnected && h(Composer, { key, project, projects: data.projects, FilePicker,
      commands: project.self && !chat?.channel ? data.commands : [], settings, select, open, draft, change, provider, models,
      providers: data.providers, chooseProvider: id => { change({ model: null, mode: null, effort: null }); select(project.id, null, id) },
      busy: busy || chat?.running || (chat && history?.id !== chat.id), running, submit, stop, fail, chat, input }),
    dialog && h(Dialog, { dialog, close: () => open(null), data, update: refresh, select, shell, FilePicker,
      insert: text => change({ text: (draft.text ? draft.text + '\n' : '') + text }) }))
}
