import { t } from './locale.js'
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { api, button, defaultPersonalHome, icon, Menu, useAction, useAgentEvents, useAgentRead } from './ui.js'
import { Sidebar, PersonalTree, Dialog, scrollTitle } from './projects.js'
import { Organizer } from './organizer.js'
import { SessionActivity, label } from './dispatches.js'
import { Messages } from './messages.js'
import { Request } from './request.js'
import { Composer } from './composer.js'
import { PersonalWelcome, personalPrompt } from './personal.js'
import { Occupied, useProjectSession } from './session.js'
import { uploadFiles } from './files.js'

const empty = { projects: [], providers: [], chats: [], channels: [], sources: [] }
const unbound = { id: '', get name() { return t('未绑定项目') }, bindings: {} }

function mergeTurn(history, change, live) {
  const index = history.turns.findLastIndex(turn => turn.id === change.turn.id)
  // SSE omits the prompt and attachments. Request a fresh snapshot if a
  // turn is still unknown after replaying the events received during a read.
  if (index < 0) return history.missingTurn ? history : { ...history, missingTurn: true }
  const turns = history.turns.slice()
  turns[index] = { ...turns[index], ...change.turn, live }
  return { ...history, turns, requests: change.requests }
}

function mergeWorkflow(history, message, limit) {
  if (history.more && message.afterTurn && !history.turns.some(t => t.id === message.afterTurn)) return history
  const rows = new Map(history.workflowMessages?.map(m => [m.id, m]))
  rows.set(message.id, message)
  return { ...history, more: history.more || rows.size > limit, workflowMessages: [...rows.values()].slice(-limit) }
}

function mergeDispatch(history, change, limit) {
  const rows = new Map(history.dispatches?.map(row => [row.turn, row]))
  if (change.removed) rows.delete(change.turn)
  else rows.set(change.turn, change)
  const dispatches = [...rows.values()]
  if (rows.size <= limit) return { ...history, dispatches }
  // Long-running watches can finish repeatedly without a new PA chat turn.
  // Keep the child index when old receipts fall out of the live window.
  const children = new Map(history.children?.map(row => [row.target, row]))
  const keep = dispatches.sort((a, b) => a.updated - b.updated).filter((row, index) => {
    if (index >= rows.size - limit || !row.finished) return true
    if (!row.watch) children.set(row.target, { chat: row.chat, target: row.target })
    return false
  })
  return { ...history, more: true, children: [...children.values()], dispatches: keep }
}

function useChatStream(id, refresh, visit) {
  const [range, expand] = useState({})
  const page = range.chat === id && range.visit === visit ? range.page : 1
  const { data, retry, error, update, loading, failures } = useAgentRead(id && '/chats/' + encodeURIComponent(id),
    { visit, query: page > 1 ? '?page=' + page : '' })
  const earlier = useMemo(() => data?.more && { loading, load: () => expand({ chat: id, visit, page: page + 1 }) },
    [data?.more, id, visit, page, loading])
  function patchState({ chat, turn, patchAction }) {
    if (chat === id) update('patch:' + turn, history => ({ ...history,
      turns: history.turns.map(row => row.id === turn ? { ...row, patchAction } : row) }))
  }
  const offline = useAgentEvents((event, initial) => {
    const change = event?.type === 'refresh' && JSON.parse(event.data)
    if (change?.filePatch) return patchState(change.filePatch)
    if (initial) {
      const { cursor } = JSON.parse(event.data)
      refresh({ cursor })
      retry({ cursor })
      return
    }
    refresh()
    if (!event ? !loading : event.type === 'hello' || change.started === id || change.taskChat === id) retry()
  }, event => {
    const change = JSON.parse(event.data)
    if (event.type === 'turn') {
      if (change.turn.chat === id) update(change.turn.id, (history, live) => mergeTurn(history, change, live))
    } else if (event.type === 'dispatch' && change.chat === id) {
      update('dispatch:' + change.turn, history => mergeDispatch(history, change, page * 40))
    } else if (change.chat === id) {
      update(change.id, history => mergeWorkflow(history, change, page * 40))
    }
  }, visit)
  // The stream can stay healthy while the initial snapshot fails. Retry
  // even when the last event arrived before the failed response.
  useEffect(() => {
    if (loading || offline) return
    if (!failures) {
      if (data?.missingTurn) retry({ background: true })
      return
    }
    const delay = Math.min(500 * 2 ** (failures - 1), 15000)
    const timer = setTimeout(() => retry({ background: true }), delay)
    return () => clearTimeout(timer)
  }, [failures, loading, offline, retry, data?.missingTurn])
  return { history: data, earlier, offline, reload: retry, error, patchState }
}

