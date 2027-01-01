import { execFile } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { blockedCommand } from '@flowx/sdk/commands'

// Even status and diff can launch fsmonitor, a clean filter or an external
// diff driver. Inspect effective keys only, with no shell or configuration
// values in the transcript. Never cache this across changes in the checkout.
const callbacks = '^(core\\.(fsmonitor|pager)|pager\\..*|filter\\..*\\.(clean|smudge|process)|diff\\.(external|.*\\.(command|textconv))|submodule\\..*)$'
function plainGit(cwd: string, signal?: AbortSignal) {
  if (process.env.GIT_EXTERNAL_DIFF || process.env.GIT_DIR || process.env.GIT_WORK_TREE ||
      process.env.GIT_PAGER && process.env.GIT_PAGER !== 'cat') return false
  return new Promise<boolean>(resolve => {
    execFile('/usr/bin/git', ['--no-pager', 'config', '--includes', '--name-only', '--get-regexp', callbacks],
      { cwd, timeout: 1500, maxBuffer: 8192, signal }, (error, stdout, stderr) => {
        // git config exits with 1 for no matches. Errors and timeouts need a human.
        resolve(error?.code === 1 && !error.killed && !stdout && !stderr)
      })
  })
}

// A command approval can run outside the provider's sandbox. Do not use an
// LLM, the command description, or a script name as evidence of what it does.
export async function routineCheck(root: string, cwd: string, command: string, signal?: AbortSignal) {
  if (!command || command.length > 1024 || !/^[a-zA-Z0-9_./ =-]+$/.test(command) || blockedCommand(command)) return false
  const parts = command.trim().split(/ +/)
  const program = parts.shift()
  const args = parts.join(' ')
  try {
    const base = realpathSync(root)
    const local = (path: string) => {
      const name = relative(base, path)
      return !isAbsolute(name) && !name.startsWith('..') && !/(?:^|\/)(?:\.|node_modules(?:\/|$)|credentials|secrets?\b|tokens?\b|id_(?:rsa|ed25519))|(?:\.pem|\.key|\.p12|\.pfx|\.env|\.sqlite)$/i.test(name)
    }
    if (!isAbsolute(cwd) || !local(realpathSync(cwd))) return false
    if (program === 'pwd') return !args
    if (program === 'git') {
      const subcommand = args.replace(/^--no-pager /, '')
      const known = /^(?:status(?: --short| --porcelain(?:=v1)?)?|ls-files|branch --show-current|rev-parse (?:HEAD|--show-toplevel))$/.test(subcommand) ||
        /^diff(?: --cached| --staged)?(?: --stat| --numstat| --name-status| --name-only| --check)$/.test(subcommand)
      return known && await plainGit(cwd, signal)
    }
    const list = program === 'ls' || program === '/bin/ls'
    if (list) {
      if (/^-[alh]+$/.test(parts[0])) parts.shift()
      if (!parts.length) return true
    } else if (program === 'rg') {
      if (process.env.RIPGREP_CONFIG_PATH) return false
      if (args === '--files') return true
      if (parts[0] === '-n') parts.shift()
      if (!/^[a-zA-Z0-9_]{1,80}$/.test(parts.shift() ?? '')) return false
    } else if (program === 'node' && !process.env.NODE_OPTIONS && parts[0] === '--check') parts.shift()
    else if (program === 'wc' && parts[0] === '-l') parts.shift()
    else if (program === 'head' || program === 'tail') {
      if (parts[0] === '-n' && /^[1-9]\d{0,2}$/.test(parts[1])) parts.splice(0, 2)
    } else if (!['cat', '/bin/cat', 'wc'].includes(program ?? '')) return false
    if (parts.length !== 1 || parts[0].startsWith('-') || parts[0].split('/').includes('..')) return false
    const file = resolve(cwd, parts[0])
    if (!local(file) || realpathSync(file) !== file) return false
    const stat = statSync(file)
    return list ? stat.isDirectory() : stat.isFile() && stat.size <= 2 * 1024 * 1024
  } catch { return false }
}
