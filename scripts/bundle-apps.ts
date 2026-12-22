import { copyFileSync, cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseClients } from '../packages/apps/src/clients.ts'

// Run only on the release machine. The resulting folder replaces flowx-apps
// in the private distribution before workspace dependencies are installed.
export function bundleApps(destination: string, source: string) {
  const clients = parseClients(source)
  const root = new URL('../plugins/flowx-apps/', import.meta.url)
  mkdirSync(destination, { recursive: true, mode: 0o700 })
  writeFileSync(join(destination, 'oauth-clients.json'), JSON.stringify(clients), { mode: 0o600, flag: 'wx' })
  mkdirSync(join(destination, 'src'), { recursive: true })
  cpSync(new URL('client.modules/', root), join(destination, 'client.modules'), { recursive: true })
  for (const file of ['plugin.json', 'package.json', 'client.js', 'src/index.ts']) {
    copyFileSync(new URL(file, root), join(destination, file))
  }
}

if (import.meta.main) {
  const source = process.env.FLOWX_APPS_OAUTH_CLIENTS
  if (!source) throw new Error('Missing release secret FLOWX_APPS_OAUTH_CLIENTS')
  const destination = resolve('dist/plugins/flowx-apps')
  bundleApps(destination, source)
  console.log('Private Apps plugin created in ' + destination)
}
