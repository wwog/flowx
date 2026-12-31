async ({ path, payload, write }) => {
  if (location.origin !== 'https://www.tapd.cn' || !path.startsWith('/api/')) return {error:'expired'}
  const response = await fetch(path, {
    method: payload ? 'POST' : 'GET', credentials:'same-origin', mode:'same-origin', redirect:'manual',
    headers:{'Content-Type':'application/json', Accept:'application/json'},
    body: payload ? JSON.stringify(payload) : undefined, signal:AbortSignal.timeout(15000)
  })
  const text = await response.text()
  if (response.status === 0 || response.status === 401 || (/^\s*</.test(text) && /cloud_logins|wwlogin|<title>登录/i.test(text))) return {error:'expired'}
  if (response.status === 403) return {error:'denied'}
  if (response.status >= 500 || [408,429].includes(response.status) || text.length > 5242880) return {error:'network'}
  if (!response.ok) return {error:'failed'}
  const result = JSON.parse(text)
  if (result?.meta?.code == null) return {error:'network'}
  if (String(result.meta.code) !== '0') return {error:'failed'}
  if (write) return {result:null}
  // Omit attachments, comments, unrelated workspace settings and rich user profiles from host IPC.
  const data = result.data
  const pick = (row, keys) => Object.fromEntries(keys.filter(key => row?.[key] != null).map(key => [key, row[key]]))
  if (path.includes('/get_user_and_workspace_basic_info?')) {
    const user = pick(data?.get_current_user_ret?.data, ['user_id', 'user_nick'])
    const projects = data?.my_workspaces?.data?.map(row => pick(row, ['id', 'project_name']))
    return {result:{get_current_user_ret:{data:user}, my_workspaces:{data:projects ?? null}}}
  }
  if (path.endsWith('/common_get_info')) {
    const item = data?.get_info_ret?.data
    const bug = pick(item?.Bug, ['id', 'project_id', 'workspace_id', 'title', 'status', 'current_owner', 'modified'])
    bug.description = String(item?.Bug?.description || '').slice(0, 32000)
    const status_map = item?.workspace?.workflow_infos?.bug?.status_map || {}
    return {result:{get_info_ret:{data:{Bug:bug, workspace:{workflow_infos:{bug:{status_map}}}}}}}
  }
  if (path.endsWith('/get_bugs_list')) {
    const page = data?.bugs_list_ret?.data
    const list = pick(page, ['page', 'perpage', 'total_count', 'bugs_list'])
    list.status_map = page?.workspace_configs?.workflow_infos?.bug?.status_map || page?.status_map || {}
    return {result:{bugs_list_ret:{data:list}}}
  }
  return {result:data ?? null}
}
