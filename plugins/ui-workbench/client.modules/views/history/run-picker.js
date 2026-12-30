import { t } from '../../locale.js'
import { apiRequest, h } from '@flowx/client-modules/ui'
import { STATUS_LABELS, TRIGGER_LABELS, formatDateTime, shortRev, triggerLabel } from '../../shared/format.js'
import { icon } from '../../ui/icons.js'

const PAGE_SIZE = 10

function renderRun(run, current, choose, workflowNames) {
  const source = workflowNames ? workflowNames.get(run.definitionId) || run.definitionId : triggerLabel(run)
  return h('button', {
    class: 'fx-run-result', 'data-run-id': run.runId,
    'data-tooltip': workflowNames ? [source, source !== run.definitionId && run.definitionId, run.runId].filter(Boolean).join(' · ') : run.runId,
    'aria-current': current ? 'true' : undefined, onclick: () => choose(run),
  },
  h('time', { datetime: run.createdAt, text: formatDateTime(run.createdAt, true) }),
  h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }),
  h('span', { class: 'fx-run-source', text: source }),
  h('code', { text: shortRev(run.runId) }),
  current ? h('span', { text: t('当前') }) : icon('next', 14))
}

export function showRunPicker(app, onChoose, { definitionId, interrupted, opener }) {
  const { state, rootEl } = app
  const workflowNames = !definitionId && new Map(state.workflows.map(item => [item.id, item.title]))
  const title = definitionId ? state.workflows.find(item => item.id === definitionId)?.title || definitionId : t('所有工作流 · 已中断')
  const query = { status: '', trigger: '', q: '', page: 1, ...(interrupted ? { status: 'interrupted' } : state.history.query) }
  const dialog = h('dialog', {
    class: 'fx-run-picker', 'aria-label': t('查询执行历史'), 'data-editor-id': state.workflow?.id,
  })
  const results = h('div', { class: 'fx-run-results' })
  const count = h('span', { role: 'status' })
  const previous = h('button', {
    class: 'fx-btn fx-btn-sm', 'aria-label': t('上一页'), onclick: () => load(query.page - 1),
  }, icon('prev', 14))
  const next = h('button', {
    class: 'fx-btn fx-btn-sm', 'aria-label': t('下一页'), onclick: () => load(query.page + 1),
  }, icon('next', 14))
  const page = h('input', {
    class: 'fx-input', type: 'number', min: 1, 'aria-label': t('页码'),
    onchange: () => {
      if (page.value && page.checkValidity() && page.valueAsNumber !== query.page) load(page.valueAsNumber)
      else page.value = query.page
    },
    onkeydown: (event) => { if (event.key === 'Enter') page.blur() },
  })
  const pages = h('span')
  const search = h('input', {
    type: 'search', class: 'fx-input', placeholder: t('搜索运行 ID'), 'aria-label': t('搜索运行 ID'),
    value: query.q, autocomplete: 'off',
    oninput: (event) => { if (!event.isComposing) load(1, 200) },
    onkeydown: (event) => { if (event.key === 'Enter' && !event.isComposing) load(1) },
  })
  let timer
  let request = 0

  function dismiss() {
    window.clearTimeout(timer)
    dialog.close?.()
    dialog.remove()
    const fallback = state.history.open ? '[data-action="browse-runs"]' : '[data-action="toggle-runpanel"]'
    const focus = opener?.isConnected && !opener.hidden ? opener : rootEl.querySelector(fallback)
    focus?.focus({ preventScroll: true })
  }

  function choose(run) {
    dismiss()
    onChoose(run, { ...query, page: definitionId ? query.page : 1 })
  }

  function filter(name, label, options) {
    return h('div', { class: 'fx-run-filter', role: 'group', 'aria-label': label },
      h('span', { text: label }),
      Object.entries({ '': t('全部'), ...options }).map(([value, text]) => h('button', {
        text, value, 'data-filter': name,
        onclick: () => {
          query[name] = value
          load(1)
        },
      })))
  }

  function load(target, delay = 0) {
    window.clearTimeout(timer)
    const token = ++request
    query.page = target
    query.q = search.value.trim()
    for (const button of dialog.querySelectorAll('[data-filter]')) {
      button.setAttribute('aria-pressed', String(query[button.dataset.filter] === button.value))
    }
    previous.disabled = next.disabled = page.disabled = true
    page.value = target
    pages.textContent = '/ …'
    count.textContent = t('查询中…')
    results.replaceChildren()
    if (delay) timer = window.setTimeout(fetchPage, delay)
    else void fetchPage()

    async function fetchPage() {
      if (!dialog.isConnected) return
      const params = new URLSearchParams({ page: target, pageSize: PAGE_SIZE })
      if (definitionId) params.set('definitionId', definitionId)
      for (const key of ['status', 'trigger', 'q']) if (query[key]) params.set(key, query[key])
      let body
      try {
        body = await apiRequest(`/runs?${params}`)
        if (!Number.isSafeInteger(body?.total)) throw new Error(t('请重启 flowx 服务以启用历史分页查询。'))
      } catch (error) {
        if (token !== request || !dialog.isConnected) return
        count.textContent = t('查询失败')
        results.append(h('div', { class: 'fx-run-message', role: 'alert' }, error.message,
          h('button', { class: 'fx-btn fx-btn-sm', text: t('重试'), onclick: () => load(target) })))
        return
      }
      if (token !== request || !dialog.isConnected) return
      const totalPages = Math.max(1, Math.ceil(body.total / PAGE_SIZE))
      if (target > totalPages) return load(totalPages)
      count.textContent = t('共 {total} 条记录', { total: body.total })
      previous.disabled = target === 1
      next.disabled = target === totalPages
      page.disabled = totalPages === 1
      page.max = totalPages
      pages.textContent = t('/ {totalPages} 页', { totalPages })
      results.scrollTop = 0
      if (!body.runs.length) {
        results.append(h('div', { class: 'fx-run-message',
          text: query.q || query.status || query.trigger ? t('没有符合条件的执行记录') : t('暂无执行记录') }))
        return
      }
      results.append(...body.runs.map((run) => renderRun(run, run.runId === state.history.runId, choose, workflowNames)))
    }
  }

  dialog.append(
    h('div', { class: 'fx-picker-head' },
      h('h2', { text: t('执行历史') }),
      h('span', { class: 'fx-run-source', text: title }),
      h('button', { class: 'fx-icon-btn', 'aria-label': t('关闭查询'), onclick: dismiss }, icon('close'))),
    h('div', { class: 'fx-run-search' }, search,
      h('button', { class: 'fx-btn fx-btn-sm', text: t('查询'), onclick: () => load(1) }),
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm', text: t('重置'), onclick: () => {
        if (definitionId) query.status = ''
        query.trigger = search.value = ''
        load(1)
      } })),
    ...(definitionId ? [filter('status', t('状态'), STATUS_LABELS)] : []),
    filter('trigger', t('触发方式'), TRIGGER_LABELS),
    h('div', { class: 'fx-run-columns' }, [t('开始时间'), t('状态'), definitionId ? t('触发方式') : t('工作流'), t('运行 ID')].map((text) => h('span', { text }))),
    results,
    h('div', { class: 'fx-run-pages' }, count, previous, page, pages, next),
  )
  dialog.addEventListener('cancel', dismiss)
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dismiss()
  })
  rootEl.append(dialog)
  if (dialog.showModal) dialog.showModal()
  else dialog.setAttribute('open', '')
  search.focus({ preventScroll: true })
  load(query.page)
}
