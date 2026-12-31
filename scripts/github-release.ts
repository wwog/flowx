import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { legacyArchive, legacyManifest, minimumVersion, releaseTitle, repo, type Release } from './release.ts'
import manifest from '../package.json' with { type: 'json' }

export const electronZip = 'Flowx-' + manifest.version + '-arm64.zip'
export const assets = [
  'Flowx-darwin-arm64.dmg', 'flowx-cli-darwin-arm64.tar.gz',
  electronZip, 'latest-mac.yml', legacyArchive, legacyArchive + '.sig', 'latest.json', 'SHA256SUMS',
]

export function digest(data: Uint8Array) {
  return createHash('sha256').update(data).digest('hex')
}

export function checksums(directory: string) {
  return Object.fromEntries(assets.map(name => {
    const path = join(directory, name)
    const file = lstatSync(path)
    if (!file.isFile() || !file.size) throw new Error('Invalid release file: ' + name)
    return [name, digest(readFileSync(path))]
  }))
}

interface Asset { name: string; digest: string; state: string }
interface Remote extends Release { id: number; name: string; target_commitish: string; assets: Asset[] }
export interface Candidate { tag: string; sha: string; notes: string; tagged?: boolean }
type Request = (path: string, method?: string, data?: object) => Promise<Response>

// Give each archive its own connection and upload deadline. A slow upload
// must not block other files or share the API's short response timeout.
function uploadAsset(url: string, headers: Record<string, string>, data: Buffer) {
  return new Promise<Response>((resolve, reject) => {
    const request = httpsRequest(url, {
      method: 'POST', agent: false, signal: AbortSignal.timeout(2_400_000),
      headers: { ...headers, 'content-length': data.length },
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => {
        if (response.statusCode !== 201) return reject(new Error('Asset upload HTTP ' + response.statusCode))
        resolve(new Response(Buffer.concat(chunks), { status: 201 }))
      })
    })
    request.on('error', reject)
    request.end(data)
  })
}

function gitCredential() {
  // Use the same HTTPS credential helper as Git. No token on the command line.
  const login = execFileSync('git', ['credential', 'fill'], {
    encoding: 'utf8', input: 'protocol=https\nhost=github.com\npath=' + repo + '.git\n\n',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return /^password=(.+)$/m.exec(login)?.[1]
}

export function github(token = gitCredential()): Request {
  if (!token) throw new Error('Missing GitHub HTTPS credential')
  return async (path, method = 'GET', data) => {
    const upload = Buffer.isBuffer(data)
    const host = upload ? 'uploads.github.com' : 'api.github.com'
    const url = 'https://' + host + '/repos/' + repo + path
    const headers = {
      authorization: 'Bearer ' + token, accept: 'application/vnd.github+json',
      'user-agent': 'flowx-local-release',
      'content-type': upload ? 'application/octet-stream' : 'application/json',
    }
    if (upload) return uploadAsset(url, headers, data)
    const res = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(45_000), headers,
      body: JSON.stringify(data),
    })
    if (!res.ok && !(res.status === 404 && path.startsWith('/git/ref/tags/'))) {
      throw new Error(method + ' ' + path + ' HTTP ' + res.status)
    }
    return res
  }
}

export async function history(request: Request) {
  const releases: Remote[] = []
  for (let page = 1; ; page++) {
    const batch: Remote[] = await (await request('/releases?per_page=100&page=' + page)).json()
    releases.push(...batch)
    if (batch.length < 100) return releases
  }
}

function match(release: Remote, candidate: Candidate, draft: boolean) {
  const { tag, notes, sha } = candidate
  if (release.draft !== draft || release.prerelease || release.tag_name !== tag ||
      release.name !== releaseTitle(tag, notes) || release.body?.trim() !== notes ||
      (draft && release.target_commitish !== sha)) throw new Error('Unexpected GitHub release: ' + tag)
}

