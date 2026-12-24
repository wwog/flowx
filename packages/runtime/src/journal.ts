import { isValidBlobId, type BlobStore } from '@flowx/blobs'
import type { Context } from '@flowx/kernel'
import { FlowxError } from '@flowx/sdk'
import { foldRun, statusFromTail } from './fold.ts'
import { canonicalJson } from './json.ts'
import type { JournalEvent, NewJournalEvent, RunStatus, RunStore, RunSummary } from './types.ts'

const payloadKeys = ['input', 'output', 'payload', 'responseSchema', 'trigger', 'error', 'upstream']
const triggerKeys = ['type', 'plugin', 'triggerId', 'parentRunId', 'hook']

export function triggerSummary(source: unknown) {
  if (!source || typeof source !== 'object') return undefined
  const fields: Record<string, string> = {}
  for (const key of triggerKeys) {
    const value = (source as Record<string, unknown>)[key]
    if (typeof value === 'string') fields[key] = value
  }
  return fields
}

function isBlobRef(value: unknown): value is { $flowxBlob: string; $flowxBlobBytes: number } {
  return !!value && typeof value === 'object' && Object.keys(value).length === 2 &&
    '$flowxBlob' in value && isValidBlobId(value.$flowxBlob) &&
    '$flowxBlobBytes' in value && typeof value.$flowxBlobBytes === 'number'
}

export function journalJson(value: unknown, label: string): string {
  if (isBlobRef(value)) throw new FlowxError('SCHEMA_VALIDATION', `${label} uses a reserved blob reference`)
  try {
    return canonicalJson(value)
  } catch (error) {
    throw new FlowxError('SCHEMA_VALIDATION', `${label} is not JSON: ${error instanceof Error ? error.message : error}`)
  }
}

function encode(data: JournalEvent['data'], blobs: BlobStore | undefined, threshold: number) {
  if (!blobs || threshold <= 0) return data
  let encoded: JournalEvent['data'] | undefined
  for (const key of payloadKeys) {
    const value = data[key]
    if (value === undefined) continue
    const text = JSON.stringify(value)
    if (Buffer.byteLength(text) <= threshold) continue
    const { id, size } = blobs.put(text)
    encoded ??= { ...data }
    encoded[key] = { $flowxBlob: id, $flowxBlobBytes: size }
    if (key === 'trigger' && value && typeof value === 'object') encoded.triggerSummary = triggerSummary(value)
  }
  return encoded ?? data
}

function decode(event: JournalEvent, blobs?: BlobStore): JournalEvent {
  let data: JournalEvent['data'] | undefined
  for (const key of payloadKeys) {
    const value = event.data[key]
    if (!isBlobRef(value)) continue
    if (!blobs) {
      throw new FlowxError('BLOB_STORE_UNAVAILABLE',
        `run "${event.runId}" references blobs, but no ctx.blobs service is enabled`, { kind: 'internal' })
    }
    data ??= { ...event.data }
    try {
      data[key] = JSON.parse(blobs.getText(value.$flowxBlob))
    } catch (error) {
      throw new FlowxError('BLOB_UNAVAILABLE',
        `cannot read blob ${value.$flowxBlob} for run "${event.runId}": ${error}`, { kind: 'internal' })
    }
  }
  return data ? { ...event, data } : event
}

/** Storage projections and conditional writes share the same journal format. */
export class RunJournal {
  private readonly counts = { running: 0, waiting: 0, retry_wait: 0, interrupted: 0 }
  private readonly active = new Map<string, keyof typeof this.counts>()
  private readonly ctx: Context
  private readonly store: RunStore
  private readonly threshold: number

  constructor(ctx: Context, threshold = 32 * 1024) {
    this.ctx = ctx
    this.store = ctx.runStore
    this.threshold = threshold
  }

  // Reuse the recovery pass. Only unfinished runs occupy memory.
  recover() {
    const runs = this.summaries()
    for (const { runId, status } of runs) this.track(runId, status)
    return runs
  }

  activity() {
    return { ...this.counts }
  }

  private track(runId: string, status: RunStatus) {
    const previous = this.active.get(runId)
    if (previous === status) return false
    if (previous) this.counts[previous]--
    if (status === 'running' || status === 'waiting' || status === 'retry_wait' || status === 'interrupted') {
      this.active.set(runId, status)
      this.counts[status]++
      return true
    }
    return this.active.delete(runId)
  }

  read(runId: string) {
    const blobs = this.ctx.get<BlobStore>('blobs')
    return this.store.read(runId).map(event => decode(event, blobs))
  }

  summaries(definitionId?: string): RunSummary[] {
    if (this.store.listSummaries) return this.store.listSummaries(definitionId)
    const summaries: RunSummary[] = []
    for (const runId of this.store.listRunIds()) {
      // Recovery must not hydrate payloads, even on a store without indexes.
      const events = this.store.read(runId)
      if (!events.length) continue
      const run = foldRun(runId, events)
      if (definitionId !== undefined && run.definitionId !== definitionId) continue
      const { revision, status, createdAt, updatedAt, callCount, target } = run
      const trigger = triggerSummary(events[0]!.data.triggerSummary ?? run.trigger)
      summaries.push({ runId, definitionId: run.definitionId, revision, status, createdAt, updatedAt,
        callCount, trigger, ...(target && { target }) })
    }
    return summaries
  }

  findWaitRun(waitId: string) {
    if (this.store.findWaitRun) return this.store.findWaitRun(waitId)
    return this.store.listRunIds().find(id =>
      this.store.read(id).some(e => e.type === 'step/waiting' && e.data.waitId === waitId))
  }

  // Index-free stores perform the check and write in one synchronous turn.
  append(runId: string, expectedSeq: number, event: NewJournalEvent): number | undefined {
    const encoded = { type: event.type, data: encode(event.data, this.ctx.get('blobs'), this.threshold) }
    let written: JournalEvent | undefined
    if (this.store.appendIfSeq) {
      written = this.store.appendIfSeq(runId, expectedSeq, encoded)
    } else if ((this.store.read(runId).at(-1)?.seq ?? 0) === expectedSeq) {
      written = this.store.append(runId, [encoded])[0]
    }
    if (!written) return undefined
    if (this.track(runId, statusFromTail(written.type))) this.ctx.emit('flowx/activity-changed')
    this.ctx.emit('flowx/run-event', { runId, event: { ...written, data: event.data } })
    return written.seq
  }
}
