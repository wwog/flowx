import { defineGraphWorkflow } from '@flowx/sdk'

/**
 * 定时（默认每分钟）获取成都天气并打印日志。
 *
 * - 正常入口：trigger.schedule 节点（由 flowx-schedule 插件按 cron 启动）
 * - 手动运行：POST /api/runs / 画布上的「手动运行」，跳过触发器直接执行 http.fetch → log.print
 * - 被其它工作流调用：同样跳过 trigger.* 节点，只执行步骤节点
 */
export default defineGraphWorkflow({
  id: 'chengdu-weather',
  title: '成都天气播报',
  description: '定时获取成都天气并打印日志；也可以手动运行或被其它工作流调用。',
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
        type: 'http.fetch',
        title: '获取成都天气',
        description: '请求 wttr.in 返回一行天气文本',
        config: {
          url: 'https://wttr.in/Chengdu?format=3&lang=zh',
          headers: { 'user-agent': 'flowx-weather-demo/0.1' },
          timeoutMs: 15000,
        },
        position: { x: 410, y: 240 },
      },
      {
        id: 'log',
        type: 'log.print',
        title: '打印天气日志',
        description: '把天气文本输出到 host 终端',
        config: {
          message: '成都天气：{{weather.text}}',
        },
        position: { x: 760, y: 240 },
      },
    ],
    edges: [
      { id: 'edge-schedule-weather', from: 'schedule', to: 'weather' },
      { id: 'edge-weather-log', from: 'weather', to: 'log' },
    ],
  },
})
