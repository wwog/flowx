import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiRequest, titleDetails } from '@flowx/client-modules/ui'
import { api, button, Dropdown, icon } from './ui.js'

export function scrollTitle(text) {
  return h('span', { 'data-scroll-title': '' }, h('bdi', null, text))
}

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const formatTime = time => time == null ? '未记录' : dateTime.format(time)

function workflowLink(shell, chat) {
  if (!chat.workflowRun) return null
  return button('查看「' + chat.title + '」的执行记录', () => shell.navigate('main', chat.workflowRun),
    icon('workflow', 14), { className: 'ag-workflow', title: undefined })
}

function chatLabel(chat) {
  return {
    className: 'ag-label', title: undefined,
    'aria-description': chat.workflowRun ? '工作流创建' : undefined,
    ref(node) {
      if (!node) return
      titleDetails.set(node, async signal => {
        const { startedAt, messageCount, lastMessageAt } = await apiRequest(
          '/agent/chats/' + encodeURIComponent(chat.id) + '/summary', { signal, cache: 'no-store' })
        return [
          ['会话开始', formatTime(startedAt)],
          ['消息条数', String(messageCount)],
          ['最后消息', messageCount ? formatTime(lastMessageAt) : '暂无消息'],
        ]
      })
    },
  }
}

function ChatMenu({ target, chat, dismiss, updateChat, open }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const node = ref.current
    const { x, y } = target
    const left = Math.max(8, x + node.offsetWidth + 8 <= window.innerWidth ? x : x - node.offsetWidth)
    const top = Math.max(8, y + node.offsetHeight + 8 <= window.innerHeight ? y : y - node.offsetHeight)
    node.style.left = left + 'px'
    node.style.top = top + 'px'
    node.style.transformOrigin = (x - left) + 'px ' + (y - top) + 'px'
    node.firstElementChild.focus({ preventScroll: true })
    const outside = e => { if (!node.contains(e.target)) dismiss(null) }
    const close = () => dismiss(null)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [target, dismiss])
  function item(label, glyph, run, disabled = false) {
    return button(label, () => {
      dismiss(null)
      run()
    }, [icon(glyph, 15), label], { role: 'menuitem', title: undefined, tabIndex: -1, disabled })
  }
  const busy = chat.running || chat.queued
  return h('div', { className: 'ag-popup ag-chat-menu', role: 'menu', 'aria-label': '会话操作', ref,
    onBlur(e) { if (!e.currentTarget.contains(e.relatedTarget)) dismiss(null) },
    onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        dismiss(null)
        target.trigger.focus({ preventScroll: true })
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        const items = [...e.currentTarget.querySelectorAll('button:enabled')]
        const next = items.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
        const index = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (next + items.length) % items.length
        items[index].focus({ preventScroll: true })
      }
    },
  },
  item(chat.pinned ? '取消置顶' : '置顶', chat.pinned ? 'unpin' : 'pin', () => updateChat(chat, 'pin', { pinned: !chat.pinned })),
  !chat.channel && item('重命名', 'rename', () => open({ type: 'rename', chat }), busy),
  !chat.channel && item('归档', 'archive', () => updateChat(chat, 'edit', { archive: true }), busy))
}

