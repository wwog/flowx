import { t } from './locale.js'
import { typeLabel } from './grid.js'
import { apiRequest, h, pluginUpload } from '@flowx/client-modules/ui'
import { reviewPanel } from './reviews.js'
import { deviceCodeModal } from '@flowx/client-modules/modal'

const base = '/marketplace/submissions'
const labels = {
  submitting: '提交中', failed: '提交失败', checking: '自动检查中', review: '审核中', changes: '需要修改',
  conflict: '存在冲突', merged: '已合并，等待同步', published: '已上架', delisted: '已下架', closed: '已关闭', draft: '草稿',
}
const sources = { get dev() { return t('开发目录') }, get external() { return t('外部目录') }, get installed() { return t('安装副本') } }
const end = ['merged', 'published', 'delisted', 'closed']

function platformPicker(initial = []) {
  const inputs = []
  const groups = Object.entries({ macos: 'macOS', windows: 'Windows', linux: 'Linux' }).map(([os, title]) => {
    const group = []
    const options = [['', t('全部架构')], ['arm64', 'ARM64'], ['x64', 'x64']].map(([arch, label]) => {
      const value = arch ? os + '-' + arch : os
      const input = h('input', { type: 'checkbox', value, checked: initial.includes(value),
        'aria-label': title + ' ' + label, onChange() {
          if (!input.checked) return
          if (arch) group[0].checked = false
          else for (const other of group.slice(1)) other.checked = false
        } })
      group.push(input)
      inputs.push(input)
      return h('label', {}, input, label)
    })
    return h('fieldset', {}, h('legend', { text: title }), options)
  })
  return {
    node: h('section', { class: 'fx-post-platforms', 'aria-label': t('支持平台') },
      t('支持平台（可多选）'),
      h('p', { text: t('留空表示支持全部平台。展示信息和平台选择只写入投稿副本的 plugin.json，本地源码保持不变。') }),
      h('div', {}, groups)),
    value: () => inputs.filter(input => input.checked).map(input => input.value),
  }
}