export async function preflight(request: Request, candidate: Candidate) {
  const { tag, sha, notes } = candidate
  const main = await (await request('/commits/main')).json()
  if (main.sha !== sha) throw new Error('HEAD must match ' + repo + ':main')
  const ref = await request('/git/ref/tags/' + tag)
  if (candidate.tagged) {
    // Only the explicitly dispatched CI path accepts an existing lightweight tag.
    const object = ref.ok && (await ref.json()).object
    if (object?.type !== 'commit' || object.sha !== sha) throw new Error('Release tag must point to HEAD: ' + tag)
  } else if (ref.status !== 404) throw new Error('Remote tag already exists: ' + tag)
  const releases = await history(request)
  const minimum = minimumVersion(tag, notes, releases)
  const drafts = releases.filter(r => r.tag_name === tag)
  if (drafts.length > 1) throw new Error('Multiple drafts for ' + tag)
  if (drafts.length) match(drafts[0], candidate, true)
  return { releases, minimum, draft: drafts[0] as Remote | undefined }
}

function inspect(files: Asset[], hashes: Record<string, string>) {
  const missing = new Set(assets)
  for (const file of files) {
    if (!missing.delete(file.name) || file.state !== 'uploaded' || file.digest !== 'sha256:' + hashes[file.name]) {
      throw new Error('Unexpected or mismatched release asset: ' + file.name)
    }
  }
  return missing
}

export async function verifyLatest(request: Request, candidate: Candidate, hashes: Record<string, string>) {
  const release: Remote = await (await request('/releases/latest')).json()
  match(release, candidate, false)
  if (inspect(release.assets, hashes).size) throw new Error('Incomplete Latest release')
  const commit = await (await request('/commits/' + candidate.tag)).json()
  if (commit.sha !== candidate.sha) throw new Error('Published commit mismatch')
}

// A failed upload leaves a draft. Only reuse a draft with identical metadata and bytes.
export async function publish(request: Request, candidate: Candidate, directory: string, hashes: Record<string, string>) {
  const { tag, sha, notes } = candidate
  const manifest = JSON.parse(readFileSync(join(directory, 'latest-mac.yml'), 'utf8'))
  const legacy = JSON.parse(readFileSync(join(directory, 'latest.json'), 'utf8'))
  const signature = readFileSync(join(directory, legacyArchive + '.sig'), 'utf8')
  if (!isDeepStrictEqual(legacy, legacyManifest(manifest, signature))) throw Error('Update manifests disagree')
  const { minimum, draft } = await preflight(request, candidate)
  if (manifest.minimumVersion !== minimum || manifest.version !== tag.slice(1) || manifest.releaseNotes !== notes) {
    throw new Error('Release manifest no longer matches version, history or notes')
  }
  const target = { tag_name: tag, target_commitish: sha, prerelease: false }
  const pending: Remote = draft ?? await (await request('/releases', 'POST', {
    ...target, draft: true, name: releaseTitle(tag, notes), body: notes,
  })).json()
  match(pending, candidate, true)
  const missing = [...inspect(pending.assets, hashes)]
  while (missing.length) {
    const batch = missing.splice(0, 6).map(name => {
      const data = readFileSync(join(directory, name))
      if (digest(data) !== hashes[name]) throw new Error('Changed during upload: ' + name)
      return { name, data }
    })
    // Wait for all in-flight uploads before allowing a retry of this draft.
    const results = await Promise.allSettled(batch.map(async ({ name, data }) => {
      console.log('Uploading ' + name)
      const file: Asset = await (await request('/releases/' + pending.id + '/assets?name=' + name, 'POST', data)).json()
      if (file.name !== name) throw new Error('Upload mismatch: ' + name)
      inspect([file], hashes)
      console.log('Verified upload ' + name)
    }))
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
  const current = await preflight(request, candidate)
  if (current.minimum !== minimum || current.draft?.id !== pending.id || inspect(current.draft.assets, hashes).size) {
    throw new Error('Draft or release history changed during upload')
  }
  await request('/releases/' + pending.id, 'PATCH', { ...target, draft: false, make_latest: 'true' })
  await verifyLatest(request, candidate, hashes)
}
