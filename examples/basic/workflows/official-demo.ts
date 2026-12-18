import { defineGraphWorkflow } from '@flowx/sdk'

/**
 * 官方节点演示：bash + 条件分支 + 循环。
 *
 * trigger.manual → flow.loop(count=3)
 *   loop.body → bash(echo "第 n 轮") → loop
 *   loop.done → flow.if(count == 3)
 *     true  → bash(echo "循环完成")
 *     false → bash(echo "循环次数异常")
 */
export default defineGraphWorkflow({
  id: 'official-demo',
  title: 'Bash · 条件 · 循环',
  description: '演示官方 bash、flow.if、flow.loop 节点：循环执行 3 次，再用条件判断结果。',
  graph: {
    nodes: [
      {
        id: 'manual',
        type: 'trigger.manual',
        title: '手动触发',
        config: {},
        position: { x: 60, y: 330 },
      },
      {
        id: 'repeat',
        type: 'flow.loop',
        title: '循环 3 次',
        description: 'count=3；body 走 bash，done 走条件判断',
        config: { count: 3 },
        position: { x: 320, y: 320 },
      },
      {
        id: 'hello',
        type: 'bash',
        title: '打印轮次',
        config: { command: 'echo "第 {{loop.index}} 轮：你好 flowx"' },
        position: { x: 600, y: 140 },
      },
      {
        id: 'check',
        type: 'flow.if',
        title: '检查循环次数',
        config: { left: '{{repeat.count}}', operator: 'eq', right: 3 },
        position: { x: 600, y: 430 },
      },
      {
        id: 'summary',
        type: 'bash',
        title: '循环完成',
        config: { command: 'echo "循环完成，共 {{repeat.count}} 轮"' },
        position: { x: 900, y: 350 },
      },
      {
        id: 'fallback',
        type: 'bash',
        title: '次数异常',
        config: { command: 'echo "循环次数异常：{{repeat.count}}"' },
        position: { x: 900, y: 540 },
      },
    ],
    edges: [
      { id: 'edge-manual-repeat', from: 'manual', to: 'repeat' },
      { id: 'edge-body-hello', from: 'repeat', to: 'hello', fromPort: 'body' },
      { id: 'edge-hello-repeat', from: 'hello', to: 'repeat' },
      { id: 'edge-done-check', from: 'repeat', to: 'check', fromPort: 'done' },
      { id: 'edge-check-true', from: 'check', to: 'summary', fromPort: 'true' },
      { id: 'edge-check-false', from: 'check', to: 'fallback', fromPort: 'false' },
    ],
  },
})
