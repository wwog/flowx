import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from './helpers.ts'
import { assets, checksums, digest, history, publish } from '../scripts/github-release.ts'
import test from 'node:test'
import { marker, releaseManifest, releaseTitle, repo, updaterConfig, validateRelease } from '../scripts/release.ts'

const script = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('local releases never push tags or dispatch a GitHub runner', () => {
  assert.match(script('.github/workflows/ci.yml'), /push:\s+branches: \[main\]/)
  const local = script('scripts/release-local.ts')
  assert.doesNotMatch(local + script('scripts/github-release.ts'), /git (tag|push)|'git', '(tag|push)'|actions\/workflows/)
  assert.ok(local.indexOf('notarize(stage)') < local.indexOf("'signer', 'sign'"))
  assert.match(local, /'--app-version', version/)
  assert.match(local, /scripts\/verify-macos.sh/)
  const sign = script('scripts/sign-macos-cli.sh')
  assert.match(sign, /trap cleanup EXIT/)
  assert.match(sign, /security delete-keychain "\$keychain"/)
  assert.doesNotMatch(sign, /list-keychains/)
  assert.match(sign, /sign --entitlements "\$plist" "\$binary"[\s\S]+?process.arch[\s\S]+?sign "\$app"/)
  assert.ok(sign.includes('if [[ "$arch" == x64 ]]; then plist=scripts/node-x64.entitlements.plist; fi'))
})

test('CI releases require an explicit dispatch on a tag and verify the stapled packages before publication', () => {
  const workflow = script('.github/workflows/release.yml')
  assert.match(workflow, /on:\s+workflow_dispatch:\s+permissions:/)
  assert.match(workflow, /github.ref_type == 'tag'/)
  assert.match(workflow, /environment: release/)
  assert.doesNotMatch(workflow, /continue-on-error|adhoc|push:|pull_request:/)
  const steps = ['release-ci.ts check', 'pnpm test', 'cargo test', 'scripts/build-macos.sh',
    'secrets.APPLE_CERTIFICATE', 'scripts/sign-macos-cli.sh', 'release-ci.ts notarize', 'release-ci.ts bundle',
    'secrets.TAURI_SIGNING_PRIVATE_KEY', 'release-ci.ts sign', 'release-ci.ts verify', 'release-ci.ts publish']
  let last = -1
  for (const step of steps) {
    const index = workflow.indexOf(step)
    assert.ok(index > last, step)
    last = index
  }
})

test('only Intel Node gets executable memory for V8', () => {
  const keys = (suffix: string) => {
    const plist = readFileSync(new URL(`../scripts/node${suffix}.entitlements.plist`, import.meta.url), 'utf8')
    return Array.from(plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g), match => match[1])
  }
  const jit = 'com.apple.security.cs.allow-jit'
  assert.deepEqual(keys(''), [jit])
  assert.deepEqual(keys('-x64'), [jit, 'com.apple.security.cs.allow-unsigned-executable-memory'])
})

test('README download links match the local release allowlist', () => {
  const readme = script('README.md')
  assert.equal(new Set(assets).size, 10)
  const downloads = assets.filter(file => file.startsWith('flowx-cli') || file.endsWith('.dmg'))
  assert.equal(downloads.length, 4)
  for (const file of downloads) assert.ok(readme.includes('https://github.com/' + repo + '/releases/latest/download/' + file))
})

const signatures = { arm64: 'abc\n', x64: 'xyz\n' }

function release(tag_name: string, body: string | null = null) {
  return { tag_name, body, draft: false, prerelease: false }
}

test('RC labels the release but participates in the same numeric update sequence', () => {
  const notes = '## Flowx 0.1.0 RC\r\n\r\n首次发布'
  assert.equal(releaseTitle('v0.1.0', notes), 'Flowx v0.1.0 RC')
  assert.equal(releaseTitle('v0.1.1', '## Flowx 0.1.1\n修复 RC 问题'), 'Flowx v0.1.1')
  const first = releaseManifest('v0.1.0', notes, signatures, [])
  assert.equal(first.version, '0.1.0')
  assert.equal(first.minimumVersion, undefined)
  const history = [release('v0.1.0', notes)]
  const next = releaseManifest('v0.1.1', '修复', signatures, history)
  assert.equal(next.version, '0.1.1')
  assert.equal(next.minimumVersion, undefined)
  assert.throws(() => releaseManifest('v0.1.0', '重发', signatures, history), /newer/)
})

