import { t } from './locale.js'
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
      const selector = dropdown({ label: t(label), onChange: async value => {
        if (value === ':custom') {
          update()
          const input = h('textarea', { rows: 1, maxlength: 80, 'aria-label': t('字体名称'), placeholder: t('例如 Source Han Sans SC') })
          input.value = current(ctx, key)
          const accepted = await confirmModal(inner, {
            title: t('自定义') + t(label), message: t('输入本机已安装的字体名称。其他设备缺少该字体时将使用默认字体。'),
            input, action: t('应用'), validate: name => validName(name) ? '' : t('请输入单个字体名称，可包含空格、数字和连字符。'),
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
        selector.setOptions([['', t('系统默认')], ...names.map(item => [item, t(labels.get(item) ?? item)]), [':custom', t('自定义…')]], name)
      }
      const name = h('strong')
      const preview = h('p', { class: token === 'mono' && 'fx-mono' })
      function translate() {
        name.textContent = t(label)
        preview.textContent = t(sample)
        selector.setAttribute('aria-label', name.textContent)
        update()
      }
      return { key, update, translate, node: h('div', { class: 'fx-pref-row' }, h('div', {}, name, preview), selector) }
    })
    const heading = h('h2')
    const note = h('p', { class: 'fx-font-note' })
    inner.append(heading, h('div', { class: 'fx-pref-group fx-fonts' }, rows.map(item => item.node)), note)
    function translate() {
      heading.textContent = t('字体')
      note.textContent = t('使用设备上已安装的字体。找不到所选字体时，自动使用系统默认字体。')
      for (const row of rows) row.translate()
    }
    translate()
    const off = ctx.on('locale/change', translate)
    const stop = ctx.storage.onChange(key => {
      for (const row of rows) if (!key || row.key === key) row.update()
    })
    return () => { off(); stop() }
  }
}