export function Sidebar({ data, project, chatId, section, select, open, showQueue, shell, updateChat }) {
  const [search, filter] = useState('')
  const [fold, collapse] = useState({})
  const [more, expand] = useState({})
  const [menu, setMenu] = useState(null)
  function showMenu(e, chat) {
    e.preventDefault()
    const trigger = e.target.closest('button') || e.currentTarget.querySelector('.ag-label')
    const rect = trigger.getBoundingClientRect()
    const keyboard = e.type === 'keydown' || (!e.clientX && !e.clientY)
    setMenu({ id: chat.id, trigger,
      x: keyboard ? rect.left + 12 : e.clientX, y: keyboard ? rect.bottom : e.clientY })
  }
  const matches = text => !search || text.toLowerCase().includes(search.trim().toLowerCase())
  const queued = (data.tasks || []).filter(t => ['queued', 'running'].includes(t.status))
  const channels = data.channels
  const pinned = data.chats.filter(c => c.pinned && matches(c.title))
  const recent = data.chats.filter(c => !c.pinned && matches(c.title)).slice(0, search ? undefined : 20)
  const menuChat = menu && (data.chats.find(c => c.id === menu.id) || channels.find(c => c.connected && c.id === menu.id))
  const groups = data.projects.map(p => {
    const current = project?.id === p.id
    const chats = data.chats.filter(c => c.project === p.id && (matches(p.name) || matches(c.title)))
    const expanded = !!search || !(fold[p.id] ?? !current)
    const visible = expanded ? chats.slice(0, more[p.id] || search ? undefined : 5) : []
    return { p, current, chats, expanded, visible }
  })
  const inProject = groups.some(group => group.visible.some(c => c.id === chatId))
  const selected = !inProject || (section === 'recent' && (pinned.some(c => c.id === chatId) || recent.some(c => c.id === chatId))) ? 'recent' : 'project'
  const row = source => chat => h('div', { key: chat.id, onContextMenu: e => showMenu(e, chat),
    onKeyDown: e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) showMenu(e, chat) },
    className: 'ag-row ag-chat' +
    (chatId === chat.id && (source === 'channel' || source === selected) ? ' selected' : '') },
    workflowLink(shell, chat),
    button(chat.title, () => select(chat.project, chat, chat.provider, source),
      [chat.channel && icon('chat'), scrollTitle(chat.title)], chatLabel(chat)),
    chat.pinned && h('i', { className: 'ag-pinned', role: 'img', 'aria-label': '已置顶' }, icon('pin', 13)),
    chat.queued ? h('small', { className: 'fx-side-count' }, '排队中')
    : chat.running && h('i', { className: chat.waiting ? 'ag-wait' : 'ag-spin', title: chat.waiting ? '等待确认' : '进行中' }))
  return h('aside', { className: 'ag-side' },
    h('input', { className: 'ag-search', type: 'search', value: search, placeholder: '搜索项目或聊天',
      'aria-label': '搜索项目或聊天', onChange: e => filter(e.target.value),
      onKeyDown: e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) filter('') } }),
    button('新聊天', () => project ? select(project.id) : open({ type: 'add' }), [icon('new'), '新聊天'], { className: 'ag-new' }),
    h('div', { className: 'ag-row' + (section === 'queue' ? ' selected' : '') },
      button('Agent 队列', showQueue, [icon('menu'), 'Agent 队列'], { className: 'ag-label' }),
      queued.some(t => t.waiting) && h('i', { className: 'ag-wait', title: '等待确认' }),
      queued.length > 0 && h('span', { className: 'fx-side-count' }, queued.length)),
    channels.filter(c => c.connected && matches(c.title)).map(row('channel')),
    h('div', { className: 'ag-tree fx-scroll', onScroll: () => setMenu(null) },
      !!pinned.length && h('div', { className: 'ag-section' }, '置顶'),
      pinned.map(row('recent')),
      h('div', { className: 'ag-section' }, '项目', button('添加项目', () => open({ type: 'add' }), icon('plus'))),
      groups.map(({ p, current, chats, expanded, visible }) => {
        if (!matches(p.name) && !chats.length) return null
        return h('div', { key: p.id, className: 'ag-group' },
          h('div', { className: 'ag-row' + (current && !chatId && section !== 'queue' ? ' selected' : '') },
            button(p.cwd, () => {
              collapse({ ...fold, [p.id]: current && !chatId ? expanded : false })
              if (!current || chatId || section === 'queue') select(p.id)
            }, [icon(expanded ? 'open' : 'folder'), scrollTitle(p.name)], {
              className: 'ag-label', 'aria-expanded': !!expanded, title: undefined,
              ref(node) { if (node) titleDetails.set(node, () => [['项目目录', p.cwd]]) },
            }),
            !p.self && button('项目设置', () => open({ type: 'project', project: p }), icon('more'), { className: 'ag-hover' }),
            button('在 ' + p.name + ' 新建聊天', () => { collapse({ ...fold, [p.id]: false }); select(p.id) },
              icon('new', 15), { className: 'ag-hover' })),
          expanded && h('div', { className: 'ag-nested' },
            visible.map(row('project')),
            !search && chats.length > 5 && button(more[p.id] ? '收起' : '展开显示',
              () => expand({ ...more, [p.id]: !more[p.id] }), undefined, { className: 'ag-more' })))
      }),
      !!recent.length && h('div', { className: 'ag-section' }, '最近'),
      recent.map(row('recent')),
      channels.some(c => !c.connected) && button('通讯会话历史', () => open({ type: 'channels' })),
      button('已归档对话', () => open({ type: 'archive' }))),
    menuChat && h(ChatMenu, { target: menu, chat: menuChat, dismiss: setMenu, updateChat, open }))
}

