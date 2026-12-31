import { execFileSync } from 'node:child_process'
import { accessSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import manifest from '../package.json' with { type: 'json' }
import { assets, checksums, electronZip, github, preflight, publish, verifyLatest } from './github-release.ts'
import { checkLegacySigner, signLegacyArchive, verifyLegacyArchive } from './legacy-update.ts'
import { electronFeed, legacyArchive, legacyManifest, releaseManifest, repo, validateRelease, type Release } from './release.ts'

const version = manifest.version
const tag = 'v' + version
const credentials = ['-p', 'Flowx-Notary', '--keychain', join(homedir(), 'Library/Keychains/login.keychain-db')]
const root = resolve(import.meta.dirname, '..')
const directory = join(root, 'dist/release', tag)
const receipt = directory + '.verified.json'
const read = (path: string) => readFileSync(path, 'utf8').trim()
const write = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
const output = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: 'utf8' }).trim()
const run = (file: string, ...args: string[]) => execFileSync(file, args, { stdio: 'inherit' })

function clean(sha: string) {
  if (output('git', 'rev-parse', 'HEAD') !== sha || output('git', 'status', '--porcelain')) {
    throw new Error('Release requires a clean working tree at ' + sha)
  }
}

function checkMac() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Use Apple Silicon with arm64 Node')
  checkLegacySigner()
  accessSync('signing-local/Flowx.p12')
  output('git', 'check-ignore', 'signing-local/Flowx.p12')
  output('security', 'find-generic-password', '-s', 'Flowx-Developer-ID-P12')
  output('uv', '--version')
  output('xcrun', 'notarytool', 'history', ...credentials, '-f', 'json')
}

export function notarize(stage: string, profile = credentials) {
  const dir = join(stage, 'arm64')
  const { id } = JSON.parse(output('xcrun', 'notarytool', 'submit', join(dir, 'Flowx.zip'),
    ...profile, '--no-wait', '-f', 'json'))
  if (!id) throw new Error('Missing Apple submission ID')
  console.log('arm64', id)
  const { status } = JSON.parse(output('xcrun', 'notarytool', 'wait', id, ...profile, '--timeout', '30m', '-f', 'json'))
  if (status !== 'Accepted') throw new Error('Apple notarization: ' + id + ' ' + status)
  const app = join(dir, 'Flowx.app')
  run('xcrun', 'stapler', 'staple', app)
  run('xcrun', 'stapler', 'validate', app)
  run('spctl', '--assess', '--type', 'execute', app)
}

async function packageApps(stage: string, notes: string, releases: Release[]) {
  const python = join(stage, 'venv/bin/python')
  run('uv', 'venv', '--no-project', join(stage, 'venv'))
  run('uv', 'pip', 'install', '--python', python, '--only-binary', ':all:', '--require-hashes', '-r', 'scripts/dmg/requirements.txt')
  run('bash', 'scripts/build-macos.sh', stage)
  run('bash', 'scripts/sign-macos-cli.sh', stage)
  notarize(stage)
  bundleApps(stage)
  const out = join(stage, 'output')
  await signLegacyArchive(out, version)
  writeManifest(out, notes, releases)
}

export function bundleApps(stage: string) {
  const out = join(stage, 'output')
  const python = join(stage, 'venv/bin/python')
  const dir = join(stage, 'arm64')
  const app = join(dir, 'Flowx.app')
  execFileSync('tar', ['-czf', join(out, legacyArchive), '-C', dir, 'Flowx.app'],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  run('ditto', '-c', '-k', '--keepParent', app, join(out, electronZip))
  run(python, 'scripts/dmg/build.py', app, join(out, 'Flowx-darwin-arm64.dmg'))
}

export function writeManifest(out: string, notes: string, releases: Release[]) {
  const feed = releaseManifest(tag, notes, releases, readFileSync(join(out, electronZip)))
  write(join(out, 'latest-mac.yml'), feed)
  write(join(out, 'latest.json'), legacyManifest(feed, read(join(out, legacyArchive + '.sig'))))
  const names = assets.filter(name => name !== 'SHA256SUMS')
  writeFileSync(join(out, 'SHA256SUMS'), execFileSync('shasum', ['-a', '256', ...names], { cwd: out }))
}

export function verify(out: string) {
  execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: out, stdio: 'inherit' })
  const feed = JSON.parse(read(join(out, 'latest-mac.yml')))
  const { releaseNotes, minimumVersion, ...archive } = feed
  validateRelease(tag, version, releaseNotes)
  if ((minimumVersion !== undefined && typeof minimumVersion !== 'string') ||
      !isDeepStrictEqual(archive, electronFeed(version, readFileSync(join(out, electronZip)), feed.releaseDate))) {
    throw new Error('Electron manifest and archive mismatch')
  }
  const signature = verifyLegacyArchive(out, version)
  if (!isDeepStrictEqual(JSON.parse(read(join(out, 'latest.json'))), legacyManifest(feed, signature))) {
    throw Error('0.1.20 update manifest does not match the signed package and Electron feed')
  }
  run('bash', 'scripts/verify-macos.sh', out)
}

