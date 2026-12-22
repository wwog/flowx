import { projects } from './projects.ts'
import type { Context } from '@flowx/kernel'
import { fetchProfile, invalidBinding, type Connector } from '@flowx/apps'

export const inject = ['apps']

async function requestToken(params: Record<string, string>) {
  const response = await fetch('https://auth.atlassian.com/oauth/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  })
  if (!response.ok) throw new Error('Jira authorization failed')
  const token = await response.json() as { access_token: string; refresh_token: string; expires_in: number }
  const ttl = Number(token.expires_in)
  if (typeof token.access_token !== 'string' || !token.access_token ||
    typeof token.refresh_token !== 'string' || !token.refresh_token || !Number.isFinite(ttl) || ttl <= 0) {
    throw new Error('Invalid Jira grant')
  }
  return { accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt: Date.now() + ttl * 1000 }
}

const jira: Connector = {
  projects,
  id: 'jira',
  name: 'Jira',
  description: '查看 Jira 项目和工作项',
  category: '项目管理',
  icon: { color: '#1769ec', path: 'M2 11h8a3 3 0 0 1 3 3v8a4 4 0 0 1-4-4v-3H6a4 4 0 0 1-4-4M6 6h9a3 3 0 0 1 3 3v9a4 4 0 0 1-4-4v-4h-4a4 4 0 0 1-4-4M11 1h9a3 3 0 0 1 3 3v9a4 4 0 0 1-4-4V5h-4a4 4 0 0 1-4-4' },
  token: {
    fields: [
      { name: 'url', label: '服务地址', type: 'url', required: true, placeholder: 'https://team.atlassian.net' },
      { name: 'account', label: '邮箱或用户名', placeholder: '使用 Bearer Token 时留空' },
    ],
    hint: 'Jira Cloud 使用邮箱和 API Token。自建 Jira 使用个人访问令牌时可留空账号。请确认服务地址可信。',
    help: { label: '获取 Jira Cloud API Token', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' },
    async verify(token, fields) {
      const raw = fields.url
      const url = URL.parse(raw)
      if (!url || !/^https:\/\//i.test(raw) || url.username || url.password || /[?#\\]/.test(raw)) {
        invalidBinding('服务地址须使用 HTTPS，不能包含账号、密码、查询参数或片段')
      }
      fields.url = url.href.replace(/\/+$/, '')
      const profile = await fetchProfile(fields.url + '/rest/api/2/myself', token, fields.account) as {
        displayName?: string; active?: boolean
      }
      if (typeof profile.displayName !== 'string' || !profile.displayName.trim() || profile.active === false) {
        invalidBinding('无法确认 Jira 账户，请检查服务地址和令牌')
      }
      return { label: profile.displayName + ' · ' + url.host, resourceIds: [fields.url] }
    },
  },
  oauth: {
    clientIdEnv: 'FLOWX_JIRA_CLIENT_ID',
    clientSecretEnv: 'FLOWX_JIRA_CLIENT_SECRET',
    authorize({ clientId, redirectUri, state }) {
      const url = new URL('https://auth.atlassian.com/authorize')
      url.search = new URLSearchParams({
        audience: 'api.atlassian.com', client_id: clientId, redirect_uri: redirectUri,
        response_type: 'code', scope: 'read:jira-work offline_access', prompt: 'consent', state,
      }).toString()
      return url
    },
    async exchange({ clientId, clientSecret, code, redirectUri }) {
      const token = await requestToken({
        grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
        code, redirect_uri: redirectUri,
      })
      const response = await fetch('https://api.atlassian.com/oauth/token/accessible-resources', {
        headers: { authorization: 'Bearer ' + token.accessToken, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw new Error('Cannot read Jira sites')
      const sites = await response.json() as { id: string; name: string; scopes: string[] }[]
      const allowed = sites.filter(site => site.id && site.name && site.scopes.includes('read:jira-work'))
      if (!allowed.length) throw new Error('No Jira site authorized')
      return { ...token, label: allowed.map(site => site.name).join('、'), resourceIds: allowed.map(site => site.id) }
    },
    async refresh({ clientId, clientSecret, connection }) {
      const token = await requestToken({
        grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret,
        refresh_token: connection.refreshToken!,
      })
      return { ...connection, ...token }
    },
  },
}

export function apply(ctx: Context) {
  ctx.apps.register(jira)
}
