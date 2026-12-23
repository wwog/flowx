import type { Context } from '@flowx/kernel'
import type { Connection } from '@flowx/apps'
import { HttpError } from '@flowx/server'
import { dataRoot, native, open, type Config, type SDK } from './native.ts'
import { nickname, options } from './options.ts'
import { environment, scan, type Login } from './qr.ts'

export { send, type SDK, type Message, type Outgoing } from './native.ts'
export const inject = ['apps', 'server']

export interface Session {
  account: string
  sdk: SDK
  current(): boolean
}

declare module '@flowx/kernel' {
  interface Context {
    tmm: { session(): Promise<Session> }
  }
}

export function apply(ctx: Context, raw: unknown) {
  const config = raw as Config
  let active: Promise<SDK> | undefined
  let profile: { device: string; name: Promise<string> } | undefined
  let disposed = false

  async function readProfile(grant: Connection) {
    if (grant.method !== 'qr') throw new Error('Invalid TMM connection')
    const login = grant.fields as Login
    if (profile?.device !== login.device) {
      profile = { device: login.device, name: nickname(login, grant.fields.token).catch(() => '') }
    }
    const pending = profile
    const name = await pending.name
    if (!name && profile === pending) profile = undefined
    return { nickname: name || '昵称暂不可用', environment: environment(login.env) }
  }

  function close() {
    profile = undefined
    void active?.then(async sdk => {
      // Native callbacks retain the Node event loop even after SDK shutdown.
      try { sdk.removeEventBridge('messagesUpsert') } finally { await sdk.destroy() }
    }).catch(() => {})
    active = undefined
  }

  function activate(opening: Promise<SDK>) {
    const job = active = opening.then(async sdk => {
      try {
        sdk.setEventBridge('messagesUpsert', () => {
          if (active === job) ctx.emit('tmm/messages')
        })
        return sdk
      } catch {
        await sdk.destroy().catch(() => {})
        throw new HttpError(503, 'TMM_EVENTS', 'TMM 原生模块无法接收消息，请检查 SDK 版本')
      }
    })
    return job
  }

  async function session(grant?: Connection): Promise<Session> {
    const connection = grant ?? await ctx.apps.connection('tmm')
    if (disposed || connection?.method !== 'qr' || (!grant && !ctx.apps.isCurrent('tmm', connection))) {
      throw new HttpError(409, 'TMM_DISCONNECTED', '请先在 Apps 中连接 TMM')
    }
    const fields = connection.fields as Login
    const job = active ?? activate(open(config, fields))
    try {
      const sdk = await job
      const current = () => active === job && !disposed
      if (!current()) throw new HttpError(409, 'TMM_CHANGED', 'TMM 连接已变更')
      return { account: fields.env + '/' + fields.account, sdk, current }
    } catch (error) {
      if (active === job) active = undefined
      throw error
    }
  }

  ctx.apps.register({
    id: 'tmm', name: 'TMM', category: '即时通讯',
    view: 'tmm',
    workspaces: grant => [{ site: '', name: grant.accountName ?? grant.label }],
    description: '扫码连接 TMM，向会话发送消息并等待回复。',
    icon: { color: '#176ee9', path: 'M3 3h18v13H10l-6 5v-5H3zM7 6v2h4v5h2V8h4V6z' },
    qr: {
      environment: true,
      async profile(grant) {
        const { nickname, environment } = await readProfile(grant)
        return { accountName: nickname, label: nickname + ' · ' + environment }
      },
      async start({ dev }) {
        native(config)
        return scan(dev, async (fields, code) => {
          // Verify the new device before replacing the previous connection.
          const sdk = await open(config, fields, code)
          return connected => {
            if (!connected || disposed) void sdk.destroy().catch(() => {})
            else {
              const job = activate(Promise.resolve(sdk))
              void job.catch(() => { if (job === active) active = undefined })
              ctx.emit('tmm/messages')
            }
          }
        })
      },
      async probe(grant) {
        const client = await session(grant)
        await client.sdk.getAllChatList()
        if (client.current()) profile = undefined
      },
    },
    onReset: close,
  })
  ctx.provide('tmm', { session })
  ctx.effect(() => () => { disposed = true; close() })
  ctx.server.route('POST', '/api/apps/tmm/profile', async req => {
    ctx.apps.checkRequest(req)
    const grant = await ctx.apps.connection('tmm')
    if (grant?.method !== 'qr' || !ctx.apps.isCurrent('tmm', grant)) {
      throw new HttpError(409, 'TMM_DISCONNECTED', '请先在 Apps 中连接 TMM')
    }
    // The account and storage location are still useful while the SDK is offline.
    const [info, chats] = await Promise.all([
      readProfile(grant),
      session(grant).then(client => client.sdk.getAllChatList()).catch(() => undefined),
    ])
    if (disposed || !ctx.apps.isCurrent('tmm', grant)) throw new HttpError(409, 'TMM_CHANGED', 'TMM 连接已变更')
    return {
      ...info,
      dataDir: dataRoot(config),
      chats: chats && {
        groups: chats.filter(chat => chat.aChatId.startsWith('g_')).length,
        direct: chats.filter(chat => chat.aChatId.startsWith('s_')).length,
      },
    }
  })
  ctx.server.route('POST', '/api/apps/tmm/options', async req => {
    ctx.apps.checkRequest(req)
    const client = await session()
    const grant = await ctx.apps.connection('tmm')
    if (!client.current() || grant?.method !== 'qr') throw new HttpError(409, 'TMM_CHANGED', 'TMM 连接已变更')
    const page = await options(client, grant.fields as Login, grant.fields.token, req.body ?? {}).catch(error => {
      if (error instanceof HttpError) throw error
      throw new HttpError(503, 'TMM_CHATS', '无法读取 TMM 会话，请重试')
    })
    if (!client.current()) throw new HttpError(409, 'TMM_CHANGED', 'TMM 连接已变更')
    return page
  })
}
