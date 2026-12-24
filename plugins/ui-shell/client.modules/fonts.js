import { dropdown } from '@flowx/client-modules/dropdown'
import { confirmModal } from '@flowx/client-modules/modal'
import { h } from '@flowx/client-modules/ui'

const fonts = [
  { key: 'uiFont', token: 'sans', label: '界面字体', sample: 'Flowx 工作流 · 运行成功 123',
    choices: ['PingFang SC', 'Songti SC', 'Microsoft YaHei', 'Source Han Sans SC', 'Inter', 'Arial', 'Georgia'] },
  { key: 'codeFont', token: 'mono', label: '代码字体', sample: 'const run = flowx(123)',
    choices: ['Menlo', 'Monaco', 'Consolas', 'JetBrains Mono', 'Fira Code', 'Courier New'] },
]
const labels = new Map([['PingFang SC', '苹方'], ['Songti SC', '宋体'], ['Microsoft YaHei', '微软雅黑'], ['Source Han Sans SC', '思源黑体']])

function validName(value) {
  return typeof value === 'string' && value.length <= 80 && /^[\p{L}\p{N} ._+-]+$/u.test(value) && value.trim()
}

function current(ctx, key) {
  return validName(ctx.manifest.preferences?.[key]) || ''
}

export function installFonts(ctx, save) {
  const style = document.documentElement.style
  function apply(key) {
    for (const font of fonts) {
      if (key && key !== font.key) continue
      const name = current(ctx, font.key)
      const property = '--fx-' + font.token
      if (name) style.setProperty(property, '"' + name + '", var(--fx-default-' + font.token + ')')
      else style.removeProperty(property)
    }
  }
  apply()
  ctx.storage.onChange(apply)
  ctx.effect(() => () => {
    for (const font of fonts) style.removeProperty('--fx-' + font.token)
  })

  return function fontSettings(inner) {
    const rows = fonts.map(({ key, label, sample, choices, token }) => {
      const selector = dropdown({ label, onChange: async value => {
        if (value === ':custom') {
          update()
          const input = h('textarea', { rows: 1, maxlength: 80, 'aria-label': '字体名称', placeholder: '例如 Source Han Sans SC' })
          input.value = current(ctx, key)
          const accepted = await confirmModal(inner, {
            title: '自定义' + label, message: '输入本机已安装的字体名称。其他设备缺少该字体时将使用默认字体。',
            input, action: '应用', validate: name => validName(name) ? '' : '请输入单个字体名称，可包含空格、数字和连字符。',
          })
          if (!accepted) return
          value = input.value.trim()
        }
        save(key, value || undefined)
        apply(key)
        update()
      } })
      function update() {
        const name = current(ctx, key)
        const names = name && !choices.includes(name) ? [...choices, name] : choices
        selector.setOptions([['', '系统默认'], ...names.map(item => [item, labels.get(item) ?? item]), [':custom', '自定义…']], name)
      }
      update()
      return { key, update, node: h('div', { class: 'fx-pref-row' },
        h('div', {}, h('strong', {}, label), h('p', { class: token === 'mono' && 'fx-mono' }, sample)), selector) }
    })
    inner.append(h('h2', {}, '字体'), h('div', { class: 'fx-pref-group fx-fonts' }, rows.map(item => item.node)),
      h('p', { class: 'fx-font-note' }, '使用设备上已安装的字体。找不到所选字体时，自动使用系统默认字体。'))
    return ctx.storage.onChange(key => {
      for (const row of rows) if (!key || row.key === key) row.update()
    })
  }
}
