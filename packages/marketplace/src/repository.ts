import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, posix } from 'node:path'
import { promisify } from 'node:util'
import { HttpError } from '@flowx/server'
import { defaultRepository, parseIndex, type Listing, type Repository } from './catalog.ts'

const run = promisify(execFile)
const indexLimit = 1024 * 1024
const imageLimit = 256 * 1024
const imageTypes = new Map([
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.webp', 'image/webp'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
])

// Check intermediate components too. A market directory may itself be a link.
function checkedPath(root: string, relative: string, fileLimit?: number) {
  let path = root
  for (const part of relative.split('/')) {
    path = join(path, part)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat || stat.isSymbolicLink()) throw new HttpError(400, 'INVALID_MARKET_PATH', '市场路径不存在或含符号链接：' + relative)
  }
  const stat = lstatSync(path)
  if (fileLimit === undefined ? !stat.isDirectory() : !stat.isFile() || stat.size > fileLimit) {
    throw new HttpError(400, 'INVALID_MARKET_PATH', '市场目录或文件无效：' + relative)
  }
  return path
}

export interface Snapshot {
  revision: string
  plugins: Listing[]
  source: 'git' | 'local-index' | 'local'
  readImage(path: string): Promise<Buffer>
  pluginDirectory(dir: string): Promise<string>
}

function localSnapshot(configDir: string): Snapshot {
  const root = checkedPath(configDir, defaultRepository.dir)
  const index = readFileSync(checkedPath(root, 'index.jsonl', indexLimit))
  return {
    revision: 'local-' + createHash('sha256').update(index).digest('hex'),
    plugins: parseIndex(index.toString()),
    source: 'local',
    async readImage(path) { return readFileSync(checkedPath(root, path, imageLimit)) },
    async pluginDirectory(dir) { return checkedPath(root, dir) },
  }
}

async function gitSnapshot(repo: Repository, root: string, signal: AbortSignal, fallback?: () => Snapshot): Promise<Snapshot> {
  const git = async (args: string[], maxBuffer = indexLimit) => {
    signal.throwIfAborted()
    const result = await run('git', ['--literal-pathspecs', ...args], {
      cwd: root, signal, maxBuffer, encoding: 'buffer',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: new URL(repo.url).protocol.slice(0, -1) },
    })
    return result.stdout
  }
  const read = (path: string, limit: number) => git(['cat-file', 'blob', 'HEAD:' + posix.join(repo.dir, path)], limit)
  let revision
  try {
    await git(['clone', '--quiet', '--depth=1', '--no-checkout', '--filter=blob:none',
      ...(repo.ref ? ['--branch', repo.ref] : []), '--', repo.url, '.'])
    revision = (await git(['rev-parse', 'HEAD'])).toString().trim()
  } catch {
    throw new HttpError(502, 'MARKET_FETCH_FAILED', '无法下载市场仓库，请检查 Git、网络、仓库地址和分支')
  }
  let nextDirectory = 0
  async function pluginDirectory(dir: string) {
    const path = posix.join(repo.dir, dir)
    const entry = await git(['ls-tree', '-z', 'HEAD', '--', path])
    if (!entry.toString().startsWith('040000 tree ')) {
      throw new HttpError(400, 'INVALID_MARKET_PATH', '市场目录不存在或不是普通目录：' + path)
    }
    // A path checkout lazy-fetches one blob at a time. read-tree -u fetches
    // the whole subtree in one request, isolated from other items in a batch.
    for (let attempt = 0; attempt < 2; attempt++) {
      const folder = 'plugin-' + ++nextDirectory
      try {
        await git(['read-tree', '-u', '--prefix=' + folder + '/', 'HEAD:' + path])
      } catch {
        // Retry a failed lazy fetch once, without mixing in partial files.
        if (signal.aborted) break
        continue
      }
      return checkedPath(root, folder)
    }
    throw new HttpError(502, 'MARKET_DOWNLOAD_FAILED', '无法下载插件目录：' + path)
  }
  let index
  try {
    index = await read('index.jsonl', indexLimit)
  } catch {
    if (fallback && !signal.aborted) {
      const local = fallback()
      // A new listing may exist only in the source checkout until the market is published.
      const tree = await git(['ls-tree', '-rz', '--name-only', 'HEAD', '--', repo.dir])
      const files = new Set(tree.toString().split('\0'))
      if (local.plugins.some(p => !files.has(posix.join(repo.dir, p.dir, 'plugin.json')))) {
        return local
      }
      return { ...local, revision: revision + ':' + local.revision, source: 'local-index', pluginDirectory }
    }
    throw new HttpError(400, 'MARKET_INDEX_MISSING', '无法读取市场目录中的 index.jsonl，请检查路径和文件大小（上限 1 MiB）')
  }
  return { revision, plugins: parseIndex(index.toString()), source: 'git', readImage: path => read(path, imageLimit), pluginDirectory }
}

