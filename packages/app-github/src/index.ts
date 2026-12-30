import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@flowx/kernel'
import type { DeviceMethod, OAuthGrant } from '@flowx/apps'
import { HttpError } from '@flowx/server'

export const inject = ['apps']
const clientId = 'Ov23liCKEzXE92pfntnQ'
const scope = 'public_repo'
const verification = 'https://github.com/login/device'
const loginRequired = () => new HttpError(401, 'GITHUB_AUTH', '请在「应用」重新连接 GitHub 并授权 public_repo')

async function json(url: string, init: RequestInit, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30000)
  try {
    const response = await fetch(url, {
      ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) {
      await response.body?.cancel()
      const status = response.status
      if (status === 401) throw loginRequired()
      const limited = status === 429 || response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')
      throw Object.assign(new HttpError(status, 'GITHUB_ERROR', limited ? 'GitHub 请求额度已用完，请稍后重试' :
        status === 404 ? 'GitHub 仓库、分支或文件不存在，或无权访问' :
        status === 403 ? 'GitHub 拒绝访问，请检查授权和仓库权限' :
        status === 422 ? 'GitHub 拒绝了变更，请检查分支、投稿冲突或已有 PR' : 'GitHub 请求失败（' + status + '）'),
      { kind: limited || status >= 500 ? 'transient' : 'permanent' })
    }
    return await response.json()
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof HttpError) throw error
    throw Object.assign(new HttpError(502, 'GITHUB_NETWORK', '无法连接 GitHub，请检查网络后重试'), { kind: 'transient' })
  }
}

function oauth(path: string, fields: Record<string, string>, signal?: AbortSignal) {
  return json('https://github.com/login/' + path, {
    method: 'POST', headers: { accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, ...fields }),
  }, signal)
}

function api(token: string, path: string, signal?: AbortSignal, body?: object, method = body ? 'POST' : 'GET') {
  return json('https://api.github.com/' + path, {
    method, headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + token,
      'user-agent': 'Flowx-Marketplace', 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }, signal)
}

async function profile(token: string, expected?: string, signal?: AbortSignal) {
  const { id, login } = await api(token, 'user', signal)
  if (!Number.isSafeInteger(id) || id <= 0 || typeof login !== 'string' || !/^[\w-]+$/.test(login) ||
      (expected && String(id) !== expected)) throw loginRequired()
  return { label: '@' + login, accountName: login, resourceIds: [String(id)] }
}

async function grant(data: Record<string, unknown>, expected?: string, signal?: AbortSignal): Promise<OAuthGrant> {
  const { access_token, refresh_token, expires_in } = data
  if (data.scope !== scope || typeof access_token !== 'string' || !access_token ||
      typeof refresh_token !== 'string' || !refresh_token || typeof expires_in !== 'number' || expires_in <= 0) throw loginRequired()
  return { ...await profile(access_token, expected, signal), accessToken: access_token,
    refreshToken: refresh_token, expiresAt: Date.now() + expires_in * 1000 }
}

export const device: DeviceMethod = {
  issuer: 'https://github.com', clientId,
  async start(signal) {
    const code = await oauth('device/code', { scope }, signal)
    if (code.verification_uri !== verification || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.user_code) ||
        !code.device_code || !(code.expires_in > 0 && code.expires_in <= 3600)) throw loginRequired()
    return {
      url: new URL(verification), userCode: code.user_code, expires: code.expires_in,
      async wait() {
        let interval = Math.max(1, Number(code.interval) || 5)
        for (;;) {
          await delay(interval * 1000, undefined, { signal })
          const data = await oauth('oauth/access_token', {
            device_code: code.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          }, signal)
          if (data.error === 'authorization_pending') continue
          if (data.error === 'slow_down') { interval = Math.max(interval + 5, Number(data.interval) || 0); continue }
          if (data.error === 'access_denied') return
          return grant(data, undefined, signal)
        }
      },
    }
  },
  async refresh(current) {
    return grant(await oauth('oauth/access_token', {
      grant_type: 'refresh_token', refresh_token: current.refreshToken!,
    }), current.resourceIds[0])
  },
  async probe(current) { await profile(current.accessToken, current.resourceIds[0]) },
}

export interface GitHubSession {
  id: number
  login: string
  request(path: string, body?: object, method?: 'PATCH' | 'PUT', optional?: boolean): Promise<any>
}

export interface GitHub {
  session(signal: AbortSignal): Promise<GitHubSession>
}

export function apply(ctx: Context) {
  const controller = new AbortController()
  ctx.effect(() => () => controller.abort())
  ctx.apps.register({
    id: 'github', name: 'GitHub', category: '开发工具', view: 'github', device,
    icon: new URL('./icon.svg', import.meta.url),
    description: 'OAuth 授权 public_repo，可读写你有权限的公开仓库。用于插件市场投稿、审核和合并 PR，提交前需确认。',
  })
  const service: GitHub = {
    async session(signal) {
      const grant = await ctx.apps.connection('github')
      if (grant?.method !== 'oauth' || !grant.accountName) throw loginRequired()
      const current = () => {
        signal.throwIfAborted()
        if (!ctx.apps.isCurrent('github', grant)) throw loginRequired()
      }
      const lifetime = AbortSignal.any([signal, controller.signal])
      return {
        id: Number(grant.resourceIds[0]), login: grant.accountName,
        async request(path, body, method, optional) {
          current()
          try {
            const result = await api(grant.accessToken, path, lifetime, body, method)
            current()
            return result
          } catch (error) {
            if (optional && error instanceof HttpError && error.status === 404) return
            throw error
          }
        },
      }
    },
  }
  ctx.provide('github', service)
}
