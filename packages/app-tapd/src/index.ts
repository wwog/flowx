import { projects } from './projects.ts'
import type { Context } from '@flowx/kernel'
import { fetchProfile, invalidBinding, type Connector } from '@flowx/apps'

export const inject = ['apps']

const tapd = {
  projects,
  id: 'tapd',
  name: 'TAPD',
  description: '查看项目中的需求和缺陷',
  category: '项目管理',
  icon: { color: '#008dc7', path: 'M2 4h20l-2.5 4H14l-2 12H7.5l2-12H4z' },
  token: {
    fields: [
      { name: 'account', label: 'API 用户名', placeholder: '使用个人令牌时留空' },
      { name: 'project', label: '项目 ID', placeholder: '填写后验证该项目的缺陷读取权限' },
    ],
    hint: '个人令牌可直接验证。使用 API 用户名时，请同时填写项目 ID。',
    help: { label: '获取 TAPD 个人令牌', url: 'https://www.tapd.cn/personal_settings/index?tab=personal_token' },
    async verify(token, { account, project }) {
      if (account && !project) invalidBinding('使用 API 用户名时请填写项目 ID')
      if (project && !/^\d+$/.test(project)) invalidBinding('项目 ID 必须是数字')
      const endpoint = project ? 'bugs?workspace_id=' + project + '&limit=1&fields=id' : 'users/info'
      const result = await fetchProfile('https://api.tapd.cn/' + endpoint, token, account) as {
        status: number | string
        data: { id?: string; name?: string; nick?: string } | unknown[]
      }
      if (String(result.status) !== '1') {
        invalidBinding('TAPD 验证失败，请检查令牌或填写有缺陷读取权限的项目 ID')
      }
      if (project) {
        if (!Array.isArray(result.data)) invalidBinding('无法读取 TAPD 项目')
        return { label: '项目 ' + project, resourceIds: [project] }
      }
      const profile = result.data
      if (!profile || Array.isArray(profile)) invalidBinding('无法获取 TAPD 账户')
      const label = profile.name || profile.nick || String(profile.id ?? '')
      if (!label || typeof label !== 'string') invalidBinding('无法获取 TAPD 账户')
      return { label, resourceIds: [] }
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
  const config = (raw ?? {}) as { callbackPort?: number; allowToken?: boolean }
  ctx.apps.register({
    ...tapd,
    token: config.allowToken === true ? tapd.token : undefined,
    oauth: { ...tapd.oauth, callbackPort: config.callbackPort ?? 18781 },
  })
}
