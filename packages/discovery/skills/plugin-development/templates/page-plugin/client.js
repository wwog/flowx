import { defineMessages } from '@flowx/client-modules/i18n'

const t = defineMessages({
  zh: { page: '笔记', text: '笔记内容', save: '保存', saved: '已保存', loadError: '读取失败', saveError: '保存失败，请重试' },
  en: { page: 'Note', text: 'Note text', save: 'Save', saved: 'Saved', loadError: 'Load failed', saveError: 'Save failed. Try again.' },
})

export const inject = ['slots', 'shell', 'locale']

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'my-note', label: t.label('page'), icon: '✎', order: 20, cache: 'default' }, ({ page }) => {
    const node = document.createElement('section')
    const text = document.createElement('textarea')
    const save = document.createElement('button')
    let status = 'save'
    function render() {
      text.setAttribute('aria-label', t('text'))
      save.textContent = t(status)
    }
    render()
    const off = ctx.on('locale/change', render)
    text.disabled = save.disabled = true
    node.append(text, save)
    ctx.storage.get('note').then(value => {
      text.value = value ?? ''
      text.disabled = save.disabled = false
    }).catch(() => { status = 'loadError'; render() })
    text.oninput = () => { status = 'save'; render() }
    save.onclick = async () => {
      const release = page.pin()
      const value = text.value
      save.disabled = true
      try { await ctx.storage.set('note', value); status = text.value === value ? 'saved' : 'save' }
      catch { status = 'saveError' }
      finally { save.disabled = false; release(); render() }
    }
    return { node, dispose: off }
  })
}
