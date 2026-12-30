import { defineMessages } from '@flowx/client-modules/i18n'

export const t = defineMessages({ en: {
  '微信 · OpenClaw': 'WeChat · OpenClaw',
  '已连接 · ClawBot': 'Connected · ClawBot',
  '打开会话': 'Open chat',
  '管理': 'Manage',
  '绑定项目 · ': 'Linked project · ',
  'Codex 项目 · wechat_claw': 'Codex project · wechat_claw',
  '沿用本机 Codex 登录，按微信账号和绑定项目管理线程，微信独享 Codex 进程，原生记忆按账号和项目分开。默认使用最新可用的 GPT 模型和中等推理强度。旧线程自动归档，Flowx 仍保留会话历史。': 'Uses local Codex sign-in and a dedicated process for WeChat. Threads and memory are separate by account and project. Defaults to the latest GPT model with medium effort. Older threads are archived and Flowx keeps the history.',
  '会话权限': 'Chat permissions',
  '新会话默认「帮我批准」，可在会话输入框左下角调整。审批和提问可在本人微信私聊中直接回复，私密输入请在 Flowx 处理。': 'New chats use auto-review. Change it at the bottom left of the composer. Reply to approvals and questions in your WeChat direct chat. Enter private input in Flowx.',
  '消息同步': 'Message sync',
  '先在微信里给 ClawBot 发一条消息。之后长任务进度和最终回复都会发到微信，点「直发微信」可直接发送文字。': 'Message ClawBot on WeChat first. Progress and final replies will sync to WeChat. Use Direct to send text without the Agent.',
  '工作流节点': 'Workflow nodes',
  '在画布中搜索「微信」，可发送或收取文字和图片。工作流收到匹配的消息后，智能体不会重复回复。': 'Search WeChat on the canvas to send or receive text and images. The Agent ignores messages matched by workflows.',
} })
