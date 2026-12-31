import { spawn } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPluginManifest } from './loader.ts'
import { platformError } from './platforms.ts'

export type ProbeOptions = {
  node?: string
  input?: unknown
  config?: unknown
  signal?: AbortSignal
  timeoutMs?: number
}

export interface ProbeReport {
  ok: boolean
  phase: string
  plugin?: string
  error?: string
  nodes?: string[]
  services?: string[]
  routes?: string[]
  output?: unknown
  suspended?: unknown
}

export const pluginNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function validatePluginDirectory(dir: string) {
  const plugin = readPluginManifest(dir)
  if (!pluginNamePattern.test(plugin.name)) throw new Error('Invalid plugin name: ' + plugin.name)
  for (const field of ['entry', 'client'] as const) {
    const path = plugin[field]
    if (!path) continue
    const rel = relative(dir, path)
    if (!rel || isAbsolute(rel) || rel.split(sep)[0] === '..' || !existsSync(path) || !lstatSync(path).isFile()) {
      throw new Error(`plugin "${plugin.name}" ${field} must be an existing file inside the plugin folder`)
    }
  }
  return plugin
}

// A revision must not retain live links back to a development tree.
export function copyRevision(source: string, destination: string) {
  cpSync(source, destination, {
    recursive: true,
    filter(path) {
      if (path.split(sep).includes('.git')) return false
      const stat = lstatSync(path)
      if (!stat.isDirectory() && !stat.isFile()) throw new Error('Plugin must contain regular files: ' + path)
      return true
    },
  })
}

// The fourth pipe carries the result. Plugin stdout is never parsed as a report.
function runChild(args: string[], cwd: string, input: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32'
    const child = spawn(process.execPath, ['--max-old-space-size=192', ...args], {
      cwd, detached: group, stdio: ['pipe', 'ignore', 'pipe', 'pipe'],
      env: { ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: '1' }), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
    })
    let detail = ''
    let output = ''
    let failure: Error | undefined
    const kill = () => {
      if (!child.pid) return
      try {
        if (group) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { /* The process may already have exited. */ }
    }
    signal.addEventListener('abort', kill, { once: true })
    child.stdin!.on('error', () => {}).end(input)
    child.stderr!.setEncoding('utf8').on('data', chunk => {
      if (detail.length < 2048) detail += chunk.slice(0, 2048 - detail.length)
    })
    const pipe = child.stdio[3] as import('node:stream').Readable
    pipe.setEncoding('utf8').on('data', chunk => {
      if (failure) return
      output += chunk
      if (Buffer.byteLength(output) > 64 * 1024) {
        failure = new Error('Plugin test result exceeds 64 KiB')
        kill()
      }
    })
    child.once('error', error => { failure = error })
    child.once('exit', () => { if (group) kill() })
    child.once('close', (code, reason) => {
      signal.removeEventListener('abort', kill)
      if (signal.aborted) reject(signal.reason)
      else if (failure) reject(failure)
      else if (code !== 0) reject(new Error(detail || 'Plugin test exited: ' + (reason ?? code)))
      else resolve(output)
    })
  })
}

export async function probePlugin(dir: string, mode: 'check' | 'test', options: ProbeOptions = {}): Promise<ProbeReport> {
  let phase = 'manifest'
  let plugin: string | undefined
  let work: string | undefined
  try {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? 10000)
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline
    signal.throwIfAborted()
    const source = validatePluginDirectory(dir)
    plugin = source.name
    work = mkdtempSync(join(tmpdir(), 'flowx-probe-'))
    const copy = join(work, 'plugin')
    copyRevision(source.dir, copy)
    const candidate = validatePluginDirectory(copy)
    if (mode === 'test') {
      const error = platformError(candidate.platforms)
      if (error) throw new Error(error)
    }
    phase = 'syntax'
    if (candidate.entry) await runChild(['--check', candidate.entry], work, '', signal)
    if (candidate.client) {
      const checker = fileURLToPath(import.meta.resolve('@flowx/client-modules/check'))
      await runChild(['--experimental-vm-modules', '--no-warnings', checker, candidate.client], work, '', signal)
    }
    if (mode === 'check' || !candidate.entry) {
      if (options.node) throw new Error('Node tests require a host entry')
      return { ok: true, phase, plugin }
    }
    phase = 'test'
    const worker = fileURLToPath(new URL('./probe-child' + extname(import.meta.filename), import.meta.url))
    const raw = await runChild([worker], work, JSON.stringify({
      config: options.config ?? {}, node: options.node, input: options.input ?? null,
    }), signal)
    if (!raw) throw new Error('Plugin test terminated without a result')
    const report = JSON.parse(raw)
    if (typeof report?.ok !== 'boolean' || typeof report.phase !== 'string') throw new Error('Invalid plugin test result')
    return { ...report, plugin }
  } catch (error) {
    return { ok: false, phase, plugin, error: (error instanceof Error ? error.message : String(error)).slice(0, 2048) }
  } finally {
    if (work) {
      try { rmSync(work, { recursive: true, force: true }) }
      catch (error) { console.warn('Could not clean up test directory', error) }
    }
  }
}
