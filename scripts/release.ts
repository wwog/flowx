import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import manifest from '../package.json' with { type: 'json' }

export const repo = 'wwog/flowx'
export const legacyArchive = 'Flowx.app.tar.gz'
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

export interface Release { tag_name: string, body: string | null, draft: boolean, prerelease: boolean }

function compare(a: string, b: string) {
  const left = a.slice(1).split('.').map(BigInt)
  const right = b.slice(1).split('.').map(BigInt)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return 0
}

export function minimumVersion(tag: string, notes: string, history: Release[]) {
  let minimum: string | undefined
  const isForced = (body: string | null) => body?.split(/\r?\n/).some(line => line.trim() === marker)
  for (const release of history) {
    const previous = release.tag_name
    if (release.draft || release.prerelease || !stable.test(previous)) continue
    if (compare(previous, tag) >= 0) throw new Error('Stable release must be newer than ' + previous)
    if (isForced(release.body) && (!minimum || compare(previous, minimum) > 0)) minimum = previous
  }
  if (isForced(notes)) minimum = tag
  return minimum?.slice(1)
}

export function electronFeed(version: string, zip: Buffer, releaseDate = new Date().toISOString()) {
  if (!stable.test('v' + version) || !zip.length || !Number.isFinite(Date.parse(releaseDate))) throw Error('Invalid Electron update')
  const path = 'Flowx-' + version + '-arm64.zip'
  const sha512 = createHash('sha512').update(zip).digest('base64')
  return { version, files: [{ url: path, sha512, size: zip.length }], path, sha512, releaseDate }
}

export function releaseManifest(tag: string, notes: string, history: Release[], zip: Buffer) {
  const version = tag.slice(1)
  validateRelease(tag, version, notes)
  return { ...electronFeed(version, zip), releaseNotes: notes, minimumVersion: minimumVersion(tag, notes, history) }
}

// Both clients must see the same version, notes, date and mandatory floor.
export function legacyManifest(feed: ReturnType<typeof releaseManifest>, signature: string) {
  const { version, releaseNotes: notes, releaseDate: pub_date, minimumVersion } = feed
  if (!signature.trim()) throw Error('Missing 0.1.20 update signature')
  return {
    version, notes, pub_date, ...(minimumVersion ? { minimumVersion } : {}),
    platforms: {
      'darwin-aarch64': {
        signature: signature.trim(),
        url: 'https://github.com/' + repo + '/releases/download/v' + version + '/' + legacyArchive,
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
  } else if (operation !== 'check') throw new Error('Expected check or title')
}
