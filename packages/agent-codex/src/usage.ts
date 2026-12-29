import { normalizeAgentUsage, type AgentUsage, type TurnSink } from '@flowx/agent'
import type { Payload } from './rpc.ts'

const initial: AgentUsage = {
  inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0,
}

function difference(current?: number, baseline?: number) {
  if (current !== undefined && baseline !== undefined && current >= baseline) return current - baseline
}

/** Bind one immutable baseline to this turn. Repeated totals must never add to the bill. */
export function turnUsage(resuming: boolean, previous: AgentUsage | undefined, publish: TurnSink['usage']) {
  let baseline = resuming ? normalizeAgentUsage(previous) : initial
  if (baseline?.partial) baseline = undefined
  let latest: AgentUsage | undefined
  let reported: AgentUsage | undefined
  let partial = false
  let uncertain = false
  let regressed = false

  function incomplete() {
    uncertain = true
    if (reported && !reported.partial) {
      reported = { ...reported, partial: true }
      publish?.(reported)
    }
  }

  function update(payload?: Payload) {
    if (regressed) return
    const total = normalizeAgentUsage(payload?.total)
    if (!total || total.partial) return incomplete()
    const prior = latest ?? baseline
    if (prior && (total.inputTokens < prior.inputTokens || total.outputTokens < prior.outputTokens)) {
      // A counter reset cannot be distinguished from an older notification. Do not splice epochs.
      regressed = true
      return incomplete()
    }
    // An explicit zero on a fresh thread is a measurement, not an absent event.
    if ((latest || resuming) && total.totalTokens === prior?.totalTokens) return
    uncertain = false
    latest = total
    if (!baseline) {
      // A resumed thread with no verified previous total may contain unrelated historical usage.
      baseline = total
      partial = true
      return
    }
    reported = normalizeAgentUsage({
      inputTokens: total.inputTokens - baseline.inputTokens,
      outputTokens: total.outputTokens - baseline.outputTokens,
      totalTokens: total.totalTokens - baseline.totalTokens,
      cachedInputTokens: difference(total.cachedInputTokens, baseline.cachedInputTokens),
      reasoningOutputTokens: difference(total.reasoningOutputTokens, baseline.reasoningOutputTokens),
      modelContextWindow: payload?.modelContextWindow,
      lastInputTokens: payload?.last?.inputTokens,
      partial,
    })
    if (reported) publish?.(reported)
  }

  return { update, checkpoint: () => uncertain ? undefined : latest }
}