function Binding({ source, project, update, connect }) {
  const [rows, setRows] = useState([])
  const [loading, load] = useState(true)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const binding = project.bindings[source.id]
  const [key, setKey] = useState(binding?.key || '')
  const [site, setSite] = useState(binding?.site || '')
  useEffect(() => {
    let live = true
    api('/sources/' + source.id).then(items => { if (live) setRows(items) })
      .catch(e => { if (live) fail(e.message) }).finally(() => { if (live) load(false) })
    return () => { live = false }
  }, [source.id])
  async function save(value) {
    wait(true)
    fail('')
    try {
      const result = await api('/projects/' + project.id + '/binding', { app: source.id, key: value, site })
      update(result)
      setKey(result.bindings[source.id]?.key ?? '')
      setSite(result.bindings[source.id]?.site ?? '')
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  return h('form', { onSubmit: e => { e.preventDefault(); save(key) } },
    h('div', { className: 'ag-line' }, h('strong', null, source.name),
      binding && h('span', null, binding.name + ' · ' + binding.key),
      binding && button('解除绑定', () => save(null), undefined, { disabled: busy })),
    !!rows.length && h(Dropdown, {
      label: source.name + ' 项目', value: rows.findIndex(x => x.key === key && (x.site ?? '') === site),
      options: [[-1, '选择项目或在下方填写'], ...rows.map((r, i) => [i, r.name + ' · ' + r.key + (r.site ? ' · ' + r.site : '')])],
      onChange: value => {
        const item = rows[Number(value)]
        setKey(item?.key ?? '')
        setSite(item?.site ?? '')
      },
    }),
    h('div', { className: 'ag-line' },
      h('input', { required: true, value: key, 'aria-label': source.name + ' 项目编号',
        placeholder: loading ? '正在加载项目…' : source.id === 'tapd' ? 'TAPD 项目 ID' : '项目键，如 FLOW',
        onChange: e => setKey(e.target.value) }),
      h('button', { className: 'ag-primary', disabled: busy || !key.trim() }, busy ? '验证中…' : '验证并绑定')),
    error && h('div', { className: 'ag-error' }, error, connect && button('前往 Apps', connect)))
}

export function Dialog({ dialog, close, data, update, select, shell, insert, FilePicker }) {
  const ref = useRef(null)
  const { type, chat } = dialog
  const [project, setProject] = useState(dialog.project)
  const [value, set] = useState(chat?.title ?? '')
  const [browsing, browse] = useState(false)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const bindings = Object.keys(project?.bindings ?? {})
  const [source, setSource] = useState(bindings[0])
  const [archive, setArchive] = useState(null)
  useEffect(() => {
    if (type === 'archive') api('/archive').then(setArchive).catch(e => fail(e.message))
  }, [type])
  async function restore(entry) {
    wait(true)
    try {
      await api('/chats/' + entry.id + '/restore', {})
      await update()
      select(entry.project, entry)
      close()
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  useEffect(() => {
    const el = ref.current
    el.showModal()
    if (type === 'rename') {
      const input = el.querySelector('#ag-dialog-value')
      input.focus({ preventScroll: true })
      input.select()
    }
    return () => el.close()
  }, [])
  const labels = {
    add: ['添加项目', '项目目录绝对路径', '添加'],
    project: ['项目设置'], rename: ['重命名会话', '会话标题', '保存'], archive: ['已归档对话'], channels: ['通讯会话历史'],
    issue: ['引用工作项', source === 'tapd' ? '缺陷 ID' : '工作项键，如 FLOW-123', '插入输入框'],
  }[type]
  async function submit() {
    wait(true)
    fail('')
    try {
      if (type === 'issue') {
        const issue = await api('/projects/' + project.id + '/issue', { app: source, id: value })
        insert('[' + source + ' ' + issue.id + '] ' + issue.title + '\n' + issue.description + '\n')
      } else if (type === 'add') {
        const { id } = await api('/projects', { cwd: value })
        await update()
        select(id)
      } else if (type === 'rename') {
        await api('/chats/' + encodeURIComponent(chat.id) + '/edit', { title: value })
        await update()
      } else {
        await api('/projects/' + project.id + '/hide', {})
        await update()
      }
      close()
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  return h('dialog', { className: 'ag-dialog', ref, onCancel: close },
    h('header', null, labels[0], button('关闭', close, icon('close'))),
    type === 'channels' ? h('div', null,
      h('p', null, '已断开的会话仅供查看。重新扫码会创建独立的新会话。'),
      data.channels.filter(c => !c.connected).map(entry => h('div', { key: entry.id, className: 'ag-line' },
        scrollTitle(entry.title + ' · ' + entry.projectName), h('small', null, new Date(entry.updated).toLocaleString()),
        button('查看', () => { select(entry.project, entry); close() }))))
    : type === 'archive' ? h('div', null,
      archive?.length === 0 && h('p', null, '暂无已归档对话'),
      archive?.map(entry => h('div', { key: entry.id, className: 'ag-line' }, workflowLink(shell, entry), scrollTitle(entry.title),
        button('恢复', () => restore(entry), undefined, { disabled: busy }))))
    : type === 'project' ? h('div', null, h('p', null, project.cwd),
      data.sources.map(s => h(Binding, { key: s.id, source: s, project,
        connect: shell.pages().includes('apps') ? () => shell.navigate('apps') : null,
        update: p => { setProject(p); update() },
      })),
      !data.sources.length && h('p', null, '启用 Apps 和项目连接插件后即可绑定。'),
      h('footer', null, button('从列表移除', submit, undefined, { className: 'ag-danger', disabled: busy }),
        button('完成', close, undefined, { className: 'ag-primary' })))
    : h('form', { onSubmit: e => { e.preventDefault(); submit() } },
      type === 'issue' && h(Dropdown, {
        label: '工作项来源', value: source, onChange: setSource,
        options: bindings.map(id => [id, id + ' · ' + project.bindings[id].key]),
      }),
      h('label', { htmlFor: 'ag-dialog-value' }, labels[1]),
      h('div', { className: 'ag-line' },
        h('input', { id: 'ag-dialog-value', autoFocus: true, required: true, value, onChange: e => set(e.target.value),
          maxLength: type === 'rename' ? 100 : undefined, placeholder: type === 'add' ? '/Users/me/projects/my-app' : labels[1] }),
        type === 'add' && FilePicker && button('选择文件夹', () => browse(true), [icon('open'), '浏览'], { disabled: busy })),
      type === 'add' && h('small', null, '使用运行 flowx 的计算机上的目录。Agent 将在这里工作。'),
      h('footer', null, type === 'rename' && button('取消', close),
        h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !value.trim() }, busy ? '处理中…' : labels[2]))),
    browsing && h(FilePicker, { mode: 'directory', initial: value.trim() || undefined,
      onClose: path => { browse(false); if (path) { set(path); fail('') } } }),
    error && h('div', { className: 'ag-error' }, error))
}
