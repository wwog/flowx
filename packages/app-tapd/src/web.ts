import { invalidBinding, type Connection } from '@flowx/apps'
import type { AppIssueSummary, IssueChange, ProjectConnector } from '@flowx/projects'
import type { WebSession } from './session.ts'
import { bugResolution, type BugResolution } from './projects.ts'

type Bug = BugResolution & {
  id: string; project_id?: string; workspace_id?: string; title: string; status: string
  current_owner?: string; modified?: string; description?: string
}
type Names = Record<string, Record<string, string>>
type Workflow = { workflow_infos?: { bug?: { status_map?: Names } } }
type List = { bugs_list_ret: { data: {
  bugs_list: { Bug: Bug }[]; status_map?: Names
  total_count?: string; perpage?: string; page?: string
} } }
type Detail = { get_info_ret: { data: { Bug: Bug; workspace?: Workflow } } }
type Rule = {
  StepPrevious?: string; StepNext: string; to_name?: string; has_permission?: unknown; condition_hidden?: unknown
}
type Rules = { get_workflow_by_bug: { data: {
  current_status: string; status_alias?: Record<string, string>; my_all_transitions: Rule[]
} } }
type Field = {
  name: string; required?: unknown; disabled?: unknown; html_type?: string; default_value?: unknown; value?: unknown
}

function checkKind(kind: string) {
  if (kind !== 'bug') invalidBinding('扫码连接仅支持缺陷，需求或任务请改用个人令牌')
}

function summary(bug: Bug, project: string, account: string, names?: Names): AppIssueSummary {
  if (!bug || String(bug.workspace_id || bug.project_id) !== project || !/^\d+$/.test(String(bug.id)) ||
      typeof bug.id === 'number' && !Number.isSafeInteger(bug.id)) invalidBinding('TAPD 缺陷与项目不匹配')
  const key = bug.status || ''
  return {
    id: String(bug.id), title: bug.title || '', kind: 'bug', type: '缺陷', updated: bug.modified || '',
    assignee: (bug.current_owner || '').split(';').filter(Boolean).join('、'),
    ...bugResolution(bug, account),
    statusKey: key, status: names?.[project]?.[key] || key,
  }
}

function enabled(value: unknown) {
  return ['1', 'true'].includes(String(value))
}

function fieldText(value: unknown): string {
  if (Array.isArray(value)) return value.map(fieldText).filter(Boolean).join('|')
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>
    return fieldText(item.nick ?? item.name ?? item.value)
  }
  return String(value ?? '').trim()
}

function defaults(fields: Field[]) {
  const values: Record<string, string> = { remarks: '' }
  for (const field of fields) {
    if (!field.name || field.name === 'enable_add_timesheet') continue
    let value = fieldText(field.default_value ?? field.value)
    if (field.html_type === 'user_chooser' && value) value = value.split(/[;|,，、]/).filter(Boolean).join(';') + ';'
    if (!value && enabled(field.required) && !enabled(field.disabled)) invalidBinding('有未填写的必填字段，请在 TAPD 完成流转')
    values[field.name] = value
  }
  return values
}

