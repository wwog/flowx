import { defineMessages } from '@flowx/client-modules/i18n'

const t = defineMessages({
  zh: { page: '问候', loading: '正在加载…', hello: '你好', error: '读取失败' },
  en: { page: 'Greeting', loading: 'Loading…', hello: 'Hello', error: 'Load failed' },
})

export const inject = ['slots', 'shell', 'locale']

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'my-greeting', label: t.label('page'), icon: '✦', order: 20, cache: 'default' }, () => {
    const node = document.createElement('section')
    const controller = new AbortController()
    let message, status = 'loading'
    function render() { node.textContent = message ?? t(status) }
    render()
    const off = ctx.on('locale/change', render)
    async function load() {
      try {
        const response = await fetch('/api/my-greeting', { signal: controller.signal })
        if (!response.ok) throw new Error(response.statusText)
        message = (await response.json()).message
        status = 'hello'
      } catch { status = 'error' }
      if (!controller.signal.aborted) render()
    }
    void load()
    return { node, dispose() { off(); controller.abort() } }
  })
}
