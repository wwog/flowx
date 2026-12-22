import type { AppProject } from '@flowx/projects'
import { fetchProfile, invalidBinding, type Connection } from '@flowx/apps'

export type Workspace = { id: string | number; name: string; company_id?: string | number }
type Profile = { nick?: string; name?: string; id?: string; company_id?: string | number }

export async function profile(token: string, account?: string) {
  const result = await fetchProfile('https://api.tapd.cn/users/info', token, account) as {
    status: number | string; data?: Profile
  }
  const user = result.data
  if (String(result.status) !== '1' || !user || !(user.nick || user.name || user.id)) {
    invalidBinding('无法确认 TAPD 账户，请检查个人令牌')
  }
  return user
}

export async function discover(grant: Connection): Promise<AppProject[]> {
  if (grant.method !== 'token') return grant.resourceIds.map(key => ({ site: '', key, name: '项目 ' + key }))
  const user = await profile(grant.accessToken, grant.fields.account)
  if (!user.nick) invalidBinding('TAPD 未返回用户昵称，无法获取参与的项目')
  const params = new URLSearchParams({ nick: user.nick })
  if (user.company_id) params.set('company_id', String(user.company_id))
  const result = await fetchProfile('https://api.tapd.cn/workspaces/user_participant_projects?' + params,
    grant.accessToken, grant.fields.account) as { status: number; data: { Workspace: Workspace }[] }
  if (String(result.status) !== '1' || !Array.isArray(result.data)) {
    invalidBinding('TAPD 未返回参与的项目，请检查企业和令牌权限')
  }
  const items = new Map<string, AppProject>()
  for (const { Workspace: w } of result.data) {
    if (w?.name && /^\d+$/.test(String(w.id))) items.set(String(w.id), { site: '', key: String(w.id), name: w.name })
  }
  return [...items.values()]
}
