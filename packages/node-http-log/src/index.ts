import type { Context } from '@flowx/kernel'
import { FlowxError, defineNode, z } from '@flowx/sdk'

export const inject = ['nodes']

export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: 'http.fetch',
      title: 'HTTP 请求',
      description: '发起只读 HTTP 请求，返回状态、文本和（如果响应是 JSON）解析后的 json。',
      effect: 'idempotent',
      builtin: true,
      input: z.object({
        url: z.string().min(1).describe('请求 URL'),
        headers: z.record(z.string(), z.string()).optional().describe('请求头（JSON 对象）'),
        timeoutMs: z.number().int().positive().optional().describe('超时毫秒，默认 15000'),
      }),
      output: z.object({
        status: z.number(),
        ok: z.boolean(),
        text: z.string(),
        contentType: z.string().nullable(),
        json: z.unknown().nullable(),
      }),
      async execute(input, exec) {
        const timeout = AbortSignal.timeout(input.timeoutMs ?? 15000)
        const signal = AbortSignal.any([exec.signal, timeout])
        let response: Response
        try {
          response = await fetch(input.url, {
            method: 'GET',
            headers: {
              'user-agent': 'flowx-http-fetch/0.1',
              accept: 'application/json, text/plain;q=0.9, */*;q=0.5',
              ...(input.headers ?? {}),
            },
            signal,
          })
        } catch (error) {
          if (exec.signal.aborted) {
            throw new FlowxError('ABORTED', 'http.fetch was aborted')
          }
          throw new FlowxError(
            'HTTP_REQUEST_FAILED',
            `GET ${input.url} failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        const text = await response.text()
        const contentType = response.headers.get('content-type')
        let json: unknown = null
        if (contentType?.toLowerCase().includes('json') && text.length > 0) {
          try {
            json = JSON.parse(text)
          } catch {
            json = null
          }
        }
        return {
          status: response.status,
          ok: response.ok,
          text,
          contentType,
          json,
        }
      },
    }),
  )

  ctx.nodes.register(
    defineNode({
      name: 'log.print',
      title: '打印日志',
      description: '把 message 打印到 host 进程日志（stdout/stderr）。',
      effect: 'idempotent',
      builtin: true,
      input: z.object({
        message: z.string().describe('要打印的文本，支持 {{nodeId.path}} 模板'),
        level: z.enum(['info', 'warn', 'error']).optional().describe('日志级别，默认 info'),
      }),
      output: z.object({
        printed: z.literal(true),
        message: z.string(),
      }),
      execute(input) {
        const level = input.level ?? 'info'
        const message = input.message.trimEnd()
        const line = `[flowx] ${message}`
        if (level === 'warn') console.warn(line)
        else if (level === 'error') console.error(line)
        else console.log(line)
        return { printed: true, message }
      },
    }),
  )
}
