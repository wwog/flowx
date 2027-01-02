import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react'
import { api, defaultPersonalHome, useAgentRead } from './ui.js'
import { Dialog } from './projects.js'
import { t } from './locale.js'

const css = `
.ag-name-setting { margin-bottom:22px }
.ag-name-setting .fx-pref-row { flex-wrap:nowrap }
.ag-name-setting .fx-pref-row > div { min-width:0 }
.ag-name-setting p { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.ag-automations .fx-pref-row > div { min-width:0; overflow-wrap:anywhere }
.ag-automations details { font-size:12px; margin-top:6px; color:var(--fx-muted) }
.ag-automations summary { cursor:pointer }
.ag-automations code { font-family:var(--fx-mono); user-select:text }
.ag-wiki { display:grid; grid-template-columns:minmax(145px,30%) minmax(0,1fr); padding:0; overflow:hidden; height:clamp(330px,60vh,670px) }
.ag-wiki nav,.ag-wiki article { min-height:0; overflow:auto; padding:12px; scrollbar-gutter:stable }
.ag-wiki nav { background:var(--fx-panel-2); border-right:1px solid var(--fx-border) }
.ag-wiki nav button { display:block; width:100%; min-height:32px; text-align:left; padding:6px 8px; color:var(--fx-label); background:transparent; font:inherit; font-size:13px; border:0; border-radius:8px; overflow-wrap:anywhere }
.ag-wiki nav button:hover,.ag-wiki nav button[aria-current=true] { background:var(--fx-card); color:var(--fx-blue) }
.ag-wiki small { display:block; color:var(--fx-muted); margin:12px 0 6px; font-size:12px }
.ag-wiki article { overflow-wrap:anywhere; padding:18px }
.ag-wiki pre { white-space:pre-wrap; font:14px/1.7 var(--fx-mono); margin:12px 0; color:var(--fx-ink) }
.ag-wiki :is(input,textarea) { display:block; box-sizing:border-box; width:100%; padding:8px 10px; font:inherit; font-size:13px; background:var(--fx-input); border:1px solid var(--fx-border); border-radius:9px; color:var(--fx-ink); margin-bottom:10px }
.ag-wiki textarea { font:14px/1.6 var(--fx-mono); resize:vertical }
.ag-wiki-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:12px }
.ag-wiki-actions button { max-width:100%; white-space:normal; overflow-wrap:anywhere }
@container (max-width:500px) {
  .ag-wiki { grid-template-columns:minmax(0,1fr); grid-template-rows:140px minmax(0,1fr); height:68vh }
  .ag-wiki nav { border-right:0; border-bottom:1px solid var(--fx-border) }
}
`

function action(label, onClick, props) {
  return h('button', { type: 'button', className: 'fx-btn', onClick, ...props }, label)
}

function Library({ home, ctx }) {
  const path = '/chats/' + home.id
  const { data, error, retry } = useAgentRead(path + '/wiki')
  const [query, search] = useState('')
  const [selected, select] = useState('index.md')
  const [draft, edit] = useState()
  const [removing, remove] = useState()
  const [busy, wait] = useState(false)
  const [problem, fail] = useState('')
  useEffect(() => ctx.on('invalidate', key => {
    if (key === 'agent-wiki') retry()
  }), [ctx, retry])
  if (!data) return h('p', null, error || t('正在加载…'))
  const { pages, sources, index, log } = data
  const page = pages.find(p => p.path === selected)
  const raw = sources.find(p => p.path === selected)
  const current = raw && pages.find(p => p.key === raw.key)
  const body = page?.value ?? raw?.excerpt ?? (selected === 'log.md' ? log : index)
  const pathName = page || raw || selected === 'log.md' ? selected : 'index.md'
  function open(path) {
    if (busy || draft) return
    select(path)
    remove()
    fail('')
  }
  async function submit(note, deleting, extra) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await api(path + '/organizer', { operation: deleting ? 'forget' : 'remember',
        key: note.key, value: extra ? undefined : note.value, revision: note.revision ?? null, ...extra })
      select(deleting ? 'index.md' : 'wiki/' + result.key + '.md')
      remove()
      edit()
      await retry()
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  const link = (file, label = file) => action(label, () => open(file),
    { key: file, disabled: busy || !!draft, 'aria-current': file === pathName })
  function related(title, names) {
    return names?.length > 0 && h('div', null, h('small', null, title),
      h('div', { className: 'ag-wiki-actions' }, names.map(name => link('wiki/' + name + '.md', name))))
  }
  const matches = p => (p.key + ' ' + p.value).toLowerCase().includes(query.trim().toLowerCase())
  return h('section', null,
    h('div', { className: 'ag-wiki-actions' }, h('strong', null, t('长期记忆') + ' · ' + pages.length),
      action(t('新建主题页'), () => { remove(); fail(''); edit({ key: '', value: '' }) }, { disabled: !!draft || busy })),
    h('div', { className: 'fx-pref-group ag-wiki' },
      h('nav', null,
        h('input', { type: 'search', placeholder: t('搜索记忆'), 'aria-label': t('搜索记忆'), value: query, onChange: e => search(e.target.value) }),
        link('index.md'), link('log.md'), h('small', null, t('主题页')),
        pages.filter(matches).map(p => link(p.path, p.key + '.md' + (p.review ? ' · ' + t('待确认') : p.expired ? ' · ' + t('已过期') : '')))),
      h('article', { key: draft ? 'draft' : pathName },
        draft ? h('form', { onSubmit: e => { e.preventDefault(); submit(draft, false) } },
          h('input', { 'aria-label': t('记忆名称'), placeholder: t('记忆名称'), disabled: !!draft.revision || busy, maxLength: 60,
            value: draft.key, onChange: e => edit({ ...draft, key: e.target.value }) }),
          h('textarea', { 'aria-label': t('记忆内容'), placeholder: t('用 Markdown 编写，用 [[主题页]] 建立链接。'), disabled: busy,
            rows: 10, maxLength: 4000, value: draft.value, onChange: e => edit({ ...draft, value: e.target.value }) }),
          h('div', { className: 'ag-wiki-actions' }, action(t('取消'), () => { edit(); fail('') }, { disabled: busy }),
            h('button', { type: 'submit', className: 'fx-btn fx-btn-primary', disabled: busy || !draft.key.trim() || !draft.value.trim() }, t('保存'))))
          : h('div', null, h('strong', null, pathName),
            raw && link('wiki/' + raw.key + '.md', raw.key),
            h('pre', null, body),
            raw?.body && h('div', null, h('small', null, t('版本内容')), h('pre', null, raw.body),
              current && raw.revision !== current.revision && action(t('恢复此版本'),
                () => submit(current, false, { operation: 'restoreMemory', version: raw.revision }), { disabled: busy })),
            page && h('div', null,
              page.expired ? h('small', null, t('已过期，暂停自动引用')) : page.stale && h('small', null, t('超过 90 天未更新，建议复核')),
              page.review && h('div', null, h('strong', null, t('待确认')), h('pre', null, page.review.excerpt),
                h('div', { className: 'ag-wiki-actions' }, [true, false].map(accept =>
                  action(accept ? t('采用新内容') : t('保留原文'), () => submit(page, false,
                    { operation: 'resolveMemory', id: page.review.id, accept }), { key: String(accept), disabled: busy })))),
              h('div', { className: 'ag-wiki-actions' },
                action(t('编辑'), () => edit(page), { disabled: busy }),
                removing === page.revision ? action(t('确认删除'), () => submit(page, true), { disabled: busy })
                  : action(t('删除'), () => remove(page.revision), { disabled: busy })),
              related(t('关联页面'), page.links.filter(key => !page.missing.includes(key))),
              related(t('反向链接'), page.backlinks),
              related(t('相同内容'), page.duplicates),
              !!page.missing.length && h('small', null, t('缺少页面') + ' · ' + page.missing.join('、')),
              h('small', null, t('来源记录')),
              h('div', { className: 'ag-wiki-actions' }, sources.filter(s => s.key === page.key).map(s =>
                link(s.path, (s.source ? t('用户消息') : t('手动编辑')) + ' · ' + new Date(s.updated).toLocaleString(t.tag)))))),
        (problem || error) && h('div', { className: 'fx-error', role: 'alert' }, problem || error))))
}

