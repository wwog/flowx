import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { once } from 'node:events'

export async function measureColdStart(electron, dir, workspace) {
  const samples = []
  for (let i = 0; i < 5; i++) {
    // Give Chromium helper processes time to exit before starting a fresh profile.
    if (i) await wait(750)
    const folder = mkdtempSync(join(tmpdir(), 'flowx-cold-'))
    try {
      const env = { ...process.env, FLOWX_WORKSPACE: workspace, FLOWX_APP_DATA_DIR: folder }
      let duration
      const start = performance.now()
      const child = spawn(electron, [dir], { env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 27000, killSignal: 'SIGKILL' })
      createInterface({ input: child.stdout }).on('line', line => {
        if (line === 'FLOWX_WINDOW_READY') {
          duration = performance.now() - start
          console.error('Electron ready', duration)
        }
      })
      const [code, signal] = await once(child, 'close')
      if (code !== 0 || !duration) throw Error('Electron did not show a ready workbench, exit ' + (code ?? signal))
      samples.push(duration)
    } finally { rmSync(folder, { recursive: true, force: true }) }
  }
  return samples
}
