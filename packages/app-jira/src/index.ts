import { registerProjects } from '@flowx/projects'
import { projects } from './projects.ts'
import { jiraService, options, selectSite, workspaces } from './service.ts'
import type { Context } from '@flowx/kernel'
import { fetchProfile, invalidBinding, type Connector, type OAuthMethod } from '@flowx/apps'

export const inject = ['apps', 'server']

function validateSite(raw: string) {
  const url = URL.parse(raw)
  if (!url || !/^https:\/\//i.test(raw) || url.username || url.password || /[?#\\]/.test(raw)) {
    invalidBinding('服务地址须使用 HTTPS，不能包含账号、密码、查询参数或片段')
  }
  return url.href.replace(/\/+$/, '')
}

async function identify(site: string, token: string, account?: string) {
  const profile = await fetchProfile(site + '/rest/api/2/myself', token, account) as {
    displayName?: string; active?: boolean
  }
  if (typeof profile.displayName !== 'string' || !profile.displayName.trim() || profile.active === false) {
    invalidBinding('无法确认 Jira 账户，请检查服务地址和授权')
  }
  return { accountName: profile.displayName, label: profile.displayName + ' · ' + new URL(site).host, resourceIds: [site] }
}

async function requestToken(params: Record<string, string>, site?: string) {
  const endpoint = site ? site + '/rest/oauth2/latest/token' : 'https://auth.atlassian.com/oauth/token'
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: site ? undefined : { 'content-type': 'application/json' },
    body: site ? new URLSearchParams(params) : JSON.stringify(params),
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

const jira = {
  id: 'jira',
  name: 'Jira',
  description: '浏览项目和事项，在工作流中更新 Jira',
  workspaces,
  checkConfig(grant, config, dynamic) {
    if (dynamic.has('site')) return
    try {
      selectSite(grant, typeof config.site === 'string' ? config.site : '')
    } catch {
      return '请先选择已授权的 Jira 站点'
    }
  },
  category: '项目管理',
  view: 'projects',
  icon: { color: '#1769ec', path: 'M2 11h8a3 3 0 0 1 3 3v8a4 4 0 0 1-4-4v-3H6a4 4 0 0 1-4-4M6 6h9a3 3 0 0 1 3 3v9a4 4 0 0 1-4-4v-4h-4a4 4 0 0 1-4-4M11 1h9a3 3 0 0 1 3 3v9a4 4 0 0 1-4-4V5h-4a4 4 0 0 1-4-4' },
  token: {
    fields: [
      { name: 'url', label: '服务地址', type: 'url', required: true, placeholder: 'https://team.atlassian.net' },
      { name: 'account', label: '邮箱或用户名', placeholder: '使用 Bearer Token 时留空' },
    ],
    hint: 'Jira Cloud 使用邮箱和 API Token。自建 Jira 使用个人访问令牌时可留空账号。请确认服务地址可信。',
    help: { label: '获取 Jira Cloud API Token', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' },
    async verify(token, fields) {
      fields.url = validateSite(fields.url)
      return identify(fields.url, token, fields.account)
    },
  },
  oauth: {
    clientIdEnv: 'FLOWX_JIRA_CLIENT_ID',
    clientSecretEnv: 'FLOWX_JIRA_CLIENT_SECRET',
    authorize({ clientId, redirectUri, state }) {
      const url = new URL('https://auth.atlassian.com/authorize')
      url.search = new URLSearchParams({
        audience: 'api.atlassian.com', client_id: clientId, redirect_uri: redirectUri,
        response_type: 'code', scope: 'read:jira-work read:jira-user write:jira-work offline_access', prompt: 'consent', state,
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
      const writable = allowed.filter(site => site.scopes.includes('write:jira-work') && site.scopes.includes('read:jira-user'))
      if (!writable.length) throw new Error('Missing Jira permissions')
      const profile = await fetchProfile('https://api.atlassian.com/ex/jira/' + encodeURIComponent(writable[0].id)
        + '/rest/api/2/myself', token.accessToken) as { displayName?: string; active?: boolean }
      if (!profile.displayName?.trim() || profile.active === false) throw new Error('Invalid Jira account')
      return {
        ...token, label: allowed.map(site => site.name).join('、'), accountName: profile.displayName,
        resourceIds: allowed.map(site => site.id), writableResourceIds: writable.map(site => site.id),
        resourceNames: Object.fromEntries(allowed.map(site => [site.id, site.name])),
      }
    },
    async refresh({ clientId, clientSecret, connection }) {
      const token = await requestToken({
        grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret,
        refresh_token: connection.refreshToken!,
      })
      return { ...connection, ...token }
    },
  },
} satisfies Connector

function dataCenter(site: string): OAuthMethod {
  return {
    issuer: site,
    clientIdEnv: 'FLOWX_JIRA_CLIENT_ID',
    clientSecretEnv: 'FLOWX_JIRA_CLIENT_SECRET',
    authorize({ clientId, redirectUri, state }) {
      const url = new URL(site + '/rest/oauth2/latest/authorize')
      url.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'WRITE', state,
      }).toString()
      return url
    },
    async exchange({ clientId, clientSecret, code, redirectUri }) {
      const token = await requestToken({
        grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
        code, redirect_uri: redirectUri,
      }, site)
      return { ...token, ...await identify(site, token.accessToken), writableResourceIds: [site] }
    },
    async refresh({ clientId, clientSecret, connection }) {
      const token = await requestToken({
        grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret,
        refresh_token: connection.refreshToken!, redirect_uri: connection.redirectUri,
      }, site)
      return { ...connection, ...token }
    },
  }
}

export function apply(ctx: Context, raw?: unknown) {
  const config = (raw ?? {}) as { dataDir: string; callbackPort?: number; allowToken?: boolean; baseUrl?: string }
  const oauth = config.baseUrl === undefined ? jira.oauth : dataCenter(validateSite(config.baseUrl))
  // A configured issuer must not implicitly enable a user-selected token destination.
  const fallback = config.baseUrl === undefined && config.allowToken === undefined
  ctx.provide('jira', jiraService(ctx))
  registerProjects(ctx, config.dataDir, {
    ...jira,
    token: fallback ? { ...jira.token, onlyWithoutOAuth: true } : config.allowToken === true ? jira.token : undefined,
    oauth: { ...oauth, callbackPort: config.callbackPort ?? 18782 },
  }, { ...projects, options })
}
