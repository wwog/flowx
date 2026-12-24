import { apiRequest, h } from '@flowx/client-modules/ui'
import { variableOptions, variableText } from '../model/variables.js'

export function changed(control) {
  const Event = control.ownerDocument.defaultView.Event
  control.dispatchEvent(new Event('input', { bubbles: true }))
  control.dispatchEvent(new Event('change', { bubbles: true }))
}

// One inline picker at a time. Closing also invalidates any in-flight response.
export function picker(field, button, placeholder, load, choose, remote = false, refreshable = false) {
  const parent = field.closest('.fx-fields') || field
  const previous = parent.querySelector('.fx-picker')
  const toggle = previous?.parentElement === field && button.getAttribute('aria-expanded') === 'true'
  previous?.querySelector('[data-close-picker]').click()
  if (toggle) return
  let items = []
  let next, warning
  let revision = 0
  let timer
  const search = h('input', { class: 'fx-input', type: 'search', placeholder, 'aria-label': placeholder })
  const list = h('div', { class: 'fx-options', 'aria-live': 'polite' })
  function close() {
    revision++
    clearTimeout(timer)
    panel.remove()
    button.setAttribute('aria-expanded', 'false')
  }
  const panel = h('div', { class: 'fx-picker', onkeydown(event) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
      button.focus()
    }
  } }, h('div', { class: 'fx-field-row' }, search,
    refreshable && h('button', { type: 'button', class: 'fx-mini', text: '刷新列表', onclick: () => refresh() }),
    h('button', { type: 'button', class: 'fx-mini', 'data-close-picker': '', 'aria-label': '收起选项', text: '关闭', onclick: close })), list)
  field.append(panel)
  button.setAttribute('aria-expanded', 'true')
  search.focus()
  const note = text => h('div', { class: 'fx-picker-note', text })
  function render() {
    const query = search.value.trim().toLowerCase()
    const matches = items.filter(item => remote || [item.label, item.description, item.group, refreshable ? '' : item.value]
      .join(' ').toLowerCase().includes(query))
    list.replaceChildren(...matches.map(item => h('button', {
      type: 'button', class: 'fx-option', 'data-option': item.value,
      onclick() { close(); choose(item) },
    }, h('span', { text: item.label }), h('small', { text: [item.group, item.description].filter(Boolean).join(' · ') }))))
    if (!matches.length) list.append(note(query ? '没有匹配项' : '暂无可选项'))
    if (warning) list.append(note(warning))
    if (next) list.append(h('button', { type: 'button', class: 'fx-mini', text: '加载更多', onclick: () => refresh(next) }))
  }
  async function refresh(cursor) {
    const request = ++revision
    list.replaceChildren(note('正在加载…'))
    try {
      const page = await load(search.value.trim(), cursor)
      if (request !== revision) return
      items = cursor ? [...items, ...page.items] : page.items
      warning = page.warning
      next = page.next
      render()
    } catch (error) {
      if (request === revision) list.replaceChildren(note(error.message),
        h('button', { type: 'button', class: 'fx-mini', text: '重试', onclick: () => refresh() }))
    }
  }
  search.addEventListener('input', () => {
    if (!remote) return render()
    revision++
    list.replaceChildren(note('正在搜索…'))
    clearTimeout(timer)
    timer = setTimeout(() => refresh(), 300)
  })
  void refresh()
}

export function variableButton(state, node, field, javascript, insert) {
  const button = h('button', { type: 'button', class: 'fx-mini fx-add-variable', text: '＋ 添加变量',
    'aria-expanded': 'false', onclick() {
      picker(field, button, '搜索变量或说明', () => ({
        items: variableOptions(state, node).map(({ path, description, group }) => ({
          value: path, label: variableText(path, javascript), description, group,
        })),
      }), item => insert(item.label))
    } })
  return button
}

