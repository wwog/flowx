import { createElement as h, useEffect, useState } from 'react'
import { api } from './ui.js'
import { Dialog } from './projects.js'

export function AgentSettings({ shell, css, FilePicker }) {
  const [data, setData] = useState()
  const [dialog, open] = useState(null)
  const [values, set] = useState()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [saved, save] = useState(false)
  async function refresh() {
    const result = await api()
    setData(result)
    return result
  }
  useEffect(() => {
    refresh().then(result => set(result.settings)).catch(e => fail(e.message))
  }, [])
  async function submit(e) {
    e.preventDefault()
    wait(true)
    fail('')
    try {
      set(await api('/settings', { archiveDays: Number(values.archiveDays), concurrency: Number(values.concurrency) }))
      save(true)
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  function setting(key, label, hint, min, max) {
    return h('label', { className: 'fx-pref-row' },
      h('div', null, h('strong', null, label), h('p', null, hint)),
      h('input', { type: 'number', required: true, 'aria-label': label, min, max, step: 1, value: values[key],
        disabled: busy, onChange: e => { set({ ...values, [key]: e.target.value }); save(false) } }))
  }
  return h('div', { className: 'fx-settings' }, h('div', { className: 'fx-settings-inner' },
    h('h1', null, 'Agent 设置'), h('p', null, '对这台主机上的所有项目生效。'),
    values && h('form', { onSubmit: submit },
      h('div', { className: 'fx-pref-group' },
        setting('archiveDays', '工作流会话归档天数', '默认闲置 3 天后归档，填 0 关闭。置顶、手动创建和进行中的会话会保留。取消置顶后按上次活动时间计算，恢复归档后重新计时。', 0, 3650),
        setting('concurrency', '每个项目的并发数', '独立 worktree 任务可同时运行 1 到 8 个。同一事项和直接写入项目目录的任务依次执行。', 1, 8)),
      h('div', { className: 'fx-pref-actions' }, saved && h('span', { role: 'status' }, '已保存'),
        h('button', { className: 'fx-btn fx-btn-primary', disabled: busy }, '保存设置'))),
    data && h('section', null,
      h('h2', null, '项目与会话'),
      h('div', { className: 'fx-pref-group' },
        data.projects.map(project => h('div', { key: project.id, className: 'fx-pref-row' },
          h('div', null, h('strong', null, project.name), h('p', { style: { overflowWrap: 'anywhere' } }, project.cwd)),
          !project.self && h('button', { className: 'fx-btn', onClick: () => open({ type: 'project', project }) }, '项目设置')))),
      h('div', { className: 'fx-pref-actions' },
        data.channels.some(c => !c.connected) &&
          h('button', { className: 'fx-btn', onClick: () => open({ type: 'channels' }) }, '通讯会话历史'),
        h('button', { className: 'fx-btn', onClick: () => open({ type: 'archive' }) }, '已归档对话'),
        h('button', { className: 'fx-btn', onClick: () => open({ type: 'add' }) }, '添加项目'))),
    dialog && h('div', { className: 'fx-agent', style: { height: 0 } }, h('style', null, css),
      h(Dialog, { dialog, data, shell, FilePicker, update: refresh, close: () => open(null),
        select: (project, chat) => shell.navigate('agent', { project, chat: chat?.id }) })),
    error && h('div', { className: 'fx-error', role: 'alert' }, error)))
}
