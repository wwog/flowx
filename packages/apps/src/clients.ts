import { readFileSync } from 'node:fs'

export interface OAuthClient {
  clientId: string
  clientSecret: string
}

export interface DistributedClient extends OAuthClient {
  plugin: string
  id: string
  issuer?: string
}

// Never forward JSON parser errors: their messages may contain part of a secret.
export function parseClients(source: string): DistributedClient[] {
  const invalid = () => new Error('Invalid flowx-apps OAuth client bundle')
  let records: unknown
  try {
    records = JSON.parse(source)
  } catch {
    throw invalid()
  }
  if (!Array.isArray(records) || !records.length) throw invalid()
  const seen = new Set<string>()
  return records.map(record => {
    const { plugin, id, issuer, clientId, clientSecret } = record ?? {}
    if (![plugin, id, clientId, clientSecret].every(value =>
      typeof value === 'string' && value && value === value.trim() && !/[\r\n]/.test(value))) throw invalid()
    if (issuer !== undefined && (typeof issuer !== 'string' || URL.parse(issuer)?.protocol !== 'https:')) throw invalid()
    const key = JSON.stringify([plugin, id, issuer])
    if (seen.has(key)) throw invalid()
    seen.add(key)
    return { plugin, id, issuer, clientId, clientSecret }
  })
}

export function readClients(file: URL): DistributedClient[] {
  try {
    return parseClients(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
