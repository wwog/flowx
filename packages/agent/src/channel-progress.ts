import { safeText } from '@flowx/discovery/privacy'
import type { AgentChannel, Item } from './provider.ts'
import type { Turn } from './store.ts'

// Fallback messages use fixed labels. Never interpolate tool data or plan text.
const operations = new Map([
  ['action:agent.goals', '查看持续目标'], ['action:agent.goal', '安排多步委托'], ['action:agent.goalControl', '处理持续目标'],
  ['action:agent.summary', '汇总任务'], ['action:agent.schedules', '查询定时委托'],
  ['action:agent.schedule', '创建定时委托'], ['action:agent.scheduleControl', '管理定时委托'],
  ['action:agent.memories', '查阅长期记忆'], ['action:agent.remember', '整理长期记忆'], ['action:agent.forget', '删除长期记忆'],
  ['action:deviceLink.set', '设置设备互联'], ['action:channel.send', '发送私聊消息'],
  ['action:workflow.get', '读取工作流'], ['action:workflow.validate', '校验工作流'],
  ['action:workflow.create', '创建工作流'], ['action:workflow.update', '更新工作流'],
  ['action:workflow.delete', '删除工作流'], ['action:workflow.triggers', '设置自动触发'],
  ['action:run.start', '启动工作流'], ['action:run.inspect', '检查运行结果'],
  ['action:run.node', '运行节点'], ['action:run.temporary', '运行临时工作流'],
  ['action:run.cancel', '停止工作流'], ['action:run.resume', '恢复工作流'], ['action:run.retry', '重试工作流'],
  ['action:run.recent', '查询运行记录'], ['action:plugin.check', '检查插件'],
  ['action:plugin.test', '测试插件'], ['action:plugin.install', '安装插件'],
  ['action:plugin.reload', '更新插件'], ['action:marketplace.requestInstall', '处理市场插件安装'],
])

function activity({ tool, action }: Item) {
  const name = tool?.name.replace(/^flowx_runtime · /, '')
  if (name === 'flowx_call') return operations.get(tool?.input ?? '') ?? '执行 Flowx 操作'
  if (name === 'flowx_search') return '搜索 Flowx 能力'
  if (name === 'flowx_read') {
    if (tool?.input === 'skill:app-usage' || tool?.input?.startsWith('app:')) return '查看应用能力'
    if (tool?.input === 'skill:workflow-development') return '查阅工作流开发指南'
    if (tool?.input === 'skill:plugin-development') return '查阅插件开发规范'
    if (tool?.input?.startsWith('node:')) return '核对节点参数'
    if (tool?.input?.startsWith('trigger:')) return '核对触发条件'
    return '查阅 Flowx 资料'
  }
  switch (action?.type) {
    case 'command': return '运行命令'
    case 'read': return '阅读文件'
    case 'list': case 'search': return '查找项目资料'
    case 'edit': return '修改文件'
    case 'web': return '搜索网页'
    case 'image': return '查看图片'
    default: return '调用工具'
  }
}

function fallback(items: Item[]) {
  const current = items.findLast(i => i.type === 'activity' && i.status === 'inProgress')
  if (current) return '正在' + activity(current) + '。'
  if (items.at(-1)?.phase === 'final_answer') return '正在整理最终回复。'
  if (items.at(-1)?.type === 'plan') return '正在安排接下来的步骤。'
  return '还在处理你的请求，完成后会在这里回复你。'
}

// Only short, complete, user-facing notes. Omit technical excerpts instead of
// forwarding raw commands, links, paths or partially redacted credentials.
export function channelNote(text: string) {
  if (text.length > 600 || safeText(text) !== text) return
  if (/[`\\{}]|(?:https?|file):|(?:^|[\s"'(（])(?:[~.]?\/|[>$#]\s)|\/[\w.-]+\//i.test(text)) return
  if (/\b(?:curl|wget|bash|zsh|sudo|git|npm|pnpm|python3?|cat|grep|ls|rm)\s+[-\w./]/i.test(text)) return
  if (/口令|密码|密钥|令牌|凭据|验证码|(?:api[_-]?key|password|secret|token|authorization|cookie)\b|[\w-]{32,}/i.test(text)) return
  const message = text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  if (message.length <= 240) return message
  return message.slice(0, 240).match(/^.*[。！？.!?](?=\s|[^\x00-\x7f]|$)/)?.[0]
}

export function channelProgress(send: AgentChannel['send']) {
  let current: Turn | undefined
  let idle: NodeJS.Timeout | undefined
  let throttle: NodeJS.Timeout | undefined
  let delivery: AbortController | undefined
  let paused = false
  let pending: string | undefined
  let previous = ''
  const sent = new Set<string>()

  function clearIdle() {
    clearTimeout(idle)
    idle = undefined
  }
  function clear() {
    clearIdle()
    clearTimeout(throttle)
    throttle = undefined
    pending = undefined
    delivery?.abort()
    delivery = undefined
  }
  async function report() {
    if (!current || paused || delivery) return
    clearIdle()
    const natural = pending
    pending = undefined
    const text = natural ?? fallback(current.items)
    if (text && text !== previous) {
      previous = text
      if (natural) sent.add(text)
      const controller = delivery = new AbortController()
      try {
        await send(text, controller.signal)
      } catch {
        // Best effort. Never retry an unconfirmed delivery or fail the turn.
      }
      if (controller.signal.aborted) return
      delivery = undefined
      throttle = setTimeout(flush, natural ? 10_000 : 2_000)
    }
    // Give the agent time to explain the next step before sending a fallback.
    idle = setTimeout(report, natural ? 60_000 : 30_000)
  }
  function flush() {
    throttle = undefined
    if (pending) void report()
  }
  return {
    start(turn: Turn) {
      current = turn
      idle = setTimeout(report, 10_000)
    },
    commentary(text: string) {
      if (!current || paused) return
      const message = channelNote(text)
      if (!message || sent.has(message)) return
      pending = message
      clearIdle()
      // Coalesce adjacent notes. An in-flight send arms the next flush.
      if (!delivery && !throttle) throttle = setTimeout(flush, 1000)
    },
    waiting(value: boolean) {
      if (!current || paused === value) return
      paused = value
      clear()
      previous = ''
      if (!value) idle = setTimeout(report, 10_000)
    },
    stop() {
      current = undefined
      clear()
    },
  }
}
