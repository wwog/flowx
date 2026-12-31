import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { legacyArchive } from './release.ts'

// Packaging only. 0.1.20 knows this public key and verifies the version in the
// signed comment before replacing the application. Never generate a new key.
const keyPath = join(homedir(), '.config/flowx/updater.key')
const fingerprint = 'edadb6bd1abe3b74f98ca62ef65291d1689c9c565806616f650021ce08395722'
const service = 'app.flowx.desktop.updater'
const ci = process.env.GITHUB_ACTIONS === 'true'

function publicKey() {
  const wrapped = ci ? process.env.FLOWX_UPDATER_PUBLIC_KEY : readFileSync(keyPath + '.pub', 'utf8')
  const key = Buffer.from(wrapped?.trim() || '', 'base64').toString().split(/\r?\n/)[1]
  if (!key || createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex') !== fingerprint) {
    throw Error('Expected the original Flowx 0.1.20 update public key')
  }
  return key
}

export function checkLegacySigner() {
  execFileSync('minisign', ['-v'], { stdio: 'ignore' })
  publicKey()
  if (!ci) {
    accessSync(keyPath)
    execFileSync('security', ['find-generic-password', '-s', service], { stdio: 'ignore' })
  }
}

export function verifyLegacyArchive(out: string, version: string) {
  const path = join(out, legacyArchive)
  const signature = readFileSync(path + '.sig', 'utf8').trim()
  const bytes = Buffer.from(signature, 'base64')
  if (!signature || bytes.toString('base64') !== signature) throw Error('Invalid update signature encoding')
  const comment = execFileSync('minisign', ['-V', '-Q', '-P', publicKey(), '-m', path, '-x', '/dev/stdin'],
    { input: bytes, encoding: 'utf8' }).trimEnd()
  const [timestamp, file, signed, ...extra] = comment.split('\t')
  if (!/^timestamp:\d+$/.test(timestamp) || file !== 'file:' + legacyArchive || signed !== 'version:' + version || extra.length) {
    throw Error('Unexpected signed update filename or version')
  }
  return signature
}

export async function signLegacyArchive(out: string, version: string) {
  checkLegacySigner()
  const wrapped = ci ? process.env.FLOWX_UPDATER_PRIVATE_KEY : readFileSync(keyPath, 'utf8')
  const password = ci ? process.env.FLOWX_UPDATER_PASSWORD :
    execFileSync('security', ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8' }).replace(/\r?\n$/, '')
  if (!wrapped?.trim() || !password) throw Error('Missing update signing credentials')
  const path = join(out, legacyArchive)
  const comment = ['timestamp:' + Math.floor(Date.now() / 1000), 'file:' + legacyArchive, 'version:' + version].join('\t')
  // Send the encrypted key and its password over separate pipes. Neither is
  // written to the build directory or passed on the command line.
  const signer = spawn('minisign', ['-S', '-s', '/dev/fd/3', '-t', comment, '-m', path, '-x', path + '.sig'], {
    stdio: ['pipe', 'ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH },
  })
  await new Promise<void>((resolve, reject) => {
    signer.on('error', reject)
    signer.on('close', code => code === 0 ? resolve() : reject(Error('Unable to sign the 0.1.20 update archive')))
    const pipe = signer.stdio[3]
    if (!signer.stdin || !pipe || !('end' in pipe)) return reject(Error('Missing signing pipe'))
    signer.stdin.on('error', reject).end(password + '\n')
    pipe.on('error', reject).end(Buffer.from(wrapped.trim(), 'base64'))
  })
  const signature = readFileSync(path + '.sig').toString('base64')
  writeFileSync(path + '.sig', signature)
  verifyLegacyArchive(out, version)
}
