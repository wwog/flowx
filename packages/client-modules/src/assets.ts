import { hash } from 'node:crypto'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { HttpResult, type FlowxRequest } from '@flowx/server'

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)
type Encoding = 'br' | 'gzip'

// Prefer identity on loopback. Paired browsers pay for transfer across a LAN
// or tunnel, so prefer Brotli then gzip at equal quality.
function encoding(header: string | undefined, paired: boolean) {
  if (!header) return 'identity'
  const weights = new Map<string, number>()
  for (const part of header.toLowerCase().split(',')) {
    const match = /^\s*([a-z*]+)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(part)
    if (match) weights.set(match[1]!, Number(match[2] ?? 1))
  }
  const wildcard = weights.get('*')
  const identity = weights.get('identity') ?? (wildcard === 0 ? 0 : 1)
  const br = weights.get('br') ?? wildcard ?? 0
  const gzip = weights.get('gzip') ?? wildcard ?? 0
  const best = Math.max(br, gzip)
  if (!best) return identity ? 'identity' : undefined
  if ((!paired && identity >= best) || (weights.has('identity') && identity > best)) return 'identity'
  return br >= gzip ? 'br' : 'gzip'
}

// Keep a bounded set of compressed representations across windows. Neither
// authorization nor revision checks can be satisfied by this cache.
const cache = new Map<string, Buffer>()
let size = 0
async function compress(source: string, format: Encoding, tag: string) {
  const cached = cache.get(tag)
  if (cached) return cached
  const data = await (format === 'br'
    ? brotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
    : gzipAsync(source))
  if (!cache.has(tag)) {
    size += data.length
    cache.set(tag, data)
    for (const [key, value] of cache) {
      if (size <= 8 * 1024 * 1024 && cache.size <= 128) break
      cache.delete(key)
      size -= value.length
    }
  }
  return data
}

export async function asset(source: string, request: FlowxRequest): Promise<HttpResult> {
  const accept = request.headers['accept-encoding']
  const format = encoding(Array.isArray(accept) ? accept.join(',') : accept, !!request.listener)
  if (!format) return new HttpResult(undefined, { status: 406, headers: { vary: 'Accept-Encoding' } })
  const etag = '"' + hash('sha256', source) + '-' + format + '"'
  const headers = {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    vary: 'Accept-Encoding',
    ...(format === 'identity' ? {} : { 'content-encoding': format }),
    etag,
  }
  const validator = request.headers['if-none-match']
  if (validator?.trim() === '*' || validator?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) {
    return new HttpResult(undefined, { status: 304, headers })
  }
  return new HttpResult(format === 'identity' ? source : await compress(source, format, etag), { headers })
}
