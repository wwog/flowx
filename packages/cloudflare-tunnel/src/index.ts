import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import type { Context, Disposer } from '@flowx/kernel'

export const inject: string[] = []

export function findCloudflared() {
  const dirs = [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  for (const dir of new Set(dirs)) {
    if (!isAbsolute(dir)) continue
    const path = join(dir, 'cloudflared')
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch { /* Try the next installation directory. */ }
  }
}

export function quickTunnelOrigin(line: string) {
  const match = stripVTControlCharacters(line).match(
    /(?:^|[\s|])(https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com)\/?(?=$|[\s|])/,
  )
  return match?.[1]
}

export interface CloudflareTunnel {
  installed(): boolean
  /** Only a loopback port chosen by another host plugin can be published. */
  start(port: number, ready: (origin: string) => void, failed: (message: string) => void): Disposer
}

export function apply(ctx: Context) {
  const active = new Set<Disposer>()
  const tunnels: CloudflareTunnel = {
    installed: () => !!findCloudflared(),
    start(port, ready, failed) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的本机端口')
      const binary = findCloudflared()
      if (!binary) throw new Error('请先安装 cloudflared。')
      const child = spawn(binary, [
        'tunnel', '--url', 'http://127.0.0.1:' + port, '--protocol', 'http2', '--no-autoupdate',
      ], { stdio: ['ignore', 'ignore', 'pipe'], env: { HOME: process.env.HOME, PATH: process.env.PATH } })
      const lines = createInterface({ input: child.stderr })
      let connected = false
      const timer = setTimeout(() => finish('Cloudflare Tunnel 启动超时，请检查网络后重试。'), 30_000).unref()
      function finish(message?: string) {
        if (!active.delete(stop)) return
        clearTimeout(timer)
        lines.close()
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
        if (message) failed(message)
      }
      const stop = () => finish()
      active.add(stop)
      lines.on('line', line => {
        if (connected || !active.has(stop)) return
        const origin = quickTunnelOrigin(line)
        if (!origin) return
        connected = true
        clearTimeout(timer)
        ready(origin)
      })
      child.once('error', () => finish('无法运行 cloudflared，请检查安装后重试。'))
      child.once('exit', () => finish(connected ? 'Cloudflare Tunnel 已意外断开。' : 'Cloudflare Tunnel 启动失败，请检查网络和 cloudflared 配置。'))
      return stop
    },
  }
  ctx.provide('cloudflareTunnel', tunnels)
  ctx.effect(() => () => { for (const stop of active) stop() })
}
