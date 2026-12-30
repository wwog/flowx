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
    row(t('Codex 项目 · wechat_claw'), t('沿用本机 Codex 登录，按微信账号和绑定项目管理线程，微信独享 Codex 进程，原生记忆按账号和项目分开。默认使用最新可用的 GPT 模型和中等推理强度。旧线程自动归档，Flowx 仍保留会话历史。'))
    row(t('会话权限'), t('新会话默认「帮我批准」，可在会话输入框左下角调整。审批和提问可在本人微信私聊中直接回复，私密输入请在 Flowx 处理。'))
    row(t('消息同步'), t('先在微信里给 ClawBot 发一条消息。之后长任务进度和最终回复都会发到微信，点「直发微信」可直接发送文字。'))
    row(t('工作流节点'), t('在画布中搜索「微信」，可发送或收取文字和图片。工作流收到匹配的消息后，智能体不会重复回复。'))
  }
  translate()
  node.append(head, group)
  return { node, translate, dispose() { node.remove() } }
}