test('stable releases require a matching tag, notes and a standalone hidden marker', () => {
  assert.match(marker, /^<!-- flowx:force-update:v1:[a-f0-9]+ -->$/)
  for (const tag of ['v0.1.2', '1.2.3', 'v01.2.3', 'v1.2.3-beta', 'v1.2.3+dev']) {
    assert.throws(() => validateRelease(tag, '1.2.3', 'Notes'))
  }
  for (const notes of ['', marker, 'Notes ' + marker, 'Notes\n' + marker + '\n' + marker, 'Notes\n<!-- flowx:force-update -->']) {
    assert.throws(() => validateRelease('v1.2.3', '1.2.3', notes))
  }
  const notes = '新功能\r\n\r\n' + marker
  const update = releaseManifest('v1.2.3', notes, signatures, [])
  assert.equal(update.version, '1.2.3')
  assert.equal(update.minimumVersion, '1.2.3')
  assert.equal(update.notes, notes)
  assert.deepEqual(update.platforms['darwin-aarch64'], {
    signature: 'abc', url: 'https://github.com/wwog/flowx/releases/download/v1.2.3/Flowx.app.tar.gz',
  })
  assert.deepEqual(update.platforms['darwin-x86_64'], {
    signature: 'xyz', url: 'https://github.com/wwog/flowx/releases/download/v1.2.3/Flowx-x64.app.tar.gz',
  })
})

test('updates preserve the highest mandatory stable version; drafts and prereleases are ignored', () => {
  const history = [
    release('v1.10.0', marker), release('v1.9.0', marker), release('v1.11.0'),
    { ...release('v3.0.0', marker), draft: true },
    { ...release('v4.0.0', marker), prerelease: true },
    release('v1.12.0-rc.1', marker),
  ]
  const update = (tag: string) => releaseManifest(tag, '修复', signatures, history)
  assert.equal(update('v1.12.0').minimumVersion, '1.10.0')
  assert.throws(() => update('v1.9.1'), /newer/)
  assert.throws(() => update('v1.11.0'), /newer/)
  assert.equal(releaseManifest('v1.0.0', '普通更新', signatures, []).minimumVersion, undefined)
  for (const invalid of [{ arm64: '', x64: 'b' }, { arm64: 'a', x64: ' ' }, { arm64: 'a', x64: 'a\n' }]) {
    assert.throws(() => releaseManifest('v1.0.0', '普通更新', invalid, []), /signature/)
  }
})

test('release builds require a public key, signed versions and the stable feed', () => {
  assert.throws(() => updaterConfig(''), /TAURI_UPDATER_PUBLIC_KEY/)
  const secret = Buffer.from('untrusted comment: minisign encrypted secret key').toString('base64')
  assert.throws(() => updaterConfig(secret), /TAURI_UPDATER_PUBLIC_KEY/)
  const key = Buffer.from('untrusted comment: minisign public key: test\npublic-key-data').toString('base64')
  const config = updaterConfig(key)
  assert.equal(config.plugins.updater.pubkey, key)
  assert.equal(config.plugins.updater.requireSignedVersion, true)
  assert.equal(config.bundle.createUpdaterArtifacts, false)
  assert.deepEqual(config.plugins.updater.endpoints, ['https://github.com/wwog/flowx/releases/latest/download/latest.json'])
})

test('release history paginates through older mandatory releases', async () => {
  const all = await history(async path => Response.json(path.endsWith('page=1')
    ? Array(100).fill(release('v1.0.1')) : [release('v1.0.0', marker)]))
  assert.equal(all.length, 101)
  assert.equal(releaseManifest('v1.1.0', 'notes', signatures, all).minimumVersion, '1.0.0')
})

