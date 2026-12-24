export const inject = []

export function apply(ctx) {
  ctx.provide('apps.view.weixin', details)
}

function details({ app, el, icon, button, openChat, manage }) {
  const node = el('section', 'fx-weixin')
  const head = el('header', 'fx-apps-row')
  const title = el('div', 'fx-apps-info')
  title.append(el('h1', '', '微信 · OpenClaw'), el('div', 'fx-apps-state connected', '已连接 · ClawBot'))
  head.append(icon(app.icon), title)
  if (openChat) head.append(button('打开会话', 'fx-btn-primary', openChat))
  head.append(button('管理', '', manage))

  const group = el('div', 'fx-apps-group')
  function row(label, description) {
    const item = el('div', 'fx-apps-row')
    const info = el('div', 'fx-apps-info')
    info.append(el('strong', '', label), el('p', '', description))
    item.append(info)
    group.append(item)
  }
  const project = app.projects.find(p => p.id === app.agentChat?.project)
  if (project) row('绑定项目 · ' + project.name, project.cwd)
  row('Codex 项目 · wechat_claw', '沿用本机 Codex 登录，按微信账号和绑定项目管理线程，微信独享 Codex 进程，原生记忆按账号和项目分开。默认使用最新可用的 GPT 模型和中等推理强度。旧线程自动归档，Flowx 仍保留会话历史。')
  row('只读访问', '在专属会话中用文字或图片提问。需要审批时，请回到 Flowx 处理。')
  row('消息同步', '先在微信里给 ClawBot 发一条消息。之后两端提问的最终回复都会发到微信，点「直发微信」可直接发送文字。')
  row('工作流节点', '在画布中搜索「微信」，可发送或收取文字和图片。工作流收到匹配的消息后，Agent 不会重复回复。')
  node.append(head, group)
  return { node, dispose() { node.remove() } }
}