export function Agent(props) {
  const list = useAgentRead('', { visit: props.visit })
  return props.loadingView ? null : h(AgentView, { ...props, list })
}

function AgentView({ sidebar, shell, state, css, festivals, resources, conversations, profile, desktop, FilePicker, cardView, visit, list }) {
  const { detail } = state
  const language = useSyncExternalStore(t.subscribe, t.snapshot)
  const festival = useSyncExternalStore(festivals.subscribe, festivals.snapshot)
  const browser = useSyncExternalStore(resources.subscribe, resources.snapshot)
  const browserAgent = useSyncExternalStore(resources.subscribeBrowser, resources.browserAgent)
  const { data = empty, error: listError, retry: refresh } = list
  const home = state.personal && (data.channels.find(c => c.id === state.selection.chat || c.targets?.some(t => t.id === state.selection.chat))
    ?? defaultPersonalHome(data.channels))
  const personalName = useSyncExternalStore(profile.subscribe, profile.snapshot)
  const homeTitle = home && (personalName || home.title)
  const selection = useMemo(() => home
    ? { chat: home.id, project: home.project, provider: home.provider, section: 'channel', turn: state.selection.turn }
    : state.selection, [home?.id, home?.project, state.selection])
  const { compose } = selection
  const [dialog, open] = useState(null)
  useEffect(() => {
    // A different window may finish naming while this prompt is open.
    if (personalName && dialog?.type === 'personal-name') open(null)
  }, [personalName, dialog])
  const [readTurn, setReadTurn] = useState(null)
  const { busy, error, fail, run, execute } = useAction()
  const [branching, setBranching] = useState(null)
  const [upload, setUpload] = useState(null)
  const [, edit] = useState(0)
  const input = useRef(null)
  const main = useRef(null)
  const chat = state.personal ? home : data.chats.find(c => c.id === selection.chat)
  useLayoutEffect(() => {
    if (detail && chat?.title && !visit.aborted) detail.rename(chat.title)
  }, [detail, chat?.title, visit])
  const disconnected = chat?.connected === false
  const channelId = chat?.channel && chat.id
  const self = data.projects.find(p => p.self)
  const projectId = compose ? self?.id ?? '' : chat?.project ?? selection.project
  const project = data === empty || state.personal && !home ? undefined : projectId === '' ? unbound
    : data.projects.find(p => p.id === projectId) ?? self ?? data.projects[0] ?? unbound
  const choices = [unbound, ...data.projects]
  useEffect(() => {
    state.directory = project?.cwd
    return () => { state.directory = undefined }
  }, [project?.cwd])
  const provider = state.personal && !home ? undefined : chat ? data.providers.find(p => p.id === chat.provider) :
    data.providers.find(p => p.id === selection.provider) ?? data.providers[0]
  const modelProject = !channelId && provider?.projectSessions && project?.id
  const key = compose?.key ?? (chat?.id || project?.id)
  // Only model preferences carry over. A chat snapshot must never refill sent content.
  const currentDraft = () => compose?.draft ?? state.drafts.get(key) ?? {
    model: chat?.model, effort: chat?.effort, serviceTier: chat?.serviceTier ?? undefined,
  }
  const draft = currentDraft()
  // Even a second file can resize the composer when WebKit adds a scrollbar.
  const attachmentCount = (draft.images?.length || 0) + (draft.files?.length || 0)
  const selectedMode = chat?.channel ? chat.mode : draft.mode ?? chat?.mode ?? provider?.defaultChatMode
  // A provider may withdraw a mode. Never replace an existing choice with broader permissions.
  const mode = provider && (provider.modes.find(m => m.id === selectedMode)
    ?? (selectedMode ? { name: t('选择权限') } : provider.modes[0]))
  // Start both reads together, but only expose history for a listed chat.
  const stream = useChatStream(!detail && data === empty ? selection.chat : chat?.id, refresh, visit)
  const { offline, reload, patchState } = stream
  const history = chat && stream.history
  const historyError = chat && stream.error
  const readError = listError || historyError
  const turns = history?.turns ?? []
  const latest = turns.at(-1)
  const running = ['queued', 'running'].includes(latest?.status)
  const syncId = !detail && chat?.canSync && !chat.running && !running ? chat.id : undefined
  const session = useProjectSession(syncId, visit, offline, reload, refresh)
  const locked = session.occupied
  const steerable = running && latest.steerable && !chat?.channel
  const canAnswer = running && latest.steerable
  // The panel hosts the current chat. Do not mount a second stream or editor.
  const [floating, present] = useState(false)
  const [expanded, expand] = useState(false)
  useLayoutEffect(() => {
    if (detail || state.personal || visit.aborted || !browser?.attachChat) return
    const detach = browser.attachChat({
      title: chat?.title, present,
      focus() { input.current?.focus({ preventScroll: true }) },
    })
    visit.addEventListener('abort', detach, { once: true })
    return () => { visit.removeEventListener('abort', detach); detach() }
  }, [browser, chat?.title, detail, visit])
  useLayoutEffect(() => {
    if (!floating) { expand(false); return }
    const close = e => { if (!main.current?.contains(e.target) && !e.target.closest('dialog')) expand(false) }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [floating])
  // An async question may outlive its turn. Keep the form (including edits) until the next message.
  const last = latest?.status === 'completed' && !latest.task &&
    latest.items.findLast(i => i.type === 'message' || i.type === 'user')
  const question = running ? history.requests.find(r => r.async) : !locked && last?.questions?.length
    ? { async: true, title: t('需要你的回答'), itemId: last.id, questions: last.questions } : null
  const pending = running ? history.requests[0] : question

  function change(fields) {
    const current = currentDraft()
    const patch = typeof fields === 'function' ? fields(current) : fields
    const next = { ...current, ...patch }
    if (current.example && 'text' in patch && !patch.example) delete next.example
    if (compose) compose.draft = next
    else state.drafts.set(key, next)
    edit(n => n + 1)
  }
  function select(id, entry, agent = provider?.id, section = 'project', compose) {
    if (state.personal && entry && entry.id !== chat?.id) return conversations.open(entry, entry.turn)
    if (detail) return
    state.selection = { section, project: id, chat: entry?.id, turn: entry?.turn, provider: entry?.provider || agent, compose }
    edit(n => n + 1)
    fail('')
    if (main.current?.isConnected) {
      shell.closeSidebar()
      input.current?.focus({ preventScroll: true })
    }
  }
  function switchProject(id, agent) {
    select(id, null, agent, 'project', id === project.id ? compose : undefined)
  }
  async function updateChat(chat, action, fields) {
    try { await api('/chats/' + encodeURIComponent(chat.id) + '/' + action, fields) }
    catch (e) { fail(e.message) }
    finally { await refresh() }
  }
  function changeChannelMode({ mode, confirmed }) {
    if (mode !== chat.mode) return run(() => updateChat(chat, 'mode', { mode, previous: chat.mode, confirmed }))
  }

  const query = channelId ? '?channel=' + encodeURIComponent(channelId)
    : modelProject ? '?project=' + encodeURIComponent(modelProject) : ''
  const modelsPath = !detail && provider && !disconnected && '/models/' + provider.id + query
  const { data: models = [], loading, error: loadError, retry } = useAgentRead(modelsPath, { visit })
  const modelError = loadError || (modelsPath && !loading && !models.length && t('没有可用模型'))

  const submit = (payload, question) => run(async () => {
    const followup = steerable || (question && canAnswer)
    if (!followup && !mode?.id) return fail(t('请在输入框下方重新选择权限模式'))
    const initial = state.selection
    if (syncId) {
      const check = await session.sync()
      if (!check || check.occupied || visit.aborted || state.selection !== initial) return
      if (check.added) return fail(t('已同步新消息，请检查对话后再发送'))
    }
    const controller = payload.files?.some(ref => !ref.path) ? new AbortController() : null
    let files
    if (payload.files?.length) {
      if (controller) setUpload({ key, controller })
      try { files = await uploadFiles(payload.files, controller?.signal) }
      catch (e) { if (!controller?.signal.aborted) throw e }
      finally { setUpload(null) }
      if (controller?.signal.aborted) return
    }
    const browserContext = !steerable && !chat?.channel && browserAgent?.context
      ? await browserAgent.context(chat?.id, payload.text || '') : undefined
    const result = followup
      ? await api('/chats/' + chat.id + '/steer', { turn: latest.id, text: payload.text, answers: payload.answers,
        images: payload.images?.length ? payload.images : undefined, files, request: question?.id })
      : await api('/turns', { ...payload, browserContext, browserClient: browserAgent?.id, files, project: project.id, chat: chat?.id, provider: provider.id, mode: mode.id,
        // Pin the last turn the user saw, including across sync and file uploads.
        ...syncId && { after: latest?.id },
        ...draft.confirmed && draft.mode === mode.id && { confirmed: true } })
    if (currentDraft() === draft) {
      if (followup) {
        if (!question) change({ text: '', images: [], files: [] })
      } else if (question) change({ mode: undefined, confirmed: undefined })
      else if (compose) compose.draft = {}
      else state.drafts.delete(key)
    }
    if (followup) return
    await refresh()
    if (!visit.aborted && state.selection === initial) select(project.id, { id: result.chat }, provider.id, initial?.section)
  })

  const settings = project?.id && !project.self ? () => open({ type: 'project', project }) : null
  function suggest(text) {
    change({ text: text + (draft.text || '') })
    input.current?.focus()
  }
  const editMessage = fields => execute(async () => {
    if (syncId) {
      const check = await session.sync()
      if (!check || check.occupied || check.added) throw Error(t('会话状态已变化，请检查对话后再编辑'))
    }
    await api('/chats/' + chat.id + '/edit-message', { ...fields, browserClient: browserAgent?.id,
      browserContext: !chat.channel && await browserAgent?.context?.(chat.id, fields.text || '') })
    reload()
    await refresh()
  })
  const canBranch = !detail && provider && history?.canBranch && !chat.channel
  const branchDisabled = running || chat?.running || busy || !!branching
  const branchPoint = locked && canBranch && turns.findLast(turn => turn.status === 'completed')
  const cwd = chat?.project ? project?.cwd : history?.workspace
  const actions = useMemo(() => ({
    visit, browser, browserAgent, cwd, fail, speak: desktop?.speak, pending: branching, branchDisabled,
    applyPatch: !detail && !branchDisabled && !locked && (async (turn, action) => {
      fail('')
      try { patchState(await api('/chats/' + encodeURIComponent(chat.id) + '/file-patch', { turn, action })) }
      catch (e) {
        if (state.selection?.chat === chat.id && !visit.aborted) fail(e.message)
        reload()
      }
    }),
    branch: canBranch ? async turn => {
      if (branchDisabled) return
      const initial = state.selection
      fail('')
      setBranching(turn)
      try {
        const result = await api('/chats/' + encodeURIComponent(chat.id) + '/branch', { turn })
        await refresh()
        if (!visit.aborted && state.selection === initial) {
          select(result.project, { id: result.chat, provider: result.provider })
        }
      } catch (e) {
        if (!visit.aborted && state.selection === initial) fail(e.message)
      } finally { setBranching(null) }
    } : undefined,
  }), [visit, chat?.id, canBranch, branching, branchDisabled, browser, browserAgent, cwd, locked, desktop])
  const stop = () => api('/chats/' + chat.id + '/interrupt', { turn: turns.at(-1).id }).catch(e => fail(e.message))
  const showHistory = floating && !!chat && (expanded || !!pending || disconnected || locked)
  return h('div', {
    className: 'ag-main' + (detail ? ' ag-detail' : '') + (floating ? ' ag-floating' : '') + (showHistory ? ' ag-show-history' : ''), ref: main,
    onKeyDown: floating ? e => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing && !e.target.closest('.ag-menu,dialog')) {
        expand(false)
      }
    } : undefined,
  },
    h('style', null, css),
    home && createPortal(h(PersonalTree, { key: home.id, data, home, title: homeTitle, children: history?.children, dispatches: history?.dispatches, conversations, visit }), sidebar),
    !state.personal && !detail && createPortal(h(Sidebar, { data, project, chatId: chat?.id, readTurn, state, select, shell, updateChat, visit,
      open: dialog => { shell.closeSidebar(); open(dialog) } }), sidebar),
    detail ? chat && h('header', { className: 'ag-head ag-detail-head' },
      scrollTitle(project.name),
      offline && h('small', null, t('正在重新连接…')),
      h('small', null, label(chat.waiting || (running ? latest.status : chat.lastStatus))),
      h('div', { className: 'ag-spacer' }),
      button(t('在智能体中打开'), detail.open, icon('expand', 16))) :
    h('header', { className: floating ? 'ag-head' : 'ag-head fx-titlebar' },
      showHistory ? h(Menu, { title: t('切换聊天'), trigger: [h('span', null, chat.title || t('聊天')), icon('down', 12)] },
        button(t('新聊天'), () => select(project?.id)),
        data.chats.slice(0, 20).map(c => button(c.title || t('聊天'), () => select(c.project, c), undefined,
          { key: c.id, 'aria-current': c.id === chat.id }))) : chat && scrollTitle(homeTitle || chat.title),
      h('div', { className: 'ag-spacer' }),
      offline && h('small', null, t('正在重新连接…')),
      state.personal && button(t('任务中心'), () => shell.navigate('tasks'), icon('tasks', 18)),
      chat?.connected && !floating && h(Organizer, { key: chat.id, home: chat, data }),
      chat?.connected && !floating && h(SessionActivity, { data, home: chat, select, fail }),
      showHistory && running && h('span', { className: 'ag-live', role: 'status', 'aria-label': t('正在运行') }),
      showHistory && !pending && !locked && !disconnected && button(t('收起消息'), () => expand(false), icon('minus', 15))),
    data === empty && (selection.chat || state.personal) ? null : detail && !chat ?
      h('p', { className: 'ag-hint' }, t('此会话已归档或不可见。')) : state.personal && !home ?
      h('div', { className: 'ag-empty' }, h('h1', null, personalName || t('个人助理')),
        h('p', null, t('请在应用中启用 Codex。')),
        shell.pages().includes('apps') && button(t('前往应用'), () => shell.navigate('apps'))) : chat ? h(Messages, { key: 'history-' + chat.id, language, turns, earlier: stream.earlier, pending, questionId: question?.itemId,
      floating, minimized: floating && !showHistory, hasText: !!draft.text,
      shell, conversations, cardView, actions, target: selection.turn && selection,
      welcome: home?.connected && history && !turns.length && h(PersonalWelcome, {
        name: homeTitle, draft, busy: busy || chat.running,
        startNaming: personalName === '' ? () => open({ type: 'personal-name', save: profile.rename }) : undefined,
        choose(example, text) {
          const current = currentDraft()
          if ((current.text && !current.example) || input.current?.value !== (current.text || '')) return
          change({ example, text })
          input.current.focus({ preventScroll: true })
        },
      }),
      unreadTurn: chat.unreadTurn, setReadTurn, locked,
      editMessage: !detail && provider?.canEditMessages && !locked && !chat.channel && !chat.running && !busy ? editMessage : undefined,
      dispatches: history?.dispatches, chats: chat?.channel ? data.chats : undefined,
      workflowMessages: history?.workflowMessages, storage: state.storage, scrollDate: data.settings?.scrollDate,
      attachmentCount, connected: chat.connected, restoreText: chat.connected && !draft.text && !attachmentCount ? text => {
        change({ text })
        input.current?.focus()
      } : undefined }) :
      h('div', { className: 'ag-empty' },
        h('span', { className: 'ag-avatar' },
          h('span', { className: 'ag-mascot', role: 'img', 'aria-label': (festival?.name ?? 'Flowx') + (festival && t.language === 'zh' ? '' : ' ') + t('智能体') }),
          festival && h('button', { type: 'button', 'aria-label': t('重播') + festival.name + t('动画'), onClick: festivals.replay })),
        project === unbound && h('h1', null, t('今天想聊点什么？')),
        project === unbound && h('p', null, t('这次聊天会使用独立的工作目录。')),
        project?.id && h('h1', null, project.self ? t('想怎样改进 ') : t('想在 '),
          h(Menu, { title: t('切换项目'), trigger: project.name, className: 'ag-title' },
            choices.map(p => button(p.name, () => switchProject(p.id), undefined, { key: p.id })),
            button(t('添加项目'), () => open({ type: 'add' }))), project.self ? t('？') : t(' 中做什么？')),
        project?.id && (project.self ? h('p', null, t('你可以'),
          button(t('创建工作流'), () => suggest(t('帮我创建一个工作流，'))), t('、'),
          button(t('创建插件').toLowerCase(), () => suggest(t('帮我创建一个插件，'))), t('，或排查并修复 flowx 自身的问题。'))
          : h('p', null, t('可以了解项目代码、实现新功能、修复问题或运行测试。')))),
    (error || readError || modelError) && h('div', { className: 'ag-error', role: 'alert' }, error || readError || modelError,
      !error && !readError && shell.pages().includes('apps') && button(t('前往应用'), () => shell.navigate('apps')),
      error ? button(t('关闭提示'), () => fail(''), icon('close')) : button(t('重试'), listError ? refresh : historyError ? reload : retry)),
    session.error && !error && !readError && !modelError && h('div', { className: 'ag-error', role: 'alert' }, session.error,
      !locked && button(t('重试'), session.sync)),
    data !== empty && !detail && !state.personal && !provider && !disconnected && h('div', { className: 'ag-error' }, t('未找到可用的智能体，请启用对应插件并重启 host。')),
    pending && !pending.async && h(Request, { key: pending.id, request: pending, visit, chat: chat.id, fail }),
    question && h(Request, { key: latest.id + '/' + question.itemId, request: question, visit, fail, hidden: question !== pending,
      sending: busy || (running ? !canAnswer : !provider || disconnected),
      answer: answers => submit({ answers, model: chat.model, effort: chat.effort,
        serviceTier: draft.serviceTier, after: latest.id }, question) }),
    disconnected && h('div', { className: 'ag-hint ag-channel ag-disconnected' }, icon('chat', 15),
      h('span', null, chat.channel + t('已断开，仅可查看历史。')),
      shell.pages().includes('apps') && button(t('前往应用'), () => shell.navigate('apps'))),
    locked && h(Occupied, { retry: session.sync, busy: session.busy || branchDisabled, inProgress: session.inProgress,
      branch: branchPoint && (() => actions.branch(branchPoint.id)) }),
    !detail && project && !disconnected && !locked && h(Composer, { key, visit, project, projects: choices, desktop, FilePicker,
      browserAgent: !chat?.channel && !running && browserAgent?.choices ? browserAgent : undefined,
      floating, reveal: () => expand(true),
      upload: upload?.key === key ? upload?.controller : null,
      settings, syncReplies: data.settings?.syncReplies, select: switchProject, open, draft, change, changeChannelMode, provider, models, mode,
      providers: data.providers, chooseProvider: id => {
        change({ model: null, mode: null, effort: null, serviceTier: undefined, confirmed: undefined })
        switchProject(project.id, id)
      },
      greeting: !chat && festival?.greeting, placeholder: homeTitle && personalPrompt(state.prompt, homeTitle),
      suggestionTurn: (!syncId || session.ready) && data.settings?.promptSuggestions && provider?.canSuggestPrompt && chat?.project && !chat.channel &&
        !chat.running && !pending && !latest?.task && latest?.status === 'completed' ? latest.id : undefined,
      busy: busy || (chat?.running && !steerable) || (chat && !history),
      running, steerable, submit, stop, fail, chat, input, main, compact: !!pending?.questions?.length }),
    dialog && h(Dialog, { dialog, close: () => open(null), data, update: refresh, select, shell, FilePicker,
      insert: text => change({ text: (draft.text ? draft.text + '\n' : '') + text }) }))
}