function fakeGitHub(tagged = false) {
  const candidate = { tag: 'v1.2.3', sha: 'a'.repeat(40), notes: '## Flowx 1.2.3 RC', tagged }
  const dir = makeTempDir()
  for (const name of assets) writeFileSync(join(dir, name), name)
  writeFileSync(join(dir, 'private.p12'), 'must never be uploaded')
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(releaseManifest(candidate.tag, candidate.notes, signatures, [])))
  const remote = {
    head: candidate.sha, tagExists: false, tagSha: candidate.sha, failures: 0, creates: 0, published: false,
    uploaded: [] as { name: string; digest: string; state: string }[],
  }
  let draft: Record<string, unknown> | undefined
  async function request(path: string, method = 'GET', body?: object) {
    if (method === 'GET') {
      if (path === '/commits/main') return Response.json({ sha: remote.head })
      if (path === '/git/ref/tags/v1.2.3') return remote.tagExists
        ? Response.json({ object: { type: 'commit', sha: remote.tagSha } }) : new Response(null, { status: 404 })
      if (path.startsWith('/releases?')) return Response.json(draft ? [draft] : [])
      if (path === '/releases/latest') return Response.json(draft)
      if (path === '/commits/v1.2.3') return Response.json({ sha: candidate.sha })
    }
    if (path === '/releases' && method === 'POST') {
      assert.deepEqual(body, { tag_name: candidate.tag, target_commitish: candidate.sha, name: 'Flowx v1.2.3 RC',
        body: candidate.notes, draft: true, prerelease: false })
      remote.creates++
      draft = { ...body, assets: remote.uploaded, id: 32 }
      return Response.json(draft)
    }
    if (path.startsWith('/releases/32/assets?name=') && method === 'POST') {
      assert.ok(Buffer.isBuffer(body))
      if (remote.failures && remote.uploaded.length === 2) {
        remote.failures--
        throw new Error('upload interrupted')
      }
      const file = { name: path.split('=')[1], state: 'uploaded', digest: 'sha256:' + digest(body) }
      remote.uploaded.push(file)
      return Response.json(file)
    }
    if (path === '/releases/32' && method === 'PATCH') {
      assert.deepEqual(remote.uploaded.map(file => file.name).sort(), [...assets].sort())
      assert.deepEqual(body, { tag_name: candidate.tag, target_commitish: candidate.sha,
        draft: false, prerelease: false, make_latest: 'true' })
      remote.published = true
      draft = { ...draft, ...body }
      return Response.json(draft)
    }
    throw Error('Unexpected request ' + method + ' ' + path)
  }
  const hashes = checksums(dir)
  return { remote, dir, run: () => publish(request, candidate, dir, hashes) }
}

test('CI requires the tag and main to resolve to the tested commit and never republishes a release', async () => {
  const { remote, run } = fakeGitHub(true)
  await assert.rejects(run(), /tag must point/)
  remote.tagExists = true
  remote.tagSha = 'b'.repeat(40)
  await assert.rejects(run(), /tag must point/)
  assert.equal(remote.creates, 0)
  remote.tagSha = remote.head
  await run()
  assert.equal(remote.published, true)
  await assert.rejects(run(), /newer/)
  assert.equal(remote.creates, 1)
})

test('publication stops when local bytes change after verification', async () => {
  const { remote, dir, run } = fakeGitHub()
  writeFileSync(join(dir, assets[0]), 'changed')
  await assert.rejects(run(), /Changed during upload/)
  assert.equal(remote.uploaded.length, 0)
  assert.equal(remote.published, false)
})

test('a failed upload stays private and resumes the exact draft before publishing Latest', async () => {
  const { remote, run } = fakeGitHub()
  remote.failures = 1
  await assert.rejects(run(), /interrupted/)
  assert.equal(remote.published, false)
  assert.deepEqual(remote.uploaded.map(file => file.name), assets.slice(0, 6).filter((_, index) => index !== 2))
  await run()
  assert.equal(remote.published, true)
  assert.equal(remote.creates, 1)
  await assert.rejects(run(), /newer/)
})

test('publication refuses existing tags, mismatched commits and conflicting draft assets', async () => {
  const { remote, run } = fakeGitHub()
  const original = remote.head
  remote.head = 'b'.repeat(40)
  await assert.rejects(run(), /HEAD/)
  remote.head = original
  remote.tagExists = true
  await assert.rejects(run(), /tag already exists/)
  assert.equal(remote.creates, 0)
  remote.tagExists = false
  remote.failures = 1
  await assert.rejects(run(), /interrupted/)
  remote.uploaded[0].digest = 'sha256:wrong'
  await assert.rejects(run(), /mismatched/)
  assert.equal(remote.published, false)
  assert.equal(remote.uploaded.length, 5)
})
