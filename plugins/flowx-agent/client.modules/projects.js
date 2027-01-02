import { t } from './locale.js'
import { createElement as h, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { limitPersonalName, personalNameLimit } from './personal.js'
import { apiRequest, titleDetails } from '@flowx/client-modules/ui'
import { promptBadge, promptKind, promptLabels } from './prompts.js'
import { ActionMenu, api, button, Dropdown, icon, Reveal, useAction, useAgentRead } from './ui.js'

export function scrollTitle(text) {
  return h('span', { 'data-scroll-title': '' }, h('bdi', null, text))
}

const dateTime = t.formatter(Intl.DateTimeFormat, {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const formatTime = time => time == null ? t('未记录') : dateTime.format(time)

function workflowLink(shell, chat) {
  if (!chat.workflowRun) return null
  return button(t('查看「') + chat.title + t('」的执行记录'), () => shell.navigate('main', chat.workflowRun),
    icon('workflow', 14), { className: 'ag-workflow' })
}

// Keep all copies on one clock, independent of CSS animation timelines.
// A cached sidebar stays mounted when its visit ends.
function progressMotion(visit) {
  const arcs = new Set()
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let frame
  function draw(time) {
    const rotation = 'rotate(' + (time % 800) * 360 / 800 + ' 5.5 5.5)'
    for (const arc of arcs) arc.setAttribute('transform', rotation)
    frame = window.requestAnimationFrame(draw)
  }
  function sync() {
    if (frame != null) window.cancelAnimationFrame(frame)
    frame = null
    if (!document.hidden && !reduced?.matches) frame = window.requestAnimationFrame(draw)
  }
  function stop() {
    if (frame != null) window.cancelAnimationFrame(frame)
    frame = null
    document.removeEventListener('visibilitychange', sync)
    reduced?.removeEventListener('change', sync)
    visit.removeEventListener('abort', stop)
  }
  return arc => {
    if (!window.requestAnimationFrame || visit.aborted) return
    arcs.add(arc)
    if (arcs.size === 1) {
      document.addEventListener('visibilitychange', sync)
      reduced?.addEventListener('change', sync)
      visit.addEventListener('abort', stop)
      sync()
    }
    return () => {
      arcs.delete(arc)
      if (!arcs.size) stop()
    }
  }
}

function progress(spin) {
  return h('svg', { className: 'ag-spin', width: 11, height: 11, viewBox: '0 0 11 11',
    fill: 'none', strokeWidth: 1.5, role: 'img', 'aria-label': t('进行中') },
    h('circle', { cx: 5.5, cy: 5.5, r: 4.75, stroke: 'var(--fx-border-strong)' }),
    h('path', { ref: spin, d: 'M10.25 5.5a4.75 4.75 0 0 1-9.5 0', stroke: 'var(--fx-muted)' }))
}

function chatStatus(chat, current, unread, spin) {
  if (chat.queued) return { status: t('排队中'), indicator: h('small', { className: 'fx-side-count' }, t('排队中')) }
  const kind = promptKind(chat.waiting)
  const prompt = promptLabels[kind]
  // The open chat already shows its questions. Async questions can coexist with ongoing work.
  if (kind === 'approval' || (kind === 'input' && !current)) {
    return { status: prompt, indicator: promptBadge(kind) }
  }
  return {
    status: prompt || (chat.running ? t('进行中') : unread && t('未读')),
    indicator: h('span', { className: 'ag-chat-status' },
      chat.running ? chat.waiting !== 'input' && progress(spin) : unread && h('i', { className: 'ag-unread' })),
  }
}

function chatLabel(chat, status) {
  return {
    className: 'ag-label', 'data-tooltip': undefined,
    'aria-description': [chat.workflowRun && t('工作流创建'), chat.pinned && t('已置顶'), status].filter(Boolean).join('，') || undefined,
    ref(node) {
      if (!node) return
      titleDetails.set(node, async signal => {
        const { startedAt, messageCount, lastMessageAt } = await apiRequest(
          '/agent/chats/' + encodeURIComponent(chat.id) + '/summary', { signal, cache: 'no-store' })
        return [
          [t('会话开始'), formatTime(startedAt)],
          [t('消息条数'), String(messageCount)],
          [t('最后消息'), messageCount ? formatTime(lastMessageAt) : t('暂无消息')],
        ]
      })
    },
  }
}

function ChatMenu({ target, chat, dismiss, updateChat, open }) {
  function item(label, glyph, run, disabled = false) {
    return button(label, () => {
      dismiss(null)
      run()
    }, [icon(glyph, 15), label], { role: 'menuitem', 'data-tooltip': undefined, tabIndex: -1, disabled })
  }
  const busy = chat.running || chat.queued
  return h(ActionMenu, { label: t('会话操作'), target, dismiss },
    item(chat.pinned ? t('取消置顶') : t('置顶'), chat.pinned ? 'unpin' : 'pin', () => updateChat(chat, 'pin', { pinned: !chat.pinned })),
    !chat.channel && item(t('重命名'), 'rename', () => open({ type: 'rename', chat }), busy),
    chat.canSync && item(t('释放会话'), 'unlock', () => updateChat(chat, 'release', {}), busy || !chat.canRelease),
    !chat.channel && item(t('归档'), 'archive', () => updateChat(chat, 'edit', { archive: true }), busy))
}

export function PersonalTree({ data, home, title, children: index, dispatches, conversations, visit }) {
  const selected = useSyncExternalStore(conversations.subscribe, conversations.snapshot)
  const [expanded, expand] = useState(true)
  const spin = useMemo(() => progressMotion(visit), [visit])
  const rows = useMemo(() => {
    const visible = new Map(data.chats.map(row => [row.id, row]))
    const projects = new Map(data.projects.map(p => [p.id, p.name]))
    const children = new Map()
    for (const task of index ? index.concat(dispatches ?? []) : dispatches ?? []) {
      if (task.watch || task.chat !== home.id || children.has(task.target)) continue
      const row = visible.get(task.target)
      if (!row || row.workflowRun || row.provider !== home.provider) continue
      children.set(row.id, { row, project: projects.get(row.project) || t('未绑定项目') })
    }
    return [...children.values()].reverse()
  }, [data, index, dispatches, home.id, home.provider])
  return h('aside', { className: 'ag-side ag-pa-side', 'aria-label': t('子会话') },
    button(t('子会话'), () => expand(!expanded), [
      icon(expanded ? 'down' : 'right', 13), h('span', null, title), h('small', { className: 'fx-side-count' }, rows.length),
    ], { className: 'ag-pa-root', 'aria-expanded': expanded }),
    expanded && h('div', { className: 'ag-tree fx-scroll' },
      !rows.length && dispatches && h('p', null, t('委托给智能体的会话会显示在这里。')),
      h('ul', { className: 'ag-children' }, rows.map(({ row, project }) => {
        const active = selected === row.id
        const { status, indicator } = chatStatus(row, active, row.unreadTurn, spin)
        return h('li', { key: row.id },
          h('div', { className: 'ag-row ag-chat' + (active ? ' selected' : '') },
            button(row.title, () => conversations.open(row), [
              h('span', { className: 'ag-child-title' }, scrollTitle(row.title), h('small', null, project)),
              h('span', { className: 'ag-chat-meta', 'aria-hidden': true }, indicator),
            ], { ...chatLabel(row, status), 'aria-current': active ? 'true' : undefined })))
      }))))
}

const projectChatLimit = 5

export function Sidebar({ data, project, chatId, readTurn, state, select, open, shell, updateChat, visit }) {
  const { selection } = state
  const { section } = selection
  const spin = useMemo(() => progressMotion(visit), [visit])
  const [search, filter] = useState('')
  const [folds, setFolds] = useState(state.folds)
  const { openProjects, recentOpen, more } = folds
  const [menu, setMenu] = useState(null)
  function setProjectOpen(id, expanded) {
    setFolds({ ...folds, openProjects: { ...openProjects, [id]: expanded } })
  }
  // Remember the first selection just like an explicit expansion, including after async loading.
  if (project?.id && !Object.hasOwn(openProjects, project.id)) setProjectOpen(project.id, true)
  useLayoutEffect(() => {
    if (!project || visit.aborted) return
    // A cached list can predate an incoming chat or project. Wait for its refresh.
    if (selection.chat && !chatId && selection !== state.savedSelection) return
    if (selection === state.savedSelection && folds === state.folds) return
    state.folds = folds
    state.savedSelection = selection
    state.storage.set('view', { ...folds, section, project: project.id, chat: chatId, provider: selection.provider })
      .catch(error => console.warn('[flowx-agent] Could not save view', error))
  }, [selection, project?.id, chatId, folds, visit])
  function showMenu(e, chat) {
    e.preventDefault()
    const trigger = e.target.closest('button') || e.currentTarget.querySelector('.ag-label')
    const rect = trigger.getBoundingClientRect()
    const keyboard = e.type === 'keydown' || (!e.clientX && !e.clientY)
    setMenu({ id: chat.id, trigger,
      x: keyboard ? rect.left + 12 : e.clientX, y: keyboard ? rect.bottom : e.clientY })
  }
  const matches = text => !search || text.toLowerCase().includes(search.trim().toLowerCase())
  const pinned = data.chats.filter(c => c.pinned && matches(c.title))
  const recent = data.chats.filter(c => !c.pinned && matches(c.title)).slice(0, search ? undefined : 20)
  const recentExpanded = !!search || recentOpen
  const menuChat = menu && data.chats.find(c => c.id === menu.id)
  const groups = data.projects.map(p => {
    const chats = data.chats.filter(c => c.project === p.id && (matches(p.name) || matches(c.title)))
    const expanded = !!search || openProjects[p.id] === true
    const showAll = !!search || !!more[p.id]
    return { p, chats, expanded, showAll }
  })
  const inProject = groups.some(({ expanded, chats, showAll }) =>
    expanded && chats.some((c, i) => (showAll || i < projectChatLimit) && c.id === chatId))
  const inRecent = pinned.some(c => c.id === chatId) || (recentExpanded && recent.some(c => c.id === chatId))
  const selected = !inProject || (section === 'recent' && inRecent) ? 'recent' : 'project'
  const row = source => chat => {
    const unread = chat.unreadTurn && chat.unreadTurn !== readTurn
    const { status, indicator } = chatStatus(chat, chatId === chat.id, unread, spin)
    return h('div', { key: chat.id, onContextMenu: e => showMenu(e, chat),
      onKeyDown: e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) showMenu(e, chat) },
      className: 'ag-row ag-chat' +
      (chatId === chat.id && source === selected ? ' selected' : '') },
      workflowLink(shell, chat),
      button(chat.title, () => select(chat.project, chat, chat.provider, source), [
        chat.channel && icon('chat'), scrollTitle(chat.title),
        h('span', { className: 'ag-chat-meta', 'aria-hidden': true },
          chat.pinned && h('i', { className: 'ag-pinned' }, icon('pin', 13)),
          indicator),
      ], chatLabel(chat, status)))
  }
  return h('aside', { className: 'ag-side' },
    h('input', { className: 'ag-search', type: 'search', value: search, placeholder: t('搜索项目或聊天'),
      'aria-label': t('搜索项目或聊天'), onChange: e => filter(e.target.value),
      onKeyDown: e => {
        if (e.key !== 'Escape' || !search || e.nativeEvent.isComposing) return
        e.stopPropagation()
        filter('')
      } }),
    button(t('新聊天'), () => select(''), [icon('new'), t('新聊天')], {
      className: 'ag-new', 'aria-current': project?.id === '' && !chatId ? 'page' : undefined,
    }),
    h('div', { className: 'ag-tree fx-scroll', onScroll: () => setMenu(null) },
      !!pinned.length && h('div', { className: 'ag-section' }, t('置顶')),
      pinned.map(row('recent')),
      h('div', { className: 'ag-section' }, t('项目'), button(t('添加项目'), () => open({ type: 'add' }), icon('plus'))),
      groups.map(({ p, chats, expanded, showAll }) => {
        if (!matches(p.name) && !chats.length) return null
        return h('div', { key: p.id, className: 'ag-group' },
          h('div', { className: 'ag-row' },
            button(p.cwd, () => { if (!search) setProjectOpen(p.id, !expanded) }, [icon(expanded ? 'open' : 'folder'), scrollTitle(p.name)], {
              className: 'ag-label', 'aria-expanded': !!expanded, 'aria-disabled': !!search, 'data-tooltip': undefined,
              'aria-label': p.name + '，' + p.cwd,
              ref(node) { if (node) titleDetails.set(node, () => [[t('项目目录'), p.cwd]]) },
            }),
            !p.self && button(t('项目设置'), () => open({ type: 'project', project: p }), icon('more'), { className: 'ag-hover' }),
            button(t('在 ') + p.name + t(' 新建聊天'), () => { setProjectOpen(p.id, true); select(p.id) },
              icon('new', 15), { className: 'ag-hover' })),
          chats.length > 0 && h(Reveal, { open: expanded }, () => h('div', { className: 'ag-nested' },
            chats.slice(0, projectChatLimit).map(row('project')),
            chats.length > projectChatLimit && h(Reveal, { open: showAll }, () => chats.slice(projectChatLimit).map(row('project'))),
            !search && chats.length > projectChatLimit && button(showAll ? t('收起') : t('展开显示'),
              () => setFolds({ ...folds, more: { ...more, [p.id]: !showAll } }), undefined, { className: 'ag-more', 'aria-expanded': showAll }))))
      }),
      !!recent.length && h('div', { className: 'ag-recent' },
        h('h2', { className: 'ag-section' }, search ? t('最近') :
          button(t('最近'), () => setFolds({ ...folds, recentOpen: !recentOpen }), [t('最近'), icon('down', 14)], {
            className: 'ag-recent-toggle', 'aria-expanded': recentOpen, 'data-tooltip': undefined,
          })),
        h(Reveal, { open: recentExpanded }, () => recent.map(row('recent')))),
    ),
    menuChat && h(ChatMenu, { target: menu, chat: menuChat, dismiss: setMenu, updateChat, open }))
}

function Binding({ source, project, update, connect }) {
  const { data: rows = [], loading, error: readError } = useAgentRead('/sources/' + source.id)
  const { error, busy, run } = useAction()
  const binding = project.bindings[source.id]
  const [key, setKey] = useState(binding?.key || '')
  const [site, setSite] = useState(binding?.site || '')
  const message = error ?? readError
  const save = value => run(async () => {
    const result = await api('/projects/' + project.id + '/binding', { app: source.id, key: value, site })
    const next = result.bindings[source.id]
    update(result)
    setKey(next?.key ?? '')
    setSite(next?.site ?? '')
  })
  return h('form', { onSubmit: e => { e.preventDefault(); save(key) } },
    h('div', { className: 'ag-line' }, h('strong', null, source.name),
      binding && h('span', null, binding.name + ' · ' + binding.key),
      binding && button(t('解除绑定'), () => save(null), undefined, { disabled: busy })),
    !!rows.length && h(Dropdown, {
      label: source.name + t(' 项目'), value: rows.findIndex(x => x.key === key && (x.site ?? '') === site),
      options: [[-1, t('选择项目或在下方填写')], ...rows.map((r, i) => [i, r.name + ' · ' + r.key + (r.site ? ' · ' + r.site : '')])],
      onChange: value => {
        const item = rows[Number(value)]
        setKey(item?.key ?? '')
        setSite(item?.site ?? '')
      },
    }),
    h('div', { className: 'ag-line' },
      h('input', { required: true, value: key, 'aria-label': source.name + t(' 项目编号'),
        placeholder: loading ? t('正在加载项目…') : source.id === 'tapd' ? t('TAPD 项目 ID') : t('项目键，如 FLOW'),
        onChange: e => setKey(e.target.value) }),
      h('button', { className: 'ag-primary', disabled: busy || !key.trim() }, busy ? t('验证中…') : t('验证并绑定'))),
    message && h('div', { className: 'ag-error' }, message, connect && button(t('前往应用'), connect)))
}

export function Dialog({ dialog, close, data, update, select, shell, insert, FilePicker }) {
  const ref = useRef(null)
  const hintId = useId()
  const { type, chat } = dialog
  const [project, setProject] = useState(dialog.project)
  const naming = type === 'personal-name'
  const [value, set] = useState(dialog.name ?? chat?.title ?? '')
  const [browsing, browse] = useState(false)
  const { error, busy, run, fail } = useAction()
  const bindings = Object.keys(project?.bindings ?? {})
  const [source, setSource] = useState(bindings[0])
  const { data: archive, error: archiveError } = useAgentRead(type === 'archive' && '/archive')
  useEffect(() => {
    const el = ref.current
    el.showModal()
    if (type === 'rename' || naming) {
      const input = el.querySelector('#ag-dialog-value')
      input.focus({ preventScroll: true })
      input.select()
    }
    return () => el.close()
  }, [])
  const labels = {
    'personal-name': [dialog.name ? t('修改名字') : t('给助理起名'), t('助理名字'), t('保存')],
    add: [t('添加项目'), t('项目目录绝对路径'), t('添加')],
    project: [t('项目设置')], rename: [t('重命名会话'), t('会话标题'), t('保存')], archive: [t('已归档对话')],
    issue: [t('引用工作项'), source === 'tapd' ? t('缺陷 ID') : t('工作项键，如 FLOW-123'), t('插入输入框')],
  }[type]
  const submit = entry => run(async () => {
    if (naming) {
      await dialog.save(value)
    } else if (type === 'issue') {
      const issue = await api('/projects/' + project.id + '/issue', { app: source, id: value })
      insert('[' + source + ' ' + issue.id + '] ' + issue.title + '\n' + issue.description + '\n')
    } else {
      let added
      if (type === 'add') added = await api('/projects', { cwd: value })
      else if (type === 'archive') await api('/chats/' + encodeURIComponent(entry.id) + '/restore', {})
      else if (type === 'rename') await api('/chats/' + encodeURIComponent(chat.id) + '/edit', { title: value })
      else await api('/projects/' + project.id + '/hide', {})
      await update()
      if (added) select(added.id)
      if (type === 'archive') select(entry.project, entry)
    }
    close()
  })
  return h('dialog', { className: 'ag-dialog', ref, onCancel: close },
    h('header', null, labels[0], button(t('关闭'), close, icon('close'))),
    type === 'archive' ? h('div', null,
      archive?.length === 0 && h('p', null, t('暂无已归档对话')),
      archive?.map(entry => h('div', { key: entry.id, className: 'ag-line' }, workflowLink(shell, entry), scrollTitle(entry.title),
        button(t('恢复'), () => submit(entry), undefined, { disabled: busy }))))
    : type === 'project' ? h('div', null, h('p', null, project.cwd),
      data.sources.map(s => h(Binding, { key: s.id, source: s, project,
        connect: shell.pages().includes('apps') ? () => shell.navigate('apps') : null,
        update: p => { setProject(p); update() },
      })),
      !data.sources.length && h('p', null, t('启用应用和项目连接插件后即可绑定。')),
      h('footer', null, button(t('从列表移除'), () => submit(), undefined, { className: 'ag-danger', disabled: busy }),
        button(t('完成'), close, undefined, { className: 'ag-primary' })))
    : h('form', { onSubmit: e => { e.preventDefault(); submit() } },
      type === 'issue' && h(Dropdown, {
        label: t('工作项来源'), value: source, onChange: setSource,
        options: bindings.map(id => [id, id + ' · ' + project.bindings[id].key]),
      }),
      h('label', { htmlFor: 'ag-dialog-value' }, labels[1]),
      naming && h('small', { id: hintId }, t('（最多 {limit} 个字）', { limit: personalNameLimit })),
      h('div', { className: 'ag-line' },
        h('input', { id: 'ag-dialog-value', autoFocus: true, required: true, value,
          onChange: e => set(naming && !e.nativeEvent.isComposing ? limitPersonalName(e.target.value) : e.target.value),
          onCompositionEnd: naming ? e => set(limitPersonalName(e.target.value)) : undefined,
          'aria-describedby': naming ? hintId : undefined, maxLength: type === 'rename' ? 100 : undefined,
          placeholder: naming ? t('比如，小满') : type === 'add' ? '/Users/me/projects/my-app' : labels[1] }),
        type === 'add' && FilePicker && button(t('选择文件夹'), () => browse(true), [icon('open'), t('浏览')], { disabled: busy })),
      type === 'add' && h('small', null, t('使用运行 flowx 的计算机上的目录。智能体将在这里工作。')),
      naming && !dialog.name && h('small', null, t('以后可以在「设置 → Personal Agent」中修改名字。')),
      h('footer', null,
        naming && dialog.name && button(t('恢复默认名字'), () => run(async () => { await dialog.save(''); close() }), undefined,
          { disabled: busy, style: { marginRight: 'auto' } }),
        (type === 'rename' || naming) && button(t('取消'), close),
        h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !value.trim() }, busy ? t('处理中…') : labels[2]))),
    browsing && h(FilePicker, { mode: 'directory', initial: value.trim() || undefined,
      onClose: path => { browse(false); if (path) { set(path); fail('') } } }),
    (error || archiveError) && h('div', { className: 'ag-error', role: 'alert' }, error || archiveError))
}