async function agentOptions(key, values) {
  const provider = values.provider || 'codex'
  if (key === 'model' || key === 'effort') {
    const models = await apiRequest('/agent/models/' + encodeURIComponent(provider))
    if (key === 'model') return { items: models.map(m => ({ value: m.id, label: m.name })) }
    const model = values.model ? models.find(m => m.id === values.model) : models.find(m => m.default)
    return { items: (model?.efforts || []).map(value => ({ value, label: value })) }
  }
  const { projects, providers, chats } = await apiRequest('/agent')
  if (key === 'project') return { items: [
    { value: '', label: '不绑定项目' },
    ...projects.map(p => ({ value: p.id, label: p.name, description: p.cwd })),
  ] }
  if (key === 'provider') return { items: providers.map(p => ({ value: p.id, label: p.name })) }
  if (key === 'mode') {
    const modes = providers.find(p => p.id === provider)?.modes || []
    return { items: modes.filter(m => !m.confirmation).map(m => ({ value: m.id, label: m.name, description: m.hint })) }
  }
  return { items: chats.filter(c => c.project === values.project && c.provider === provider && c.resumable && !c.running)
    .map(c => ({ value: c.id, label: c.title, description: c.id })) }
}

export function choiceField(node, key, property, input, field, state) {
  const { app, depends, remoteSearch, catalog, selectOnly } = property.appOptions || property.agentOptions
  const saved = node.fieldLabels?.[key]
  const open = h('button', { type: 'button', class: selectOnly ? 'fx-input fx-choice' : 'fx-btn fx-btn-sm', 'aria-expanded': 'false',
    'aria-label': '选择' + property.title, onclick() {
      picker(field, open, '搜索' + property.title, (search, cursor) => {
        const values = Object.fromEntries(depends.map(name => [name, node.config?.[name] || '']))
        if (app === 'tmm' && key === 'sender' && node.config?.replyTo) {
          const source = state.draft.nodes.find(n => '{{' + n.id + '}}' === node.config.replyTo.message)
          if (!source?.config?.chatId) throw new Error('请先在关联节点选择会话')
          values.chatId = source.config.chatId
        }
        if (Object.values(values).some(value => String(value).includes('{{'))) {
          throw new Error('上游字段使用了变量。请在此添加变量或直接输入运行时的值。')
        }
        if (property.agentOptions) return agentOptions(key, values)
        return apiRequest('/apps/' + encodeURIComponent(app) + '/options', {
          method: 'POST', headers: { 'x-flowx-apps': '1' },
          body: { ...values, field: key, catalog, cursor, search: remoteSearch ? search : '' },
        })
      }, item => {
        input.value = item.value
        display(item.value === '' ? null : item)
        changed(input)
      }, remoteSearch, selectOnly)
    } })
  const selected = selectOnly ? open : h('button', { type: 'button', class: 'fx-input fx-choice', onclick: () => open.click() })
  const clear = h('button', { type: 'button', class: 'fx-mini', text: '清除', onclick() {
    field.querySelector('[data-close-picker]')?.click()
    input.value = ''
    display(null)
    changed(input)
    if (selectOnly) open.focus()
    else input.focus()
  } })
  function display(item) {
    selected.hidden = !selectOnly && !item
    clear.hidden = !item && !(selectOnly && input.value)
    input.hidden = !!selectOnly || !!item
    selected.textContent = selected.title = item?.label || (selectOnly && input.value ? '已选择，点击重新选择' : '请选择' + property.title)
    input.dataset.optionLabel = item?.label || ''
    input.dataset.selectedValue = item?.value || ''
    if (!selectOnly) open.textContent = item ? '更换' : '选择'
  }
  if (property.agentOptions && key === 'project') input.dataset.configKind = 'optional-string'
  if (selectOnly) {
    input.type = 'hidden'
    input.dataset.configKind = 'enum'
  }
  display(saved && saved.value === input.value && (!selectOnly || saved.label !== input.value) ? saved : null)
  field.dataset.depends = depends.join(' ')
  field.addEventListener('reset-option', () => {
    field.querySelector('[data-close-picker]')?.click()
    if (input.value.includes('{{')) return
    input.value = ''
    display(null)
  })
  input.addEventListener('input', () => {
    if (!selected.hidden && input.dataset.selectedValue !== input.value) display(null)
  })
  const row = h('div', { class: 'fx-field-row' }, input, !selectOnly && selected, open, clear)
  return row
}
