#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Socket } from 'node:net'
import manifest from '../../../package.json' with { type: 'json' }
import { loadHostConfig, startHost } from './index.ts'
import { claimHost } from './host-lock.ts'
import { probePlugin } from './plugin-check.ts'

// Limit Electron's Node mode to the host. Editors and interactive shells must not inherit it.
if (process.versions.electron) delete process.env.ELECTRON_RUN_AS_NODE

const USAGE = `flowx — workflows, nodes and a journal in one host

Usage:
  flowx [start] [--managed] [path/to/flowx.config.json]
  flowx plugin check <directory>
  flowx plugin test <directory> [--node <name> [--input <json>]]

Only test trusted plugins. Test executes host code in a temporary process
with filesystem and network access. Check validates entries without running them.

Options:
  --managed        start or reuse a loopback host and report readiness until stdin EOF
  -h, --help       show this help
  -v, --version    show the version

The config path defaults to ./flowx.config.json.  Paths inside the config are
resolved relative to the config file. Set FLOWX_APP_DATA_DIR to an absolute
application data directory to resolve dataDir (default: data) under it.
`

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const rawArgs = process.argv.slice(2)
if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
  console.log(USAGE)
  process.exit(0)
}
if (rawArgs.includes('-v') || rawArgs.includes('--version')) {
  console.log(`flowx ${manifest.version}`)
  process.exit(0)
}
if (rawArgs[0] === 'plugin') {
  const [, mode, dir, ...options] = rawArgs
  if ((mode !== 'check' && mode !== 'test') || !dir || (options.length &&
      (mode !== 'test' || options[0] !== '--node' || !options[1] ||
        !(options.length === 2 || (options.length === 4 && options[2] === '--input'))))) fail(USAGE)
  let input: unknown
  try { input = JSON.parse(options[3] ?? 'null') } catch { fail('Invalid JSON for --input') }
  const result = await probePlugin(dir, mode, { node: options[1], input })
  console.log(JSON.stringify(result))
  process.exitCode = result.ok ? 0 : 1
} else {
  await start(rawArgs[0] === 'start' ? rawArgs.slice(1) : rawArgs)
}

async function start(args: string[]) {
  const managed = args[0] === '--managed'
  if (managed) args = args.slice(1)
  if (args.length > 1) fail(USAGE)

  let host
  let portFile: string | undefined
  try {
    const config = loadHostConfig(args[0], process.env.FLOWX_APP_DATA_DIR)
    const publish = await claimHost(config.dataDir, managed)
    if (!publish) return
    if (managed) {
      config.deviceLinkKey = process.env.FLOWX_DESKTOP_SERVER_KEY
      delete process.env.FLOWX_DESKTOP_SERVER_KEY
      const channels: Record<string, Socket> = {}
      for (const name of ['tapd', 'browser']) {
        const key = 'FLOWX_DESKTOP_' + name.toUpperCase() + '_FD'
        const fd = Number(process.env[key])
        delete process.env[key]
        if (!Number.isSafeInteger(fd) || fd < 3) continue
        const pipe = new Socket({ fd, readable: true, writable: true })
        pipe.on('error', () => pipe.destroy())
        pipe.unref()
        channels[name] = pipe
      }
      if (Object.keys(channels).length) config.desktop = Object.freeze(channels)
      portFile = join(config.dataDir, 'managed-port')
      const saved = existsSync(portFile) ? Number(readFileSync(portFile, 'utf8')) : 0
      config.pluginConfigs['flowx-server'] = {
        host: '127.0.0.1', port: 0, publicOrigin: '',
        preferredPort: Number.isInteger(saved) && saved >= 1024 && saved <= 65535 ? saved : undefined,
      }
    }
    host = await startHost(config)
    publish(host.url)
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('ENOENT') &&
      error.message.includes('flowx.config.json')
    ) {
      console.error(
        'No flowx.config.json was found here. Run "pnpm flowx" in the repository root, or pass a config path: "pnpm flowx start path/to/flowx.config.json".',
      )
    }
    fail(error instanceof Error ? error.stack ?? error.message : String(error))
  }

  if (portFile) {
    if (!host.url) {
      await host.stop()
      fail('Managed mode requires flowx-server')
    }
    writeFileSync(portFile, new URL(host.url).port)
    console.log(`FLOWX_READY ${host.url}`)
  } else if (host.url) {
    console.log(`flowx host is running. Open this URL in a browser:`)
    console.log(host.url)
  } else {
    console.log('flowx host is running, but no HTTP server plugin is enabled.')
  }
  if (!managed || process.env.FLOWX_DESKTOP_DEV === '1') {
    if (managed) console.log(`flowx dev: ${host.url}`)
    console.log(`config: ${host.config.configPath}`)
    console.log(`data:   ${host.config.dataDir}`)
    console.log('Press Ctrl+C to stop.')
  }

  let stopping = false
  const shutdown = (signal: string): void => {
    if (stopping) return
    stopping = true
    if (!managed) console.log(`\n${signal} received, stopping flowx...`)
    void host.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(error)
        process.exit(1)
      },
    )
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  if (managed) {
    process.stdin.once('end', () => shutdown('EOF'))
    process.stdin.resume()
  }
}
