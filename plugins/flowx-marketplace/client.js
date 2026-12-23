import { confirmModal } from '@flowx/client-modules/modal'

const base = '/marketplace/repositories'

export function apply(ctx) {
  let selected
  ctx.provide('pluginMarketplace', ({ h, icon, apiRequest, installed, selectPlugin, plugins, signal }) => {
    let repos = []
    let catalog
    let reading
    let busy = false
    const source = h('select', { class: 'fx-plugin-input', 'aria-label': '市场仓库', onChange: () => load(source.value) })
    const refresh = h('button', { class: 'fx-btn', onClick: () => load(source.value) }, icon('refresh'), '刷新')
    const remove = h('button', { class: 'fx-btn fx-btn-danger', onClick: removeRepo }, '移除仓库')
    const info = h('p', { class: 'fx-market-source' })
    const status = h('div', { role: 'status', hidden: true })
    const list = h('div', { class: 'fx-market-list' })
    const search = h('input', {
      type: 'search', class: 'fx-plugin-input', placeholder: '搜索名称或简介', 'aria-label': '搜索市场插件', onInput: renderList,
    })
    const count = h('span', { class: 'fx-plugin-hint' })
    const filters = h('div', { class: 'fx-plugin-install-row', hidden: true }, search, count)
    const field = (label, placeholder, required = false) => h('input', {
      class: 'fx-plugin-input', 'aria-label': label, placeholder, required, autocomplete: 'off',
    })
    const url = field('市场 Git 仓库地址', 'https://github.com/owner/repo.git', true)
    const ref = field('市场分支或标签', '分支或标签（可选）')
    const dir = field('市场根目录', '市场目录（默认仓库根目录）')
    const submit = h('button', { class: 'fx-btn fx-btn-primary', type: 'submit' }, '验证并添加')
    const form = h('form', { class: 'fx-market-form', hidden: true, onSubmit: addRepo },
      h('strong', { text: 'Git 仓库地址' }),
      h('p', { text: '支持 HTTPS 和本机 file:// 仓库。市场目录中需有 index.jsonl 文件。' }),
      h('div', { class: 'fx-plugin-install-row' }, url),
      h('div', { class: 'fx-plugin-install-row' }, ref, dir, submit))
    const add = h('button', { class: 'fx-btn', 'aria-expanded': 'false', onClick: () => {
      form.hidden = !form.hidden
      add.setAttribute('aria-expanded', String(!form.hidden))
      if (!form.hidden) url.focus()
    } }, icon('add'), '添加仓库')

    function notice(message, error = false) {
      status.hidden = !message
      status.className = 'fx-plugin-notice ' + (error ? 'error' : 'info')
      status.textContent = message || ''
    }

    function renderList() {
      filters.hidden = !catalog?.plugins.length
      list.replaceChildren()
      if (!catalog) return
      const query = search.value.trim().toLowerCase()
      const results = catalog.plugins.filter(item =>
        [item.title, item.name, item.description].join(' ').toLowerCase().includes(query))
      count.textContent = results.length + ' 个插件'
      if (!results.length) list.append(h('p', { text: query ? '没有匹配的插件' : '仓库中还没有插件' }))
      for (const item of results) {
        const current = plugins.find(plugin => plugin.name === item.name)
        const logo = h('div', { class: 'fx-market-icon' }, icon('box', 24))
        if (item.image) logo.replaceChildren(h('img', {
          alt: '', referrerpolicy: 'no-referrer', loading: 'lazy', onError: () => logo.replaceChildren(icon('box', 24)),
          src: item.image,
        }))
        list.append(h('article', { class: 'fx-market-item' }, logo,
          h('div', { class: 'fx-market-text' },
            h('h2', { text: item.title || item.name }),
            h('div', { class: 'fx-plugin-hint', text: [item.title && item.name, item.version && 'v' + item.version].filter(Boolean).join(' · ') }),
            h('p', { text: item.description })),
          current
            ? h('button', { class: 'fx-btn', disabled: busy, onClick: () => selectPlugin(item.name) },
              current.source === 'installed' ? '已安装 · 查看' : '查看已有插件')
            : h('button', { class: 'fx-btn fx-btn-primary', disabled: busy, onClick: () => install(item) },
              catalog.source === 'local' ? '安装本地示例' : '下载并安装')))
      }
    }

    function showRepo(id, result) {
      selected = id
      catalog = result
      const repo = repos.find(item => item.id === id)
      source.replaceChildren(...repos.map(item => h('option', {
        value: item.id, selected: item.id === id,
        text: item.id === 'flowx' ? 'Flowx 默认市场' : [item.url, item.ref, item.dir].filter(Boolean).join(' · '),
      })))
      remove.hidden = id === 'flowx'
      info.textContent = [repo.url, repo.ref, repo.dir, result && result.source !== 'local' && result.revision.slice(0, 8)].filter(Boolean).join(' · ')
      notice(result?.source === 'local' ? '远端市场暂不可用或尚未发布全部插件，当前显示源码中的本地示例。'
        : result?.source === 'local-index' ? '正在使用随附的市场索引，插件将从上方 Git 仓库下载。' : '')
      search.value = ''
      renderList()
    }

    async function load(id) {
      reading?.abort()
      reading = new AbortController()
      const request = AbortSignal.any([signal, reading.signal])
      try {
        if (!repos.length) repos = (await apiRequest(base, { signal: request })).repositories
        if (request.aborted) return
        if (!repos.some(item => item.id === id)) id = repos[0].id
        showRepo(id)
        notice('正在读取市场索引…')
        const result = await apiRequest(base + '/' + id + '/plugins', { signal: request })
        if (!request.aborted) showRepo(id, result)
      } catch (error) {
        if (!request.aborted) notice(error.message, true)
      }
    }

    async function change(message, work) {
      if (busy) return
      busy = true
      reading?.abort()
      for (const el of [add, submit, url, ref, dir, source, refresh, remove]) el.disabled = true
      renderList()
      notice(message)
      try {
        await work()
      } catch (error) {
        if (!signal.aborted) notice(error.message, true)
      } finally {
        busy = false
        for (const el of [add, submit, url, ref, dir, source, refresh, remove]) el.disabled = false
        renderList()
      }
    }

    function addRepo(event) {
      event.preventDefault()
      return change('正在验证仓库…', async () => {
        const result = await apiRequest(base, {
          method: 'POST', signal, body: { url: url.value.trim(), ref: ref.value.trim(), dir: dir.value.trim() },
        })
        if (signal.aborted) return
        repos.push(result.repository)
        form.reset()
        form.hidden = true
        add.setAttribute('aria-expanded', 'false')
        showRepo(result.repository.id, result)
      })
    }

    async function removeRepo() {
      const id = source.value
      if (!await confirmModal(source, {
        title: '移除市场仓库', action: '确认移除', danger: true,
        message: `确定移除「${source.selectedOptions[0].textContent}」吗？已安装的插件将保留。`,
      })) return
      return change('正在移除…', async () => {
        await apiRequest(base + '/' + id, { method: 'DELETE', signal })
        if (signal.aborted) return
        repos = repos.filter(item => item.id !== id)
        void load(repos[0].id)
      })
    }

    function install(item) {
      return change('正在安装 ' + item.name + '…', async () => {
        const result = await apiRequest(base + '/' + catalog.repository.id + '/install', {
          method: 'POST', signal, body: { name: item.name, revision: catalog.revision },
        })
        if (!signal.aborted) await installed(result)
      })
    }

    void load(selected)
    return h('section', { class: 'fx-market' },
      h('style', { text: styles }),
      h('div', { class: 'fx-plugin-heading' }, h('h1', { text: '插件市场' }), add),
      h('p', { text: '仅安装来自可信仓库的插件。插件可能立即运行，并访问本机文件和网络。' }),
      form, h('div', { class: 'fx-plugin-install-row' }, source, refresh, remove),
      info, status, filters, list)
  })
}

const styles = `
.fx-market [hidden] { display: none; }
.fx-market-form { margin-top: 18px; padding: 16px; border: 1px solid var(--fx-border); border-radius: 14px; }
.fx-market .fx-market-source { font-size: 12px; margin: 7px 0 20px; }
.fx-market .fx-plugin-input { color: var(--fx-ink); }
.fx-market-list { margin-top: 15px; }
.fx-market-item { display: flex; gap: 16px; align-items: center; padding: 19px 0; border-top: 1px solid var(--fx-border); }
.fx-market-text { flex: 1; min-width: 0; }
.fx-market-text h2 { margin: 0 0 3px; font-size: 16px; }
.fx-market-text p, .fx-market-form p { font-size: 13px; }
.fx-market-icon { width: 56px; height: 56px; flex: none; display: grid; place-items: center; background: var(--fx-panel-2); border-radius: 13px; }
.fx-market-icon img { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; }
@container (max-width: 460px) {
  .fx-market-item { align-items: start; display: grid; grid-template-columns: auto 1fr; gap: 12px; }
  .fx-market-item button { grid-column: 2; justify-self: start; }
}
`
