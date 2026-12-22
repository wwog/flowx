import { setTimeout as delay } from 'node:timers/promises'
import { HttpError } from '@flowx/server'
import type { Session } from './index.ts'
import { request, type Login } from './qr.ts'

function peer(chat: string, account: string) {
  if (!chat.startsWith('s_')) return
  const pair = chat.slice(2)
  if (pair.startsWith(account + '_')) return pair.slice(account.length + 1)
  if (pair.endsWith('_' + account)) return pair.slice(0, -account.length - 1)
}

function name(value: unknown, id: string) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text === id ? '' : text
}

function displayName(row: { id: string; name?: string; f_name?: string; l_name?: string }) {
  return name(row.name, row.id) || name([row.f_name, row.l_name].filter(Boolean).join(' '), row.id)
}

export async function nickname({ env, device, account }: Login, token: string) {
  const data = await request(env === 'Dev', device, 'getUserListInfo', { ids: [account] }, token, 2000)
  const self = Array.isArray(data.items) && data.items.find(item => item?.id === account)
  return self ? displayName(self) : ''
}

export async function options(client: Session, login: Login, token: string, input: { field?: string; chatId?: string }) {
  const { sdk } = client
  async function items(api: string, body: Record<string, unknown>) {
    if (!client.current()) throw new Error('Disconnected')
    const data = await request(login.env === 'Dev', login.device, api, body, token)
    if (!Array.isArray(data.items)) throw new Error('Invalid TMM directory')
    return data.items
  }

  async function names(api: 'getGroups' | 'getUserListInfo', ids: string[]) {
    const result = new Map<string, string>()
    for (let i = 0; i < ids.length; i += 40) {
      const batch = ids.slice(i, i + 40)
      const rows = await items(api, { ids: batch }).catch(() => [])
      for (const row of rows) {
        if (!batch.includes(row?.id)) continue
        const label = displayName(row)
        if (label) result.set(row.id, label)
      }
    }
    return result
  }

  // Login resolves before the native SDK has necessarily received its first conversation snapshot.
  let chats = await sdk.getAllChatList()
  for (let i = 0; !chats.length && i < 6 && client.current(); i++) {
    await delay(500)
    chats = await sdk.getAllChatList()
  }
  if (!chats.length) throw new HttpError(503, 'TMM_SYNC', '暂未同步到会话，请稍后刷新列表')
  const peers = new Map<string, string>()
  const groups: string[] = []
  for (const chat of chats) {
    const id = chat.aChatId
    const user = peer(id, login.account)
    if (user) peers.set(id, user)
    if (id.startsWith('g_')) groups.push(id)
  }
  if (input.field === 'sender' || input.field === 'members') {
    const id = input.chatId
    let ids: string[]
    if (!id) ids = [...peers.values()]
    else if (peers.has(id)) ids = [peers.get(id)!]
    else if (groups.includes(id)) ids = (await items('getGroupMemberIds', { id })).filter(x => typeof x === 'string')
    else throw new HttpError(409, 'TMM_CHAT', '请重新选择会话')
    const users = await names('getUserListInfo', [...new Set(ids)])
    if (!users.size) throw new HttpError(503, 'TMM_MEMBERS', '暂时无法读取成员名称，请检查会话或重新扫码')
    return { items: Array.from(users, ([value, label]) => ({ value, label })) }
  }

  const [groupNames, users] = await Promise.all([
    names('getGroups', groups), names('getUserListInfo', [...new Set(peers.values())]),
  ])
  const choices = chats.sort((a, b) => b.displayTime - a.displayTime).flatMap(chat => {
    const value = chat.aChatId
    const user = peers.get(value)
    const label = groupNames.get(value) || (user && users.get(user)) ||
      name(chat.name, value) || name(chat.subName, value)
    if (!value || !label || label === user) return []
    return [{ value, label, group: user ? '单聊' : '群聊' }]
  })
  if (!choices.length) throw new HttpError(503, 'TMM_NAMES', '暂时无法读取会话名称，请刷新或在 Apps 中重新扫码')
  return { items: choices, ...(choices.length < chats.length && { warning: '部分会话名称尚未同步，可刷新列表重试' }) }
}
