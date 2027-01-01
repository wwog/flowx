import { t } from './client.modules/locale.js'
export const inject = []

export function apply(ctx) {
  ctx.provide('apps.view.weixin', details)
}

function details({ app, el, icon, button, openChat, manage }) {
  const node = el('section', 'fx-weixin')
  const head = el('header', 'fx-apps-row')
  const title = el('div', 'fx-apps-info')
  title.append(el('h1'), el('div', 'fx-apps-state connected'))
  head.append(icon(app.icon), title)
  const chat = openChat && button('', 'fx-btn-primary', openChat)
  const settings = button('', '', manage)
  if (chat) head.append(chat)
  head.append(settings)

  const group = el('div', 'fx-apps-group')
  function row(label, description) {
    const item = el('div', 'fx-apps-row')
    const info = el('div', 'fx-apps-info')
    info.append(el('strong', '', label), el('p', '', description))
    item.append(info)
    group.append(item)
  }
  const project = app.projects.find(p => p.id === app.agentChat?.project)
  function translate() {
    title.firstChild.textContent = t('微信 · OpenClaw')
    title.lastChild.textContent = t('已连接 · ClawBot')
    if (chat) chat.textContent = t('打开会话')
    settings.textContent = t('管理')
    group.replaceChildren()
    if (project) row(t('绑定项目 · ') + project.name, project.cwd)
    row(t('Personal Agent'), t('微信、Telegram 和电脑端共用一份对话和独立记忆。消息依次处理，每条消息使用新的 Codex 线程。'))
    row(t('会话权限'), t('新会话默认「帮我批准」，可在会话输入框左下角调整。审批和提问可在本人微信私聊中直接回复，私密输入请在 Flowx 处理。'))
    row(t('消息同步'), t('先在微信里给 ClawBot 发一条消息。微信来信只回微信。电脑提问默认仅本地回复，点「直发微信」可直接发送文字。'))
    row(t('工作流节点'), t('在画布中搜索「微信」，可发送或收取文字和图片。工作流收到匹配的消息后，智能体不会重复回复。'))
  }
  translate()
  node.append(head, group)
  return { node, translate, dispose() { node.remove() } }
}