export function submissionPanel({ signal, owner, scrollContainer, desktop, showMarket }) {
  const button = (text, onClick, primary = false) => h('button', {
    class: 'fx-btn' + (primary ? ' fx-btn-primary' : ''), type: 'button', text, onClick,
  })
  const link = (text, href) => h('a', { class: 'fx-btn', text, href, target: '_blank', rel: 'noopener noreferrer' })
  const actions = (...children) => h('div', { class: 'fx-plugin-actions' }, children)
  const message = h('div', { role: 'status', class: 'fx-post-message', 'aria-live': 'polite' })
  const content = h('div', {})
  const panel = h('section', { class: 'fx-post', hidden: true }, message, content)
  const account = h('span', {})
  const list = h('div', { class: 'fx-post-list' })
  const refresh = button(t('刷新'), () => run(() => load(true), t('正在同步 PR…')))
  const remove = button(t('申请下架'), () => delist())
  remove.hidden = true
  const authorize = button(t('连接 GitHub'), () => run(connect))
  authorize.hidden = true
  let reviews
  const history = h('div', {}, actions(account, authorize, refresh, remove), list)
  let data, editor, timer, login, pending, reading, stage, generation = 0
  const post = (action, body = {}) => apiRequest(base + '/' + action, {
    method: 'POST', body, signal, headers: { 'x-flowx-apps': '1' },
  })
  function notice(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }
  function run(task, text = '') {
    if (pending) return
    const revision = generation
    notice(text)
    const job = pending = Promise.resolve().then(task)
    content.setAttribute('aria-busy', 'true')
    job.then(result => {
      if (revision === generation) notice(typeof result === 'string' ? result : '')
    }, error => {
      if (!signal.aborted && revision === generation) notice(error.message, true)
    }).finally(() => {
      if (pending === job) { pending = undefined; content.removeAttribute('aria-busy') }
    })
  }
  function stopLogin() {
    login?.abort()
    login = undefined
  }
  function close() {
    generation++
    reviews?.abort()
    reviews = undefined
    if (stage === 'reviews') content.replaceChildren()
    stage = undefined
    clearTimeout(timer)
    stopLogin()
    panel.hidden = true
    pending = reading = undefined
    content.removeAttribute('aria-busy')
  }
  signal.addEventListener('abort', close, { once: true })
  function page(name, node) {
    stage = name
    panel.hidden = false
    notice('')
    content.replaceChildren(node)
    scrollContainer.scrollTop = 0
  }
  function available() {
    return (data.owned || []).filter(item => !data.records.some(row => row.name === item.name &&
      !end.includes(row.status) && !(row.status === 'failed' && !row.number && !row.delist)))
  }
  function renderHistory() {
    remove.hidden = !data.account || !available().length
    authorize.hidden = !!data.account || !data.enabled
    account.textContent = data.account ? 'GitHub · @' + data.account : t('请连接 GitHub 查看审核进度')
    const all = [...data.drafts.map(d => ({ ...d, status: 'draft' })), ...data.records]
    const top = scrollContainer.scrollTop
    const focused = document.activeElement
    const rows = new Map([...list.children].map(node => [node.dataset.key, node]))
    const next = all.map(row => {
      const key = row.id || 'draft:' + row.name
      const listed = row.status === 'published' && data.owned?.some(item => item.name === row.name)
      const signature = JSON.stringify([row, listed])
      const old = rows.get(key)
      if (old?.signature === signature) return old
      const draft = row.status === 'draft'
      const edit = row.delist ? (row.status === 'closed' ? t('重新申请下架') : t('修改下架申请')) : draft ? t('继续编辑') : row.status === 'published' ? t('发布新版本') :
        row.status === 'closed' ? t('重新投稿') : row.status === 'failed' ? t('继续提交') : t('更新投稿')
      const node = h('article', { 'data-key': key, 'data-status': row.status },
        h('div', {}, h('strong', { text: row.fields.title || row.name }),
          h('span', { text: ' · ' + row.version }), h('p', { text: row.name + (row.delist ? t(' · 下架申请 · ') : ' · ') + t(labels[row.status]) }),
          row.detail && h('small', { text: row.detail })),
        actions(row.number && link(t('查看 PR #') + row.number, 'https://github.com/wwog/flowx-marketplace/pull/' + row.number),
          draft && button(t('删除草稿'), () => run(async () => { await post('discard', { name: row.name }); await load() })),
          listed && button(t('查看市场'), () => showMarket(row.name)),
          !['submitting', 'merged', 'delisted'].includes(row.status) &&
            button(edit, () => row.delist ? delist(row) : choose(row))))
      node.signature = signature
      return node
    })
    if (!next.length) next.push(h('p', { text: t('暂无投稿记录。在这里跟踪发布、升级和下架申请的审核进度。') }))
    if (list.children.length !== next.length || next.some((n, i) => n !== list.children[i])) list.replaceChildren(...next)
    scrollContainer.scrollTop = top
    if (list.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true })
  }

  async function load(sync = false) {
    const revision = generation
    const read = reading = {}
    if (sync && data?.account && data.records.some(r => !['published', 'delisted', 'closed'].includes(r.status))) await post('refresh')
    const result = await apiRequest(base, { signal })
    if (read !== reading || revision !== generation || signal.aborted) return
    const accountChanged = data?.account !== result.account || data?.enabled !== result.enabled
    data = result
    if (stage === 'history') renderHistory()
    if (editor?.removing && ['edit', 'confirm'].includes(stage) && editor.account !== result.account) {
      editor = undefined
      page('history', history)
      renderHistory()
      schedule()
      notice(t('GitHub 账号已变化，请重新选择插件'), true)
    } else if (stage === 'confirm' && editor?.account !== result.account) {
      page('edit', editor.form)
      notice(t('GitHub 账号已变化，请重新检查'), true)
    }
    if (stage === 'edit' && !login && (accountChanged || editor.needsAuth)) editor.updateAccount?.()
    if (stage === 'progress') notice(result.records.find(r => r.name === editor.name)?.detail || t('正在提交…'))
    return data.error
  }
  function schedule() {
    clearTimeout(timer)
    if (!owner.active || stage !== 'history') return
    timer = setTimeout(async () => {
      try {
        if (!document.hidden && !pending && stage === 'history') await load(true)
      } catch (error) { if (stage === 'history') notice(error.message, true) }
      schedule()
    }, 30000)
  }
  function changed(key) {
    if (stage === 'reviews' || (key === 'marketplace' && stage !== 'history')) return
    if (stage && !login) void load().catch(() => {})
  }

  function choose(row) {
    const revision = generation
    const picker = h('select', { class: 'fx-plugin-input', 'aria-label': t('投稿来源') },
      data.sources.map(value => {
        const [kind, name] = value.split(':')
        return h('option', { value, text: name + ' · ' + sources[kind] })
      }), h('option', { value: 'folder', text: t('选择插件文件夹…') }))
    const folder = h('input', { type: 'file', webkitdirectory: true, multiple: true, 'aria-label': t('插件文件夹') })
    if (row) picker.value = data.sources.includes(row.source) ? row.source : 'folder'
    const hint = h('p', {})
    picker.onchange = () => {
      folder.hidden = picker.value !== 'folder'
      hint.textContent = picker.value.startsWith('installed:') ? t('当前为安装副本。请核实作者身份与再发布权，谨防夹带本地数据。')
        : t('选择直接包含 plugin.json 的目录。文件夹草稿保留文案与平台选择，继续编辑时需重新选择文件。')
    }
    picker.onchange()
    async function inspect() {
      const source = picker.value
      const input = { source }
      if (source === 'folder') {
        const upload = pluginUpload()
        for (const file of folder.files) {
          const path = file.webkitRelativePath.split('/').slice(1).join('/')
          if (/(^|\/)(\.git|node_modules|data|logs?|cache|coverage)(\/|$)/i.test(path)) continue
          await upload.add(path, file)
        }
        input.files = upload.files
        if (!input.files.length) throw new Error(t('请先选择插件文件夹'))
      }
      const result = await post('inspect', input)
      if (stage !== 'choose' || revision !== generation || picker.value !== source) return
      if (row?.name && row.name !== result.name) throw new Error(t('请选择 ') + row.name + t(' 的源码'))
      edit(input, result, row)
    }
    page('choose', h('div', {}, h('h2', { text: t('1 · 选择插件') }), picker, folder, hint,
      actions(button(t('下一步'), () => run(inspect, t('正在静态检查源码…')), true))))
  }

  async function connect() {
    const attempt = login = new AbortController()
    try {
      const result = await deviceCodeModal({ id: 'github', name: 'GitHub' }, desktop, attempt.signal)
      if (attempt !== login || result.status === 'cancelled') return
      if (result.status !== 'connected') throw new Error(t('授权未完成或已过期，请重新连接'))
      login = undefined
      if (editor) editor.needsAuth = true
      await load()
      return t('GitHub 已连接，可以检查投稿')
    } finally {
      if (attempt === login) login = undefined
    }
  }

  function delist(row) {
    const options = row ? (data.owned || []).filter(item => item.name === row.name) : available()
    if (!options.length) return notice(t('没有可下架的插件，请刷新默认市场并核对 GitHub 账号'), true)
    const picker = h('select', { class: 'fx-plugin-input', 'aria-label': t('下架插件') }, options.map(item =>
      h('option', { value: item.name, text: item.title + ' · ' + item.name + ' · ' + item.version })))
    const category = h('select', { class: 'fx-plugin-input', 'aria-label': t('下架原因') },
      h('option', { value: '', text: t('请选择原因') }), data.categories.map(text => h('option', { text, value: text })))
    category.value = row?.delist.category || ''
    const reason = h('textarea', { class: 'fx-plugin-input', 'aria-label': t('下架说明'), rows: 5,
      placeholder: t('请说明具体原因、对用户的影响和可用的替代方案。不要填写凭据或未公开的漏洞细节。'),
      text: row?.delist.reason || '' })
    const values = () => ({ name: picker.value, version: options.find(item => item.name === picker.value).version,
      category: category.value, reason: reason.value.trim() })
    const check = button(t('预览下架申请'), () => run(async () => {
      const input = values()
      const revision = generation
      const preview = await post('delist-preview', input)
      if (stage !== 'edit' || revision !== generation) return
      if (preview.account !== editor.account) throw new Error(t('GitHub 账号已变化，请返回我的投稿重新选择'))
      if (JSON.stringify(input) !== JSON.stringify(values())) throw new Error(t('申请已修改，请重新检查'))
      confirm(input, preview)
    }, t('正在核对原投稿人和市场文件…')), true)
    const validate = () => {
      const chars = reason.value.match(/[\p{L}\p{N}]/gu) || []
      check.disabled = !category.value || chars.length < 10 || new Set(chars).size < 4 || [...reason.value.trim()].length > 500
    }
    category.onchange = reason.oninput = validate
    validate()
    const form = h('div', { class: 'fx-post-form' }, h('h2', { text: t('申请下架 · @') + data.account }),
      h('label', {}, t('默认市场中的插件'), picker), h('label', {}, t('下架原因'), category),
      h('label', {}, t('公开说明（至少 10 个文字或数字，最多 500 字）'), reason),
      h('p', { text: t('仅原投稿人可申请。仓库所有者审核合并后，市场将移除插件目录，GitHub Actions 会清理市场条目并更新索引。已安装的副本会保留，原名仍归你所有。') }),
      actions(button(t('返回我的投稿'), () => open()), check))
    editor = { removing: true, account: data.account, form }
    page('edit', form)
  }

  function edit(input, info, row) {
    const { name, version, icons } = info
    const field = (label, value, multiline = false) => {
      const attrs = { class: 'fx-plugin-input', 'aria-label': label }
      return multiline ? h('textarea', { ...attrs, rows: 3, text: value }) : h('input', { ...attrs, value })
    }
    const saved = row?.status === 'published' ? undefined : row?.fields
    const title = field(t('展示名称'), saved?.title ?? info.title)
    const description = field(t('简介'), saved?.description ?? info.description, true)
    const types = field(t('分类'), (saved?.types || info.types).join('、'))
    const platforms = platformPicker(saved?.platforms ?? info.platforms)
    const notes = field(t('更新说明'), end.includes(row?.status) ? '' : saved?.notes || '', true)
    const image = h('select', { class: 'fx-plugin-input', 'aria-label': t('图标') },
      h('option', { value: '', text: t('默认图标') }), icons.map(value => h('option', { value, text: value })))
    image.value = saved?.image ?? info.image ?? icons.find(path => /^icon\./i.test(path)) ?? ''
    const values = () => ({ ...input, title: title.value, description: description.value,
      types: types.value.split(/[,，、]/), platforms: platforms.value(), notes: notes.value, image: image.value })
    const auth = actions()
    const check = button(t('检查并预览'), () => run(async () => {
      const fields = values()
      const revision = generation
      const preview = await post('preview', fields)
      if (stage === 'edit' && revision === generation) {
        if (JSON.stringify(fields) !== JSON.stringify(values())) throw new Error(t('投稿信息已修改，请重新检查'))
        confirm(fields, preview)
      }
    }, t('正在核对原投稿人、版本和文件范围…')), true)
    const updateAccount = () => {
      editor.needsAuth = false
      check.disabled = !data.account
      auth.replaceChildren(data.enabled ? button(data.account ? t('重新授权') : t('连接 GitHub'), () => run(connect))
        : h('span', { text: t('请先启用 GitHub 连接插件') }), h('span', { text: data.account ? '@' + data.account : '' }))
    }
    const label = (text, control) => h('label', {}, text, control)
    const form = h('div', { class: 'fx-post-form' }, h('h2', { text: '2 · ' + name + '  ' + version }),
      label(t('展示名称'), title), label(t('简介'), description), label(t('分类（用顿号分隔）'), types),
      actions(['功能增强', '工作流节点', 'Apps 连接', 'UI 增强'].map(type => button('+ ' + typeLabel(type), () => {
        types.value = [...new Set([...types.value.split(/[,，、]/).map(t => t.trim()).filter(Boolean), type])].join('、')
      }))), platforms.node, label(t('图标 · 插件内图片，最大 256 KiB'), image), label(t('更新说明'), notes),
      h('p', { text: t('GitHub OAuth 固定申请 public_repo，可读写你有权限的公开仓库。只有确认投稿后才会写入 GitHub。') }),
      auth, actions(button(t('上一步'), () => { stopLogin(); choose(row) }),
        button(t('保存草稿'), () => run(async () => { await post('draft', values()); return t('已保存草稿') })), check))
    editor = { name, form, updateAccount }
    updateAccount()
    page('edit', form)
  }

  function confirm(input, preview) {
    editor.account = preview.account
    const { entry, previous, changes, body, number } = preview
    const removing = !!preview.delist
    editor.name = entry.name
    const revision = generation
    const file = h('select', { class: 'fx-plugin-input', 'aria-label': t('查看文件内容') },
      !removing && changes.map(c => h('option', { value: c.path, text: c.action + ' · ' + c.path })))
    const contents = h('div', {})
    file.onchange = () => contents.replaceChildren()
    const inspect = button(t('查看内容'), () => run(async () => {
      const path = file.value
      const text = await post('file', { ...input, ticket: preview.ticket, path })
      if (revision !== generation || stage !== 'confirm' || file.value !== path) return
      contents.replaceChildren(...[['previous', t('市场原文件')], ['current', t('即将提交')]].flatMap(([key, label]) =>
        text[key] === undefined ? [] : [h('strong', { text: label }), h('pre', { text: text[key] || t('（空文件）') })]))
    }, t('正在核对文件…')))
    const agree = h('input', { type: 'checkbox' })
    const back = button(t('返回编辑'), () => page('edit', editor.form))
    const submit = button(number ? t('确认并更新 PR #') + number : removing ? t('确认并提交下架 PR') : t('确认并提交 PR'), async () => {
      if (!agree.checked || pending) return
      submit.disabled = back.disabled = agree.disabled = inspect.disabled = true
      stage = 'progress'
      notice(t('正在核对文件和账号…'))
      try {
        await post(removing ? 'delist-submit' : 'submit', { ...input, ticket: preview.ticket, confirm: true })
        if (stage === 'progress' && generation === revision) open()
      } catch (error) {
        if (stage !== 'progress' || generation !== revision) return
        page('edit', editor.form)
        notice(error.message + t('。请重新检查后继续。'), true)
      }
    }, true)
    submit.disabled = true
    agree.onchange = () => { submit.disabled = !agree.checked }
    const review = removing ? [
      h('h2', { text: t('核对下架申请') }),
      h('strong', { text: entry.title + ' · ' + entry.name + ' · ' + entry.version }),
      h('pre', { text: body }),
      h('details', {}, h('summary', { text: t('将删除 ') + changes.length + t(' 个文件和对应的市场条目') }),
        h('pre', { text: changes.map(c => entry.name + '/' + c.path).join('\n') })),
      h('small', { text: t('申请理由和归属将公开保存在 ') + preview.archive + t('。历史提交仍可查看。') }),
    ] : [
      h('h2', { text: t('3 · 核对公开内容') }),
      h('article', {}, preview.icon && h('img', { width: 52, height: 52, src: preview.icon, alt: '' }),
        h('div', {}, h('strong', { text: entry.title + ' · ' + entry.version }),
          h('p', { text: entry.description }), h('small', { text: entry.types?.join(' · ') || t('其他') }),
          h('p', { text: t('支持平台 · ') + (entry.platforms?.join('、') || t('全部平台')) }))),
      h('div', { text: (previous ? t('更新 ') + previous + ' → ' + entry.version : t('首次上架')) + ' · ' +
        preview.filesCount + t(' 个文件 · ') + Math.ceil(preview.size / 1024) + ' KiB' }),
      h('small', { text: (previous ? t('已核对原投稿人，只更新本插件目录。') : t('仅新增本插件目录。')) +
        t('合并后由 GitHub Actions 根据 plugin.json 生成市场条目和总索引。请复核源码中是否含有密钥。') + preview.warnings.join('。') }),
      h('details', { open: true }, h('summary', { text: t('文件变化 · ') + entry.name }),
        h('pre', { text: changes.map(c => c.action + '  ' + c.path + '  (' + c.size + ' B)').join('\n') })),
      actions(file, inspect), contents,
      h('details', {}, h('summary', { text: t('注册内容（静态分析）') }),
        h('pre', { text: Object.entries(preview.registrations || {}).filter(([, items]) => items.length)
          .map(([group, items]) => group + ' · ' + items.join('、')).join('\n') || t('未识别到注册项') })),
      h('details', {}, h('summary', { text: t('预计生成的市场条目与 PR 说明') }),
        h('pre', { text: JSON.stringify(entry, null, 2) + '\n\n' + preview.title + '\n\n' + body })),
      h('h2', { text: t('4 · 确认公开提交') }),
    ]
    page('confirm', h('div', { class: 'fx-post-form' }, review,
      h('p', { text: t('将以 @') + preview.account + t(' 的身份') + (preview.account.toLowerCase() === 'wwog' ?
        t('创建或更新同仓投稿分支') : t('创建或复用公开 Fork 并推送投稿分支')) + t('，向 wwog/flowx-marketplace 的 main 提交 PR。') +
        (removing ? t('仓库所有者审核合并后才会下架。') : t('合并后才会上架。')) }),
      h('label', { class: 'fx-post-consent' }, agree, removing ? t('我已核对删除范围，确认公开提交下架申请') : t('我已检查文件，确认有权公开发布以上内容')), actions(back, submit)))
  }

  function openReviews(onCount, onDecision) {
    if (stage === 'reviews') return
    close()
    editor = undefined
    reviews = new AbortController()
    const view = reviewPanel({ signal: reviews.signal, button, link, actions, run, scrollContainer, onCount, onDecision })
    page('reviews', view.node)
    run(() => view.list(), t('正在读取待审核 PR…'))
  }

  function open(start) {
    if ((!start && stage === 'history') || (start && stage && !['history', 'reviews'].includes(stage))) return
    close()
    editor = undefined
    const revision = generation
    page('history', history)
    run(async () => {
      await load()
      if (revision !== generation) return
      if (start) choose()
      else { schedule(); return load(true) }
    }, t('正在读取投稿…'))
  }
  return { panel, open, openReviews, close, changed, activate: schedule, deactivate: () => clearTimeout(timer) }
}
