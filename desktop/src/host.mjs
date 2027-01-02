import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { readyOrigin } from './policy.ts'

export function startHost(ctx) {
  const { workspace, directory, dev } = ctx
  const key = randomUUID()
  const args = dev ? [join(workspace, 'packages/host/src/cli.ts'), 'start', '--managed', join(workspace, 'flowx.config.json')]
    : [join(process.resourcesPath, 'cli/node_modules/@flowx/host/src/cli.js'), 'start', '--managed',
        join(process.resourcesPath, 'cli/flowx.config.json')]
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', FLOWX_DESKTOP_SERVER_KEY: key }
  if (dev) env.FLOWX_DESKTOP_DEV = '1'
  if (!dev || process.env.FLOWX_APP_DATA_DIR) env.FLOWX_APP_DATA_DIR = directory
  const pipes = ['pipe', 'pipe', 'inherit']
  for (const [name] of ctx.channels) {
    env[name] = String(pipes.length)
    pipes.push('pipe')
  }
  const child = spawn(process.execPath, args, { cwd: dev ? workspace : directory, env, stdio: pipes })
  let fd = 3
  for (const [, connect] of ctx.channels) connect(child.stdio[fd++])
  const ready = Promise.withResolvers()
  const done = Promise.withResolvers()
  const timeout = setTimeout(() => ready.reject(Error('Flowx host startup timed out')), 30000)
  child.on('error', ready.reject)
  child.once('exit', (code, signal) => {
    ready.reject(Error('Flowx host exited during startup (' + code + ')'))
    done.resolve()
    if (!ctx.quitting) {
      console.error('Managed host exited unexpectedly', code ?? signal)
      ctx.exit(1)
    }
  })
  createInterface({ input: child.stdout }).on('line', line => {
    const origin = readyOrigin(line)
    if (origin) ready.resolve({ origin, key })
    else console.log(line)
  })
  ctx.stopHost = async () => {
    child.stdin.end()
    const force = setTimeout(() => child.kill('SIGKILL'), 5000)
    await done.promise
    clearTimeout(force)
  }
  return ready.promise.finally(() => clearTimeout(timeout))
}
