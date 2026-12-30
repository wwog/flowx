import { t } from './client.modules/locale.js'
export function apply(ctx) {
  ctx.provide('apps.view.github', ({ app, el, button, manage, icon }) => {
    const node = el('div')
    const description = el('p')
    const hint = el('p')
    const control = button('', '', manage)
    node.append(icon(app.icon), el('h1', '', 'GitHub · ' + app.label), description, hint, control)
    function translate(current) {
      description.textContent = current.description
      hint.textContent = t('前往「插件 → 插件市场」上架插件。在「我的投稿」跟踪审核、更新原 PR 或发布新版本。')
      control.textContent = t('管理连接')
    }
    translate(app)
    return { node, translate, dispose() {} }
  })
}