export async function withRepository<T>(
  repo: Repository, configDir: string, signal: AbortSignal, revision: string | undefined,
  work: (snapshot: Snapshot) => Promise<T>,
  options: { allowOffline?: boolean; preview?: boolean; changed?: (snapshot: Snapshot) => Promise<void> } = {},
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'flowx-market-'))
  const builtin = repo.id === defaultRepository.id
  const fallback = builtin && existsSync(join(configDir, repo.dir, 'index.jsonl')) ? () => localSnapshot(configDir) : undefined
  const deadline = AbortSignal.timeout(revision ? 120_000 : builtin ? 10_000 : 30_000)
  try {
    let snapshot: Snapshot
    if (fallback && revision?.startsWith('local-')) {
      snapshot = fallback()
    } else {
      try {
        snapshot = await gitSnapshot(repo, root, AbortSignal.any([signal, deadline]), fallback)
      } catch (error) {
        signal.throwIfAborted()
        if (options.allowOffline === false || !fallback || revision || !(error instanceof HttpError) || error.code !== 'MARKET_FETCH_FAILED') throw error
        snapshot = fallback()
      }
    }
    signal.throwIfAborted()
    if (snapshot.source === 'local' && !snapshot.plugins.every(p => existsSync(join(configDir, repo.dir, p.dir, 'plugin.json')))) {
      throw new HttpError(502, 'MARKET_FETCH_FAILED', '无法读取完整的默认市场，请检查网络或稍后刷新')
    }
    if (revision && revision !== snapshot.revision) {
      await options.changed?.(snapshot)
      signal.throwIfAborted()
      // A preview can follow the branch. Never switch between local and
      // remote files, or substitute a different revision after approval.
      if (!options.preview || revision.startsWith('local-') !== (snapshot.source === 'local')) {
        throw new HttpError(409, 'MARKET_CHANGED', '仓库已更新，请重新核对插件')
      }
    }
    return await work(snapshot)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

export type Catalog = Pick<Snapshot, 'source' | 'revision' | 'plugins'> & { repository: Repository }

export function catalog(repo: Repository, configDir: string, signal: AbortSignal, previous?: Catalog): Promise<Catalog> {
  return withRepository(repo, configDir, signal, undefined, async snapshot => {
    // Only Git revisions cover both the index and its thumbnail files.
    if (previous?.source === 'git' && previous.revision === snapshot.revision) return previous
    return snapshotCatalog(repo, snapshot, signal)
  }, { allowOffline: !previous || previous.source === 'local' })
}

export async function snapshotCatalog(repo: Repository, snapshot: Snapshot, signal: AbortSignal): Promise<Catalog> {
  let budget = 4 * 1024 * 1024
  for (const plugin of snapshot.plugins) {
    if (!plugin.image || plugin.image.startsWith('https://')) continue
    const path = plugin.image
    const type = imageTypes.get(extname(path).toLowerCase())
    delete plugin.image
    if (!type || !budget) continue
    try {
      const bytes = await snapshot.readImage(path)
      if (bytes.length <= budget) {
        plugin.image = 'data:' + type + ';base64,' + bytes.toString('base64')
        budget -= bytes.length
      }
    } catch {
      // An unavailable thumbnail should not hide a usable plugin.
      signal.throwIfAborted()
    }
  }
  return { repository: repo, revision: snapshot.revision, source: snapshot.source, plugins: snapshot.plugins }
}
