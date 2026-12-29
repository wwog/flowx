/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('unconfirmed imports do not show a stop, and reading them clears both dots without consuming the next reply', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  windowStream(t)
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', bindings: {} }
  const provider = { id: 'codex', name: 'Codex', projectSessions: true, modes: [{ id: 'auto', name: '帮我批准' }] }
  const chat = { id: 'c', title: '同步中的聊天', project: 'p', provider: provider.id, canSync: true, unreadTurn: 'partial' as string | null }
  const partial = { id: 'partial', chat: chat.id, status: 'interrupted', input: { text: '啦啦啦', imported: true, images: [] }, items: [] }
  const reply = { ...partial, id: 'final', status: 'completed', items: [{ id: 'a', type: 'message', text: '收到' }] }
  let focused = false, ready = false
  const reads: string[] = []
  t.mock.method(document, 'hasFocus', () => focused)
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [], providers: [provider] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [ready ? reply : partial], requests: [] })
    if (url === '/api/agent/chats/c/sync') {
      if (ready) chat.unreadTurn = reply.id
      return Response.json({ occupied: true, added: Number(ready), inProgress: !ready })
    }
    if (url === '/api/agent/chats/c/read') {
      reads.push(JSON.parse(String(init.body)).turn)
      chat.unreadTurn = null
    } else if (url !== '/api/agent/chats/c/view') throw Error(url)
    return Response.json({})
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: 'p', chat: 'c' })
  const dots = () => document.querySelectorAll('.ag-tree .ag-unread').length
  const list = await waitFor(() => document.querySelector<HTMLElement>('.ag-messages'))
  await waitFor(() => document.querySelector('.ag-occupied')?.textContent.includes('正在等待其他应用的回复'))
  assert.equal(dots(), 2)
  assert.match(list.textContent, /啦啦啦/)
  assert.doesNotMatch(list.textContent, /已停止/)
  focused = true
  window.dispatchEvent(new window.Event('focus'))
  await waitFor(() => dots() === 0)
  assert.deepEqual(reads, ['partial'])
  await waitFor(() => document.querySelector('.ag-occupied button:enabled'))
  ready = true
  window.dispatchEvent(new window.Event('focus'))
  await waitFor(() => list.textContent.includes('收到') && reads.at(-1) === 'final' && dots() === 0)
  assert.deepEqual(reads, ['partial', 'final'])
  assert.doesNotMatch(list.textContent, /已停止/)
  assert.equal(list.querySelectorAll('article').length, 1)
})

test('returning to a Flowx chat refreshes the suffix, preserves the draft and offers retry, branch and release', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  windowStream(t)
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', bindings: {} }
  const provider = { id: 'codex', name: 'Codex', projectSessions: true, modes: [{ id: 'auto', name: '帮我批准' }] }
  const chat = { id: 'c', title: '已绑定的对话', project: 'p', provider: provider.id, canSync: true, canRelease: true }
  const chats = [chat]
  const turn = (id: string) => ({ id, chat: chat.id, status: 'completed', input: { text: '问题', images: [], sentAt: 1 },
    items: [{ id: 'a', type: 'message', text: '回复 ' + id, sentAt: 2 }] })
  const turns = [turn('one')]
  let occupied = false, syncs = 0, releases = 0, branch = ''
  const submissions: any[] = []
  const views = new Set<string>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats, channels: [], providers: [provider] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c' || url === '/api/agent/chats/b') return Response.json({ turns, requests: [], canBranch: true })
    if (url === '/api/agent/chats/c/sync') {
      syncs++
      views.add(JSON.parse(String(init.body)).view)
      const added = occupied && turns.length === 1
      if (added) turns.push(turn('two'))
      return Response.json({ occupied, added: Number(added) })
    }
    if (url === '/api/agent/turns') {
      submissions.push(JSON.parse(String(init.body)))
      return Response.json({ error: { message: '对话已有新消息' } }, { status: 409 })
    }
    if (url === '/api/agent/chats/c/release') releases++
    else if (url === '/api/agent/chats/c/branch') {
      branch = JSON.parse(String(init.body)).turn
      chats.push({ ...chat, id: 'b', title: '新分支', canSync: false })
      return Response.json({ chat: 'b', project: project.id, provider: provider.id })
    } else if (url !== '/api/agent/chats/c/view') throw Error(url)
    return Response.json({})
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'c' })
  const wait = (selector: string) => waitFor(() => document.querySelector<HTMLElement>(selector), selector)
  const click = async (selector: string) => (await wait(selector)).click()
  const input = () => document.querySelector<HTMLTextAreaElement>('.ag-box textarea')
  await waitFor(() => syncs && input())
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), '保留草稿')
  input()!.dispatchEvent(new window.Event('input', { bubbles: true }))
  const tree = await wait('.ag-tree')
  tree.scrollTop = 81
  const list = await wait('.ag-messages')
  list.scrollTop = 143
  const label = await wait('.ag-nested .ag-label')
  label.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await click('.ag-chat-menu [aria-label="释放会话"]')
  await waitFor(() => releases === 1)
  assert.equal(syncs, 1)
  occupied = true
  window.dispatchEvent(new window.Event('focus'))
  const warning = await wait('.ag-occupied')
  assert.match(warning.textContent, /此聊天已在其他应用中打开.*重试.*创建聊天分支/)
  assert.equal(input(), null)
  assert.match(list.textContent, /回复 one.*回复 two/s)
  assert.equal(tree.scrollTop, 81)
  assert.equal(list.scrollTop, 143)
  occupied = false
  await click('.ag-occupied [aria-label="重试"]')
  await waitFor(() => input()?.value === '保留草稿')
  assert.equal(list.scrollTop, 143)
  assert.equal(views.size, 1)

  // Another window may have already synced a newer turn. Our own sync then
  // reports nothing added, even when this window is still showing the old tip.
  await click('.ag-box [aria-label="发送"]:enabled')
  await waitFor(() => document.querySelector('.ag-error')?.textContent.includes('对话已有新消息'))
  assert.equal(submissions[0].after, 'two')
  assert.equal(input()?.value, '保留草稿')
  await click('[aria-label="关闭提示"]')

  // WebKit first clamps the bottom to the space without either panel.
  // The final panel is 78px high, leaving a false 78px scroll gap.
  let top = 500
  const locked = () => !!document.querySelector('.ag-occupied')
  Object.defineProperties(list, {
    scrollHeight: { value: 900 },
    clientHeight: { get: () => locked() ? 423 : 400 },
    scrollTop: {
      get: () => locked() && top === 500 ? 399 : top,
      set: (value: number) => { top = Math.min(900 - list.clientHeight, value) },
    },
  })
  list.dispatchEvent(new window.Event('scroll'))
  occupied = true
  document.dispatchEvent(new window.Event('visibilitychange'))
  await wait('.ag-occupied')
  assert.equal(list.scrollTop, 477)
  await click('.ag-occupied [aria-label="创建聊天分支"]')
  await wait('.ag-head [aria-label="新分支"], .ag-nested .selected [aria-label="新分支"]')
  assert.equal(branch, 'two')
  assert.equal(document.querySelector('.ag-occupied'), null)
  assert.equal(syncs, 5)
})
