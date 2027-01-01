import { defineMessages } from '@flowx/client-modules/i18n'

export const t = defineMessages({ en: {
  '微信 · OpenClaw': 'WeChat · OpenClaw',
  '已连接 · ClawBot': 'Connected · ClawBot',
  '打开会话': 'Open chat',
  '管理': 'Manage',
  '绑定项目 · ': 'Linked project · ',
  'Personal Agent': 'Personal Agent',
  '微信、Telegram 和电脑端共用一份对话和独立记忆。消息依次处理，每条消息使用新的 Codex 线程。': 'WeChat, Telegram and desktop share one chat and private memory. Messages run in order, each on a new Codex thread.',
  '会话权限': 'Chat permissions',
  '新会话默认「帮我批准」，可在会话输入框左下角调整。审批和提问可在本人微信私聊中直接回复，私密输入请在 Flowx 处理。': 'New chats use auto-review. Change it at the bottom left of the composer. Reply to approvals and questions in your WeChat direct chat. Enter private input in Flowx.',
  '消息同步': 'Message sync',
  '先在微信里给 ClawBot 发一条消息。微信来信只回微信。电脑提问默认仅本地回复，点「直发微信」可直接发送文字。': 'Message ClawBot first. WeChat replies return to WeChat. Desktop replies stay local by default. Use Direct to send text.',
  '工作流节点': 'Workflow nodes',
  '在画布中搜索「微信」，可发送或收取文字和图片。工作流收到匹配的消息后，智能体不会重复回复。': 'Search WeChat on the canvas to send or receive text and images. The Agent ignores messages matched by workflows.',
} })
