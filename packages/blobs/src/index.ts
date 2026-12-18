import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Context } from '@flowx/kernel'

/**
 * A content-addressed blob store.  Values written here live outside the
 * SQLite journal and are addressed by the sha256 of their bytes.
 */
export interface BlobStore {
  put(data: Uint8Array | string): { id: string; size: number }
  get(id: string): Uint8Array
  getText(id: string): string
  has(id: string): boolean
}

const ID_PATTERN = /^[0-9a-f]{64}$/

export function isValidBlobId(id: unknown): id is string {
  return typeof id === 'string' && ID_PATTERN.test(id)
}

export class LocalBlobStore implements BlobStore {
  readonly directory: string

  constructor(directory: string) {
    this.directory = resolve(directory)
    mkdirSync(this.directory, { recursive: true })
  }

  private pathOf(id: string): string {
    if (!isValidBlobId(id)) throw new Error(`invalid blob id: ${String(id)}`)
    return join(this.directory, `${id}.blob`)
  }

  put(data: Uint8Array | string): { id: string; size: number } {
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
    const id = createHash('sha256').update(buffer).digest('hex')
    const target = this.pathOf(id)
    if (!existsSync(target)) {
      const temporary = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        writeFileSync(temporary, buffer)
        renameSync(temporary, target)
      } catch (error) {
        try {
          rmSync(temporary, { force: true })
        } catch {
          // the original error is what matters
        }
        throw error
      }
    }
    return { id, size: buffer.byteLength }
  }

  get(id: string): Uint8Array {
    const path = this.pathOf(id)
    if (!existsSync(path)) throw new Error(`blob ${id} was not found`)
    return readFileSync(path)
  }

  getText(id: string): string {
    return Buffer.from(this.get(id)).toString('utf8')
  }

  has(id: string): boolean {
    if (!isValidBlobId(id)) return false
    return existsSync(this.pathOf(id))
  }
}

export interface BlobsPluginConfig {
  dataDir?: string
  /** Directory of the blob files. Defaults to <dataDir>/blobs. */
  directory?: string
}

declare module '@flowx/kernel' {
  interface Context {
    /** Optional service: only present when a blobs plugin is enabled. */
    blobs?: BlobStore
  }
}

export const inject: string[] = []

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as BlobsPluginConfig
  if (typeof config.dataDir !== 'string' || config.dataDir.length === 0) {
    throw new Error('flowx-blobs requires config.dataDir')
  }
  const directory = config.directory ?? join(config.dataDir, 'blobs')
  ctx.provide('blobs', new LocalBlobStore(directory))
}
