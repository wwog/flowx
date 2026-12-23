import { webSession } from './session.ts'
import { webProjects } from './web.ts'
import { openBrowser, type OpenBrowser } from './browser.ts'
import { options, tapdService } from './service.ts'
import { registerProjects } from '@flowx/projects'
import { profile } from './discovery.ts'
import { projects } from './projects.ts'
import type { Context } from '@flowx/kernel'
import type { Connector } from '@flowx/apps'

export const inject = ['apps', 'server']

const tapd = {
  workspaces: grant => [{ site: '', name: grant.label }],
  id: 'tapd',
  name: 'TAPD',
  description: '浏览项目、需求、任务和缺陷',
  category: '项目管理',
  view: 'projects',
  icon: { color: '#008dc7', path: 'M2 4h20l-2.5 4H14l-2 12H7.5l2-12H4z' },
  token: {
    fields: [],
    hint: '粘贴个人令牌，连接后自动获取你参与的 TAPD 项目。',
    help: { label: '获取 TAPD 个人令牌', url: 'https://www.tapd.cn/personal_settings/index?tab=personal_token' },
    async verify(token, { account }) {
      const user = await profile(token, account)
      return { label: user.name || user.nick || String(user.id), resourceIds: [] }
    },
  },
  oauth: {
    clientIdEnv: 'FLOWX_TAPD_CLIENT_ID',
    clientSecretEnv: 'FLOWX_TAPD_CLIENT_SECRET',
    authorize({ clientId, redirectUri, state }) {
      const url = new URL('https://www.tapd.cn/oauth/')
      url.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
        auth_by: 'user', scope: 'story#read bug#read', state,
      }).toString()
      return url
    },
    async exchange({ clientId, clientSecret, code, redirectUri }) {
      const response = await fetch('https://api.tapd.cn/tokens/request_token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64') },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
      })
      if (!response.ok) throw new Error('TAPD authorization failed')
      const result = await response.json() as {
        status: number
        data?: { access_token: string; expires_in: number; resource?: { workspace_id: number } }
      }
      const token = result.data
      const id = String(token?.resource?.workspace_id)
      const ttl = Number(token?.expires_in)
      if (result.status !== 1 || typeof token?.access_token !== 'string' || !token.access_token ||
        !Number.isFinite(ttl) || ttl <= 0 || !/^\d+$/.test(id)) {
        throw new Error('Invalid TAPD grant')
      }
      return {
        accessToken: token.access_token, expiresAt: Date.now() + ttl * 1000,
        label: '项目 ' + id, resourceIds: [id],
      }
    },
  },
} satisfies Connector

export function apply(ctx: Context, raw?: unknown) {
  const desktop = ctx.get<{ helper(plugin: string, name: string): string | undefined }>('desktop')
  const helper = desktop?.helper(ctx.fiber.name, 'tapd-session')
  registerTapd(ctx, raw, helper ? openBrowser.bind(null, helper) : undefined)
}

export function registerTapd(ctx: Context, raw: unknown, open?: OpenBrowser) {
  const config = (raw ?? {}) as { dataDir: string; callbackPort?: number; allowToken?: boolean; allowOAuth?: boolean }
  const oauth = config.allowOAuth === true || config.allowToken === false
    ? { ...tapd.oauth, callbackPort: config.callbackPort ?? 18781 }
    : undefined
  const token = config.allowToken === true ? {
    ...tapd.token,
    fields: [{ name: 'account', label: 'API 用户名', placeholder: '使用个人令牌时留空' }],
    hint: '推荐使用个人令牌。API 用户须有用户信息读取权限。',
  } : tapd.token
  const connector: Connector = {
    ...tapd,
    token: config.allowToken === false ? undefined : token,
    oauth,
  }
  let web: ReturnType<typeof webProjects> | undefined
  if (open) {
    const session = webSession(ctx, connector, open)
    connector.qr = session.qr
    connector.onReset = session.close
    web = webProjects(session)
    web.projects.options = (grant, input) => options(grant, input, web)
  }
  const api = { ...projects, options }
  const directory = registerProjects(ctx, config.dataDir, connector, grant =>
    grant.method === 'qr' && web ? web.projects : api)
  ctx.provide('tapd', tapdService(ctx, directory, web))
}
