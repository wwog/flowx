import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import manifest from '../package.json' with { type: 'json' }
import { checksums, github, preflight, publish } from './github-release.ts'
import { bundleApps, notarize, signUpdates, verify, verifyPublic, writeManifest } from './release-local.ts'
import { repo, updaterConfig, validateRelease } from './release.ts'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('Missing ' + name)
  return value
}

const sha = required('GITHUB_SHA')
const tag = 'v' + manifest.version
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== repo ||
    process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== 'refs/tags/' + tag ||
    execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha) {
  throw new Error('Dispatch the release on the matching version tag in ' + repo)
}
const notes = readFileSync('releases/' + tag + '.md', 'utf8').trim()
validateRelease(tag, manifest.version, notes)
const candidate = { tag, notes, sha, tagged: true }
const stage = join(required('RUNNER_TEMP'), 'flowx-release')
const out = join(stage, 'output')
const config = join(stage, 'release.json')
const history = join(stage, 'history.json')
const receipt = join(stage, 'verified.json')

// Each invocation runs in a separate Actions step. Tests and packaging never inherit signing credentials.
switch (process.argv[2]) {
  case 'check': {
    const { releases, draft } = await preflight(github(required('GH_TOKEN')), candidate)
    if (draft) throw new Error('Existing draft for ' + tag)
    mkdirSync(stage)
    writeFileSync(config, JSON.stringify(updaterConfig(required('TAURI_UPDATER_PUBLIC_KEY'))))
    writeFileSync(history, JSON.stringify(releases.map(({ tag_name, body, draft, prerelease }) =>
      ({ tag_name, body, draft, prerelease }))))
    break
  }
  case 'notarize':
    notarize(stage, ['-p', 'Flowx-Notary', '--keychain', join(stage, 'notary.keychain-db')])
    break
  case 'bundle':
    bundleApps(stage)
    break
  case 'sign':
    signUpdates(out, { TAURI_SIGNING_PRIVATE_KEY: required('TAURI_SIGNING_PRIVATE_KEY'),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: required('TAURI_SIGNING_PRIVATE_KEY_PASSWORD') })
    break
  case 'verify':
    writeManifest(out, notes, JSON.parse(readFileSync(history, 'utf8')))
    verify(config, out)
    writeFileSync(receipt, JSON.stringify(checksums(out)))
    break
  case 'publish': {
    const hashes = checksums(out)
    if (!isDeepStrictEqual(hashes, JSON.parse(readFileSync(receipt, 'utf8')))) throw new Error('Verified artifacts changed')
    await publish(github(required('GH_TOKEN')), candidate, out, hashes)
    await verifyPublic(hashes, out)
    break
  }
  default: throw new Error('Unknown release step')
}
