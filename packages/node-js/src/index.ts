import { extname } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Context } from '@flowx/kernel'
import { defineNode, FlowxError, z, type NodeExecutionContext } from '@flowx/sdk'
import { compile } from './compile.ts'

export const inject = ['nodes']

async function script(code: string, timeoutMs: number, exec: NodeExecutionContext) {
  const { signal } = exec
  signal.throwIfAborted()
  const worker = new Worker(new URL('./worker' + extname(import.meta.filename), import.meta.url), {
    workerData: { code, context: exec.graphContext }, execArgv: [],
  })
  const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>()
  const abort = () => reject(new FlowxError('ABORTED', '脚本已中止'))
  const timer = setTimeout(() => reject(new FlowxError('JS_TIMEOUT', '脚本运行超时', { kind: 'uncertain' })), timeoutMs)
  signal.addEventListener('abort', abort, { once: true })
  worker.once('message', resolve)
  worker.once('error', reject)
  worker.once('exit', () => reject(new FlowxError('JS_EXIT', '脚本提前退出，请用 return 返回对象')))
  try {
    return await promise
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    await worker.terminate()
  }
}

export function apply(ctx: Context) {
  ctx.nodes.register(defineNode({
    name: 'js', title: 'JavaScript 脚本', builtin: true, effect: 'external', graphContext: true,
    checkConfig({ code }) {
      if (typeof code !== 'string' || !code.trim()) return
      try {
        compile(code)
      } catch (error) {
        return `脚本语法错误：${error instanceof Error ? error.message : '请检查脚本'}`
      }
    },
    description: '用上下文计算并返回下游变量。',
    help: '使用 ctx.input、ctx.prev、ctx.节点ID 和 ctx.loop 读取上下文快照，支持 await。用 return { comment: ctx.prev.title } 返回 JSON 对象，下游可选 comment。脚本不展开模板。以 host 权限运行，无沙箱，仅运行可信代码。中断后需人工重试。',
    input: z.object({
      code: z.string().min(1).meta({ title: '脚本', editor: 'javascript', description: '用 ctx 读取变量，用 return 返回对象。' }),
      outputs: z.record(z.string(), z.string()).optional().meta({ title: '输出变量说明', editor: 'outputs',
        description: '选填。为返回字段添加说明，下游在首次运行前即可选择。' }),
      timeoutMs: z.number().int().min(1).max(300000).optional().meta({ title: '超时毫秒', literal: true, description: '默认 30000，最多 300000' }),
    }),
    output: z.record(z.string(), z.unknown()).describe('脚本返回的变量'),
    execute: (input, exec) => script(input.code, input.timeoutMs ?? 30000, exec),
  }))
}