export async function verifyPublic(hashes: Record<string, string>, out = directory) {
  for (const name of ['latest-mac.yml', 'latest.json', 'SHA256SUMS']) {
    const bytes = execFileSync('curl', ['-fsSL', '--retry', '3', 'https://github.com/' + repo + '/releases/latest/download/' + name])
    if (!bytes.equals(readFileSync(join(out, name)))) throw new Error('Public download mismatch: ' + name)
  }
  console.log('Verified ' + Object.keys(hashes).length + ' assets at https://github.com/' + repo + '/releases/tag/' + tag)
}

async function main() {
  const args = process.argv.slice(2)
  const mode = args[0] ?? 'publish'
  if (args.length > 1 || !['publish', '--check', '--build-only', '--resume', '--verify'].includes(mode)) {
    throw new Error('Usage: pnpm release:local [--check | --build-only | --resume | --verify]')
  }
  process.chdir(root)
  const notes = read('releases/' + tag + '.md')
  validateRelease(tag, version, notes)
  const sha = output('git', 'rev-parse', 'HEAD')
  const candidate = { tag, notes, sha }
  const request = github()
  if (mode === '--check') {
    checkMac()
    const remote = await (await request('')).json()
    if (!remote.permissions?.push) throw new Error('Missing GitHub write access to ' + repo)
    const latest = await (await request('/releases/latest')).json()
    console.log('Local toolchain and credentials available. Latest: ' + latest.tag_name + '  Local: ' + tag)
    return
  }
  mkdirSync(join(root, 'dist/release'), { recursive: true })
  const stage = mkdtempSync(join(root, 'dist/release/.local-'))
  try {
    if (mode === '--verify') {
      const hashes = checksums(directory)
      const saved = existsSync(receipt) ? JSON.parse(read(receipt)) : undefined
      if (saved && !isDeepStrictEqual(saved.hashes, hashes)) throw new Error('Verified artifacts changed')
      const published = saved?.sha ?? output('git', 'ls-remote', 'https://github.com/' + repo + '.git', 'refs/tags/' + tag).split(/\s/)[0]
      await verifyLatest(request, { ...candidate, sha: published }, hashes)
      verify(directory)
      return verifyPublic(hashes)
    }
    clean(sha)
    const { releases, draft } = await preflight(request, candidate)
    if (mode === '--resume') {
      const saved = JSON.parse(read(receipt))
      if (saved.sha !== sha || !isDeepStrictEqual(saved.hashes, checksums(directory))) {
        throw new Error('Commit or verified artifacts changed. Cannot resume.')
      }
      verify(directory)
    } else {
      if (draft || existsSync(directory)) throw new Error('Existing draft or output. Check it before using --resume')
      checkMac()
      run('pnpm', 'typecheck')
      run('pnpm', 'test')
      clean(sha)
      await packageApps(stage, notes, releases)
      const out = join(stage, 'output')
      verify(out)
      clean(sha)
      renameSync(out, directory)
      write(receipt, { sha, hashes: checksums(directory) })
      console.log('Verified ' + directory)
      if (mode === '--build-only') return
    }
    clean(sha)
    const { hashes } = JSON.parse(read(receipt))
    await publish(request, candidate, directory, hashes)
    await verifyPublic(hashes)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