export function webProjects(session: WebSession) {
  const projects: ProjectConnector = {
    streams: { bug: '缺陷' },
    list: session.projects,
    async resolve(grant, site, key) {
      if (site || !/^\d+$/.test(key)) invalidBinding('无效的 TAPD 项目编号')
      const selected = (await session.projects(grant)).find(item => item.key === key)
      if (!selected) invalidBinding('当前 TAPD 账户未参与此项目')
      return selected
    },
    async issues(grant, { key }, cursor = '', kind = 'bug', limit = 30) {
      checkKind(kind)
      const page = cursor || '1'
      if (!/^[1-9]\d{0,7}$/.test(page)) invalidBinding('无效的分页位置')
      const result = await session.request<List>(grant, '/api/aggregation/bug_aggregation/get_bugs_list', {
        workspace_id: key, conf_id: '', confIdType: 'CACHE', sort_name: 'modified', order: 'desc',
        perpage: limit, page: Number(page), selected_workspace_ids: '', query_token: '', filter_expr: null,
        location: '/bugtrace/bugreports/my_view', target: key + '/bug/normal', entity_types: ['bug'], use_scene: 'bug_list',
        return_url: 'https://www.tapd.cn/tapd_fe/' + key + '/bug/list',
        identifier: 'app_for_list_tools,app_for_list_operation', multiple_group_location: 'multiple_group/bug_list',
        show_fields: ['id', 'title', 'status', 'current_owner', 'modified', 'fixer', 'resolved', 'resolution'],
      })
      const data = result.bugs_list_ret.data
      if (!Array.isArray(data.bugs_list) || data.page && String(data.page) !== page) invalidBinding('TAPD 缺陷分页异常')
      const items = data.bugs_list.map(row => summary(row.Bug, key, grant.label, data.status_map))
      const size = Number(data.perpage) || limit
      const more = data.total_count == null ? items.length === size : Number(page) * size < Number(data.total_count)
      if (more && !items.length) invalidBinding('TAPD 缺陷分页不完整')
      return more ? { items, next: String(Number(page) + 1) } : { items }
    },
    async issue(grant, { key }, id, kind = 'bug') {
      checkKind(kind)
      if (!/^\d+$/.test(key) || !/^\d+$/.test(id)) invalidBinding('请输入 TAPD 项目和缺陷编号')
      const result = await session.request<Detail>(grant, '/api/aggregation/workitem_aggregation/common_get_info', {
        workspace_id: key, entity_id: id, entity_type: 'bug', api_controller_prefix: '', enable_description: 'true',
        is_detail: 1, blacklist_fields: [], installed_app_entity: { obj_id: id, obj_type: 'bug', obj_name: '缺陷' },
        has_edit_rule_fields: [], is_archived: 0, is_assistant_exec_log: 1,
        identifier: 'app_for_editor,app_for_obj_more,app_for_obj_dialog_dropdown,app_for_obj_detail_panel,app_for_obj_detail_bottom_card,app_for_obj_attachment,app_for_obj_copy_link,app_for_obj_additional_panel',
      })
      const { Bug, workspace } = result.get_info_ret.data
      const issue = summary(Bug, key, grant.label, workspace?.workflow_infos?.bug?.status_map)
      if (issue.id !== id) invalidBinding('此项目下未找到该缺陷')
      return { ...issue, description: String(Bug.description || '').slice(0, 32000) }
    },
  }

  async function members(grant: Connection, key: string) {
    const result = await session.request<{ members: { user: string }[] }>(grant, '/api/basic/user/get_workspace_members?workspace_id=' + key)
    const users = new Set(result.members.map(member => member.user).filter(Boolean))
    return [...users].map(value => ({ value, label: value, description: value }))
  }

  async function transitions(grant: Connection, key: string, issue: AppIssueSummary) {
    const query = new URLSearchParams({ workspace_id: key, bug_id: issue.id, program_id: '',
      has_rule_fields: 'undefined', check_rule_fields: 'undefined' })
    const result = await session.request<Rules>(grant, '/api/aggregation/bug_aggregation/get_bug_transition_info?' + query)
    const data = result.get_workflow_by_bug.data
    if (!data.current_status || data.current_status !== issue.statusKey) invalidBinding('缺陷状态已变更，请重试')
    const choices = new Map<string, string>()
    for (const rule of data.my_all_transitions) {
      const id = rule.StepNext
      if (!id || id === issue.statusKey || rule.StepPrevious && rule.StepPrevious !== issue.statusKey ||
        ['0', 'false'].includes(String(rule.has_permission)) || enabled(rule.condition_hidden)) continue
      choices.set(id, rule.to_name || data.status_alias?.[id] || id)
    }
    return [...choices].map(([id, to]) => ({ id, to }))
  }

  async function change(grant: Connection, key: string, issue: AppIssueSummary, change: IssueChange, signal: AbortSignal) {
    const write = (path: string, body: object) =>
      session.write(grant, '/api/entity/' + path, { workspace_id: key, ...body }, signal)
    const id = issue.id
    if (change.action === 'comment') {
      const description = change.body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .split('\n').map(line => '<p>' + (line || '<br />') + '</p>').join('')
      return write('comments/add_comment', { entity_id: id, entity_type: 'bug', description, markdown_description: '',
        description_type: 1, reply_id: '', root_id: '', program_id: '', workflow_step: '', comment_location: '',
        npc_repo_path: '', attachment_ids: [] })
    }
    if (change.action === 'assign') {
      if (!(await members(grant, key)).some(m => m.value === change.assignee)) invalidBinding('处理人不在此 TAPD 项目中')
      return write('bugs/inline_update', { data: { id, field: 'current_owner', value: change.assignee + ';', field_name_is_alias: false } })
    }
    const choices = await transitions(grant, key, issue)
    const matches = choices.filter(t => t.id === change.transition || t.to === change.transition)
    if (matches.length !== 1) invalidBinding('未找到唯一可用的目标状态，请重新读取 TAPD 事项')
    const from = issue.statusKey!, to = matches[0].id
    const query = new URLSearchParams({ workspace_id: key, entity_id: id, entity_type: 'bug', current_status: from,
      next_status: to, current_alias_status: '', next_alias_status: '' })
    const form = await session.request<{ fields?: Field[] }>(grant, '/api/entity/workflow/get_transition_fields?' + query)
    return write('workflow/change_bug_status', { data: {
      Bug: { id, current_status: from, complete_effort: false }, new_status: to, is_editor_or_markdown: 1, branch: {},
      Comment: { description: '', markdown_description: '', description_type: 1, comment_location: 'workflow_classic_bottom', npc_repo_path: '' },
      ['STATUS_' + from + '-' + to]: defaults(form?.fields ?? []),
    } })
  }
  return { projects, members, transitions, change }
}

export type WebProjects = ReturnType<typeof webProjects>
