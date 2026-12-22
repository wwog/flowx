#!/usr/bin/env node
import { loadHostConfig, startHost } from './index.ts'
import { probePlugin } from './plugin-check.ts'

const USAGE = `flowx — workflows, nodes and a journal in one host

Usage:
  flowx [start] [path/to/flowx.config.json]
  flowx plugin check <directory>
  flowx plugin test <directory> [--node <name> [--input <json>]]

Only test trusted plugins. Test executes host code in a temporary process
with filesystem and network access. Check validates entries without running them.

Options:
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
  console.log('flowx 0.1.0')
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
  if (args.length > 1) fail(USAGE)

  let host
  try {
    host = await startHost(loadHostConfig(args[0], process.env.FLOWX_APP_DATA_DIR))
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

  if (host.url) {
    console.log(`flowx host is running. Open this URL in a browser:`)
    console.log(host.url)
  } else {
    console.log('flowx host is running, but no HTTP server plugin is enabled.')
  }
  console.log(`config: ${host.config.configPath}`)
  console.log(`data:   ${host.config.dataDir}`)
  console.log('Press Ctrl+C to stop.')

  let stopping = false
  const shutdown = (signal: string): void => {
    if (stopping) return
    stopping = true
    console.log(`\n${signal} received, stopping flowx...`)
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
}
