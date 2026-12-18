import { defineGraphWorkflow } from '@flowx/sdk'

/**
 * 成都天气播报：定时触发 → 系统节点 bash。
 *
 * bash 节点用 curl 请求 wttr.in（format=3 返回一行天气文本）；运行结果里
 * `stdout` 是天气文本，`exitCode` / `stderr` 可用于错误排查。天气不再依赖
 * HTTP / 日志节点；如要检查 HTTP 状态可接 flow.if 判断 stdout 是否为空。
 */
export default defineGraphWorkflow({
  id: 'chengdu-weather',
  title: '成都天气播报',
  description: '定时用系统节点 bash + curl 获取成都天气；也可以手动运行或被其它工作流调用。',
  graph: {
    nodes: [
      {
        id: 'schedule',
        type: 'trigger.schedule',
        title: '定时触发',
        description: '按 cron 自动启动；手动执行会跳过此节点',
        config: { cron: '* * * * *', timezone: 'Asia/Shanghai' },
        position: { x: 80, y: 240 },
      },
      {
        id: 'weather',
        type: 'bash',
        title: '获取成都天气',
        description: '用 bash + curl 请求 wttr.in 返回一行天气文本',
        config: {
          command: 'curl -fsS --max-time 15 -A "flowx-weather-demo/0.1" "https://wttr.in/Chengdu?format=3&lang=zh"',
          timeoutMs: 20000,
        },
        position: { x: 410, y: 240 },
      },
    ],
    edges: [{ id: 'edge-schedule-weather', from: 'schedule', to: 'weather' }],
  },
})
