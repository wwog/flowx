import { t } from './locale.js'
import { createElement as h, useState, useSyncExternalStore } from 'react'
import { api, useAction, useAgentRead } from './ui.js'
import { Dialog } from './projects.js'

export function AgentSettings({ shell, css, FilePicker }) {
  useSyncExternalStore(t.subscribe, t.snapshot)
  const { data, error: readError, retry: refresh } = useAgentRead('')
  const { busy, error, run } = useAction()
  const [dialog, open] = useState(null)
  const [draft, set] = useState()
  const [saved, save] = useState(false)
  const values = draft ?? data?.settings
  function submit(e) {
    e.preventDefault()
    return run(async () => {
      set(await api('/settings', { archiveDays: Number(values.archiveDays), concurrency: Number(values.concurrency),
        promptSuggestions: values.promptSuggestions, scrollDate: values.scrollDate, syncReplies: values.syncReplies }))
      save(true)
    })
  }
  function toggle(key, label, hint) {
    const id = 'ag-' + key
    return h('div', { className: 'fx-pref-row' },
      h('div', null, h('strong', { id }, label), h('p', { id: id + '-help' }, hint)),
      h('button', { type: 'button', role: 'switch', className: 'fx-trigger-switch',
        style: { position: 'static', flex: 'none', marginRight: -8 },
        'aria-labelledby': id, 'aria-describedby': id + '-help',
        'aria-checked': values[key], disabled: busy, 'aria-disabled': busy,
        onClick: () => { set({ ...values, [key]: !values[key] }); save(false) },
      }, h('span', { className: 'fx-switch-track' })))
  }
  function setting(key, label, hint, min, max) {
    return h('label', { className: 'fx-pref-row' },
      h('div', null, h('strong', null, label), h('p', null, hint)),
      h('input', { type: 'number', required: true, 'aria-label': label, min, max, step: 1, value: values[key],
        disabled: busy, onChange: e => { set({ ...values, [key]: e.target.value }); save(false) } }))
  }
  return h('div', { className: 'fx-settings' }, h('div', { className: 'fx-settings-inner' },
    h('h1', null, t('智能体设置')), h('p', null, t('对这台主机上的所有项目生效。')),
    values && h('form', { onSubmit: submit },
      h('div', { className: 'fx-pref-group' },
        toggle('promptSuggestions', t('提示词建议'), t('Codex 偶尔会根据项目对话建议下一条消息。按 Tab 填入草稿。生成建议可能消耗模型额度。')),
        toggle('syncReplies', t('同步 Personal Agent 本地回复'), t('把电脑提问的最终文字回复发到所有可发送的本人私聊。手机来信只回原渠道。')),
        toggle('scrollDate', t('滚动时显示日期'), t('翻看消息时，在对话顶部短暂显示日期。关闭后仍保留消息之间的时间分组。')),
        setting('archiveDays', t('工作流会话归档天数'), t('默认闲置 3 天后归档，填 0 关闭。置顶、手动创建和进行中的会话会保留。取消置顶后按上次活动时间计算，恢复归档后重新计时。'), 0, 3650),
        setting('concurrency', t('每个项目的并发数'), t('独立 worktree 任务可同时运行 1 到 8 个。同一事项和直接写入项目目录的任务依次执行。'), 1, 8)),
      h('div', { className: 'fx-pref-actions' }, saved && h('span', { role: 'status' }, t('已保存')),
        h('button', { className: 'fx-btn fx-btn-primary', disabled: busy }, t('保存设置')))),
    data && h('section', null,
      h('h2', null, t('项目与会话')),
      h('div', { className: 'fx-pref-group' },
        data.projects.map(project => h('div', { key: project.id, className: 'fx-pref-row' },
          h('div', null, h('strong', null, project.name), h('p', { style: { overflowWrap: 'anywhere' } }, project.cwd)),
          !project.self && h('button', { className: 'fx-btn', onClick: () => open({ type: 'project', project }) }, t('项目设置'))))),
      h('div', { className: 'fx-pref-actions' },
        data.channels.some(c => !c.connected) &&
          h('button', { className: 'fx-btn', onClick: () => open({ type: 'channels' }) }, t('通讯会话历史')),
        h('button', { className: 'fx-btn', onClick: () => open({ type: 'archive' }) }, t('已归档对话')),
        h('button', { className: 'fx-btn', onClick: () => open({ type: 'add' }) }, t('添加项目')))),
    dialog && h('div', { className: 'fx-agent', style: { height: 0 } }, h('style', null, css),
      h(Dialog, { dialog, data, shell, FilePicker, update: refresh, close: () => open(null),
        select: (project, chat) => shell.navigate('agent', { project, chat: chat?.id }) })),
    (error || readError) && h('div', { className: 'fx-error', role: 'alert' }, error || readError)))
}
