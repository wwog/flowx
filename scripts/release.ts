import { readFileSync } from 'node:fs'
import manifest from '../package.json' with { type: 'json' }

export const repo = 'wwog/flowx'
export const marker = readFileSync(new URL('../releases/force-marker.txt', import.meta.url), 'utf8').trim()
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function releaseTitle(tag: string, notes: string) {
  const rc = notes.trimStart().split(/\r?\n/, 1)[0] === '## Flowx ' + tag.slice(1) + ' RC'
  return 'Flowx ' + tag + (rc ? ' RC' : '')
}

export function validateRelease(tag: string, version: string, notes: string) {
  if (!stable.test(tag) || tag !== 'v' + version) throw new Error('Tag must match package.json: v' + version)
  if (!notes.replaceAll(marker, '').trim()) throw new Error('Missing release notes')
  const directives = notes.split(/\r?\n/).filter(line => /flowx:force-update/i.test(line))
  if (directives.length > 1 || (directives.length && directives[0] !== marker)) {
    throw new Error('Use the exact marker from releases/force-marker.txt once on a separate line')
  }
}

export function updaterConfig(publicKey: string, identity?: string) {
  const header = Buffer.from(publicKey, 'base64').toString().split('\n', 1)[0]
  if (!header.startsWith('untrusted comment: minisign public key:')) {
    throw new Error('Set TAURI_UPDATER_PUBLIC_KEY to the content of the .pub file')
  }
  return {
    bundle: {
      createUpdaterArtifacts: true,
      ...(identity ? { macOS: { signingIdentity: identity } } : {}),
    },
    plugins: { updater: {
      pubkey: publicKey.trim(),
      requireSignedVersion: true,
      endpoints: ['https://github.com/' + repo + '/releases/latest/download/latest.json'],
    } },
  }
}

interface Release { tag_name: string, body: string | null, draft: boolean, prerelease: boolean }

function compare(a: string, b: string) {
  const left = a.slice(1).split('.').map(BigInt)
  const right = b.slice(1).split('.').map(BigInt)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return 0
}

export function releaseManifest(tag: string, notes: string, signature: string, history: Release[]) {
  const version = tag.slice(1)
  validateRelease(tag, version, notes)
  if (!signature.trim()) throw new Error('Missing updater signature')
  let minimum: string | undefined
  const isForced = (body: string | null) => body?.split(/\r?\n/).some(line => line.trim() === marker)
  for (const release of history) {
    const previous = release.tag_name
    if (release.draft || release.prerelease || !stable.test(previous)) continue
    if (compare(previous, tag) >= 0) throw new Error('Stable release must be newer than ' + previous)
    if (isForced(release.body) && (!minimum || compare(previous, minimum) > 0)) minimum = previous
  }
  if (isForced(notes)) minimum = tag
  return {
    version, notes, pub_date: new Date().toISOString(), minimumVersion: minimum?.slice(1),
    platforms: {
      'darwin-aarch64': {
        signature: signature.trim(),
        url: 'https://github.com/' + repo + '/releases/download/' + tag + '/Flowx.app.tar.gz',
      },
    },
  }
}

if (import.meta.main) {
  const [, , operation, tag = 'v' + manifest.version] = process.argv
  if (tag !== 'v' + manifest.version || !stable.test(tag)) throw new Error('Expected v' + manifest.version)
  const notes = readFileSync('releases/' + tag + '.md', 'utf8').trim()
  validateRelease(tag, manifest.version, notes)
  if (operation === 'title') {
    console.log(releaseTitle(tag, notes))
  } else if (operation === 'config') {
    const { TAURI_UPDATER_PUBLIC_KEY, APPLE_SIGNING_IDENTITY } = process.env
    console.log(JSON.stringify(updaterConfig(TAURI_UPDATER_PUBLIC_KEY || '', APPLE_SIGNING_IDENTITY)))
  } else if (operation === 'manifest') {
    const pages: Release[][] = JSON.parse(readFileSync(0, 'utf8'))
    const signature = readFileSync('dist/release/Flowx.app.tar.gz.sig', 'utf8')
    console.log(JSON.stringify(releaseManifest(tag, notes, signature, pages.flat()), null, 2))
  } else if (operation !== 'check') throw new Error('Expected check, title, config or manifest')
}
