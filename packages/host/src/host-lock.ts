import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Hold an OS-backed lock for the lifetime of the CLI, without taking a
// transaction on flowx.db. Process death also releases the lock.
export async function claimHost(dataDir: string, managed: boolean) {
  mkdirSync(dataDir, { recursive: true })
  const lock = new DatabaseSync(join(dataDir, 'runtime.lock'))
  const file = join(dataDir, 'active-host.json')
  const deadline = Date.now() + 20000
  for (;;) {
    try {
      lock.exec('BEGIN EXCLUSIVE')
      break
    } catch (error) {
      if (!(error instanceof Error && 'errcode' in error && error.errcode === 5)) throw error
    }
    let owner
    try {
      owner = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // The owner publishes its address only after startup completes.
    }
    if (owner && alive(owner.pid)) {
      lock.close()
      if (typeof owner.url !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(owner.url) ||
          Number(owner.url.split(':').at(-1)) > 65535) {
        throw new Error('Data directory already in use without a shareable loopback URL: ' + dataDir)
      }
      if (managed) {
        console.log('FLOWX_READY ' + owner.url)
        const timer = setInterval(() => { if (!alive(owner.pid)) process.exit(0) }, 1000)
        process.stdin.once('end', () => clearInterval(timer))
        process.stdin.resume()
      } else {
        console.log('flowx host is already running. Open this URL in a browser:\n' + owner.url)
      }
      return
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for host in ' + dataDir)
    await delay(100)
  }

  rmSync(file, { force: true })
  process.once('exit', () => {
    rmSync(file, { force: true })
    lock.close()
  })
  return (url: string | undefined) => {
    writeFileSync(file + '.tmp', JSON.stringify({ pid: process.pid, url }))
    renameSync(file + '.tmp', file)
  }
}
