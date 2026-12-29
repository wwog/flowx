import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeAgentUsage, type AgentUsage } from '../packages/agent/src/provider.ts'
import { turnUsage } from '../packages/agent-codex/src/usage.ts'

function totals(inputTokens: number, outputTokens: number, cachedInputTokens = 0, reasoningOutputTokens = 0) {
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cachedInputTokens, reasoningOutputTokens }
}

test('usage sanitization keeps zero, omits invalid subsets and excludes provider payloads', () => {
  assert.deepEqual(normalizeAgentUsage({ ...totals(0, 0), extra: 'ignored' }), totals(0, 0))
  assert.deepEqual(normalizeAgentUsage({ ...totals(5, 4, 6, 5), modelContextWindow: 0, lastInputTokens: 6 }),
    { inputTokens: 5, outputTokens: 4, totalTokens: 9 })
  for (const bad of [undefined, null, totals(-1, 9), totals(1.5, 3), totals(Number.MAX_SAFE_INTEGER, 1),
    { ...totals(1, 2), totalTokens: 4 }, { ...totals(1, 2), inputTokens: '1' }]) {
    assert.equal(normalizeAgentUsage(bad), undefined)
  }
})

test('an explicit zero on a fresh thread counts once, silence does not', () => {
  const seen: AgentUsage[] = []
  const meter = turnUsage(false, undefined, snapshot => seen.push(snapshot))
  assert.equal(meter.checkpoint(), undefined)
  meter.update({ total: totals(0, 0) })
  meter.update({ total: totals(0, 0) })
  assert.deepEqual(seen, [totals(0, 0)])
})

test('new thread ignores previous checkpoints and duplicate counters, exposing the latest prompt separately', () => {
  const seen: AgentUsage[] = []
  const meter = turnUsage(false, totals(400, 300), usage => seen.push(usage))
  meter.update({ total: totals(20, 8, 3, 1) })
  const last = totals(35, 5, 15, 1)
  const total = totals(55, 13, 18, 2)
  meter.update({ total, last, modelContextWindow: 8000 })
  meter.update({ total, last, modelContextWindow: 8000 })
  assert.deepEqual(seen, [totals(20, 8, 3, 1), { ...total, modelContextWindow: 8000, lastInputTokens: 35 }])
  assert.deepEqual(meter.checkpoint(), total)
})

test('native resume subtracts only the verified checkpoint, without counting subsets twice', () => {
  const seen: AgentUsage[] = []
  const previous = totals(50, 20, 10, 5)
  const meter = turnUsage(true, previous, usage => seen.push(usage))
  meter.update({ total: previous })
  assert.equal(meter.checkpoint(), undefined)
  meter.update({ total: totals(60, 25, 15, 6) })
  meter.update({ total: totals(80, 30, 25, 7) })
  assert.deepEqual(seen, [totals(10, 5, 5, 1), totals(30, 10, 15, 2)])
  assert.deepEqual(meter.checkpoint(), totals(80, 30, 25, 7))
})

test('missing checkpoint excludes historical usage and labels only the observed increment', () => {
  const seen: AgentUsage[] = []
  const meter = turnUsage(true, undefined, usage => seen.push(usage))
  meter.update({ total: totals(700, 200) })
  assert.deepEqual(seen, [])
  meter.update({ total: totals(720, 202) })
  assert.deepEqual(seen, [{ ...totals(20, 2), partial: true }])
  assert.deepEqual(meter.checkpoint(), totals(720, 202))
})

test('regression leaves a lower bound and invalidates the checkpoint; malformed messages never erase known counts', () => {
  const seen: AgentUsage[] = []
  const meter = turnUsage(false, undefined, usage => seen.push(usage))
  meter.update({ total: totals(100, 20) })
  meter.update({ total: null })
  assert.equal(meter.checkpoint(), undefined)
  meter.update({ total: totals(130, 30) })
  assert.deepEqual(meter.checkpoint(), totals(130, 30))
  meter.update({ total: totals(80, 10) })
  meter.update({ total: totals(200, 100) })
  assert.equal(meter.checkpoint(), undefined)
  assert.deepEqual(seen.at(-1), { ...totals(130, 30), partial: true })
})
