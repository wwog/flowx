import { spawn, type ChildProcess } from 'node:child_process'
import type { Context } from '@flowx/kernel'
import { FlowxError, defineNode, errorMessage, z } from '@flowx/sdk'
import { blockedCommand } from '@flowx/sdk/commands'

export const inject = ['nodes']

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const KILL_GRACE_MS = 500

function killProcessTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    try {
      child.kill('SIGTERM')
    } catch {
      // process already gone
    }
    return
  }
  // The shell may already have exited while a background job in its
  // process group still owns stdout or stderr and keeps the step open.
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      // process already gone
    }
    return
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid!, 'SIGKILL')
    } catch {
      // group already gone
    }
  }, KILL_GRACE_MS)
  timer.unref?.()
}

/**
 * Official bash node.  Runs `bash -lc <command>` as an external effect:
 * arbitrary shell commands may have side effects, so a crash leaves the step
 * interrupted for an explicit retry instead of auto-running it again.
 *
 * Non-zero exit codes are returned as data ({ exitCode, ok, stdout, stderr })
 * so graph conditions can branch on them.  Timeouts, spawn failures, aborts
 * and oversized output throw FlowxError.
 */
export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: 'bash',
      title: 'Bash 命令',
      description: '执行 bash 命令，返回退出码、stdout、stderr。',
      help: '通过 bash -lc 执行命令，以 host 进程权限运行（无沙箱），只适合可信工作流。非零退出会作为数据返回，可直接接条件判断；超时、中止或输出超过 2MB 会抛错。effect=external，崩溃后不会自动重跑，需要人工 retry。',
      effect: 'external',
      builtin: true,
      input: z.object({
        command: z.string().min(1).describe('要执行的 bash 命令（通过 bash -lc）'),
        cwd: z.string().optional().describe('工作目录；默认 host 进程当前目录'),
        env: z.record(z.string(), z.string()).optional().describe('额外环境变量（JSON 对象，会覆盖同名环境变量）'),
        timeoutMs: z.number().int().positive().optional().describe('超时毫秒，默认 60000'),
      }),
      output: z.object({
        command: z.string().describe('实际执行的命令'),
        exitCode: z.number().int().nullable().describe('退出码'),
        signal: z.string().nullable().describe('终止信号'),
        stdout: z.string().describe('标准输出'),
        stderr: z.string().describe('标准错误输出'),
        ok: z.boolean().describe('命令是否成功'),
        durationMs: z.number().describe('耗时毫秒'),
      }),
      execute(input, exec) {
        if (exec.signal.aborted) {
          throw new FlowxError('ABORTED', 'bash command was aborted before it started')
        }
        if (exec.guardCommands && blockedCommand(input.command)) {
          throw new FlowxError('COMMAND_BLOCKED', 'Flowx 已阻止高风险命令')
        }
        const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
        const startedAt = Date.now()
        return new Promise((resolve, reject) => {
          let stdout = ''
          let stderr = ''
          let outputBytes = 0
          let settled = false
          let timedOut = false
          let aborted = false
          let outputLimitExceeded = false
          let exitCode: number | null = null
          let exitSignal: NodeJS.Signals | null = null

          let child: ChildProcess
          try {
            child = spawn('bash', ['-lc', input.command], {
              cwd: input.cwd && input.cwd.length > 0 ? input.cwd : undefined,
              env: { ...process.env, ...(input.env ?? {}) },
              detached: process.platform !== 'win32',
              stdio: ['ignore', 'pipe', 'pipe'],
            })
          } catch (error) {
            reject(new FlowxError('BASH_SPAWN_FAILED', `could not start bash: ${errorMessage(error)}`))
            return
          }

          child.stdout?.setEncoding('utf8')
          child.stderr?.setEncoding('utf8')

          const cleanup = (): void => {
            if (timer !== undefined) clearTimeout(timer)
            exec.signal.removeEventListener('abort', onAbort)
          }

          const fail = (error: unknown): void => {
            if (settled) return
            settled = true
            cleanup()
            reject(error)
          }

          const succeed = (): void => {
            if (settled) return
            settled = true
            cleanup()
            resolve({
              command: input.command,
              exitCode,
              signal: exitSignal,
              stdout,
              stderr,
              ok: exitCode === 0,
              durationMs: Date.now() - startedAt,
            })
          }

          const onAbort = (): void => {
            aborted = true
            killProcessTree(child)
          }

          const timer = setTimeout(() => {
            timedOut = true
            killProcessTree(child)
          }, timeoutMs)
          timer.unref?.()

          exec.signal.addEventListener('abort', onAbort, { once: true })
          if (exec.signal.aborted) onAbort()

          const capture = (stream: 'stdout' | 'stderr', chunk: string) => {
            if (settled || aborted || timedOut || outputLimitExceeded) return
            outputBytes += Buffer.byteLength(chunk)
            if (outputBytes > MAX_OUTPUT_BYTES) {
              outputLimitExceeded = true
              killProcessTree(child)
              return
            }
            if (stream === 'stdout') stdout += chunk
            else stderr += chunk
            ctx.emit('flowx/terminal-output', {
              runId: exec.runId, callIndex: exec.callIndex, attempt: exec.attempt, stream, chunk,
            })
          }
          child.stdout?.on('data', (chunk: string) => capture('stdout', chunk))
          child.stderr?.on('data', (chunk: string) => capture('stderr', chunk))
          child.on('error', (error) => {
            fail(new FlowxError('BASH_SPAWN_FAILED', `bash failed to start: ${errorMessage(error)}`))
          })
          child.on('close', (code, signal) => {
            exitCode = code
            exitSignal = signal
            if (aborted) {
              fail(new FlowxError('ABORTED', 'bash command was aborted'))
            } else if (timedOut) {
              fail(
                new FlowxError(
                  'BASH_TIMEOUT',
                  `bash command timed out after ${timeoutMs}ms: ${input.command}`,
                  { kind: 'uncertain' },
                ),
              )
            } else if (outputLimitExceeded) {
              fail(
                new FlowxError(
                  'BASH_OUTPUT_LIMIT',
                  `bash output exceeded ${MAX_OUTPUT_BYTES} bytes`,
                  { kind: 'uncertain' },
                ),
              )
            } else {
              succeed()
            }
          })
        })
      },
    }),
  )
}