function Automations({ ctx }) {
  const { data, error, retry } = useAgentRead('/automations')
  const [busy, wait] = useState(false)
  const [problem, fail] = useState('')
  useEffect(() => ctx.on('invalidate', key => {
    if (key === 'agent-automations') retry()
  }), [ctx, retry])
  async function toggle(item) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await api('/automations', { id: item.id, enabled: !item.enabled })
      await retry()
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  return h('section', { className: 'ag-automations' },
    h('strong', null, t('内置工作流')),
    h('p', null, t('随应用更新，可停用，不可删除。停用期间错过的计划不会补跑。')),
    (problem || error) && h('p', { role: 'alert' }, problem || error),
    data && h('div', { className: 'fx-pref-group' }, data.map(item =>
      h('div', { className: 'fx-pref-row', key: item.id },
        h('div', null, h('strong', { id: item.id }, t(item.title)), h('p', null, t(item.description)),
          h('details', null,
            h('summary', null, t(item.trigger) + ' → ' + item.node),
            h('code', null, '[built-in] flowx-agent · ' + (item.revision?.slice(0, 10) ?? item.id)),
            h('p', null, item.latest ? [t('上次结果'), new Date(item.latest.createdAt).toLocaleString(t.tag), item.latest.status].join(' · ') : t('暂无运行记录')))),
        h('button', { type: 'button', role: 'switch', className: 'fx-trigger-switch',
          style: { position: 'static', flex: 'none', marginRight: -8 }, disabled: busy,
          'aria-labelledby': item.id, 'aria-checked': item.enabled, onClick: () => toggle(item) },
        h('span', { className: 'fx-switch-track' }))))))
}

function NameSetting({ profile, agentCss }) {
  const name = useSyncExternalStore(profile.subscribe, profile.snapshot)
  const [dialog, open] = useState(null)
  return h('section', { className: 'fx-pref-group ag-name-setting' },
    h('div', { className: 'fx-pref-row' },
      h('div', null, h('strong', null, t('助理名字')), h('p', { 'data-scroll-title': '' }, name || 'Personal Agent')),
      action(name ? t('修改名字') : t('给助理起名'),
        () => open({ type: 'personal-name', name, save: profile.rename }), { disabled: name === undefined })),
    dialog && h('div', { className: 'fx-agent', style: { height: 0 } }, h('style', null, agentCss),
      h(Dialog, { dialog, close: () => open(null) })))
}

export function WikiSettings({ ctx, profile, agentCss }) {
  useSyncExternalStore(t.subscribe, t.snapshot)
  const { data, error } = useAgentRead('')
  const home = data && defaultPersonalHome(data.channels)
  return h('div', { className: 'fx-settings' }, h('div', { className: 'fx-settings-inner' },
    h('style', null, css), h('h1', null, 'Personal Agent'),
    h(NameSetting, { profile, agentCss }),
    h(Automations, { ctx }),
    h('p', null, t('运行时 Wiki 始终启用。电脑、微信和 Telegram 共用这些主题页。请勿保存凭据。')),
    home ? h(Library, { key: home.id, ctx, home })
      : h('p', null, error || (data ? t('暂无个人会话') : t('正在加载…')))))
}
