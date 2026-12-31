import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export function welcome(ctx) {
  const seen = join(ctx.directory, 'welcome-seen')
  const pending = label => label === 'main' && !existsSync(seen)
  ctx.client('ui-welcome', pending)
  ctx.command('welcome_action', 'workbench', async ({ label }, { action }) => {
    if (!pending(label)) return new ArrayBuffer()
    if (action === 'seen') await writeFile(seen, '')
    if (action === 'video' && !ctx.blocked()) {
      const data = await readFile(join(ctx.root, 'flowx.mp4'))
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
    }
    return new ArrayBuffer()
  })
}
