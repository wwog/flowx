import { t } from '../locale.js'
export const EFFECT_LABELS = { get pure() { return t('纯函数') }, get idempotent() { return t('幂等') }, get external() { return t('外部 / 人工') } }
export const TRIGGER_LABELS = { get manual() { return t('手动运行') }, get schedule() { return t('定时触发') }, get workflow() { return t('工作流调用') }, webhook: 'Webhook' }
export const STATUS_LABELS = {
  get running() { return t('运行中') },
  get waiting() { return t('等待中') },
  get retry_wait() { return t('等待重试') },
  get completed() { return t('已完成') },
  get failed() { return t('失败') },
  get cancelled() { return t('已取消') },
  get interrupted() { return t('已中断') },
}

export function shortRev(value) {
  const text = String(value || '')
  return text.length > 10 ? text.slice(0, 8) : text
}

export function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleTimeString(t.tag, { hour12: false })
}

export function pretty(value) {
  const text = JSON.stringify(value, null, 2)
  return text === undefined ? String(value) : text
}

export function truncate(text, max = 80) {
  const value = String(text)
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

export function triggerLabel(run) {
  if (run?.target) return `${run.target.mode === 'only' ? t('运行此节点') : t('运行到此节点')} · ${run.target.nodeId}`
  const trigger = run?.trigger
  if (!trigger || typeof trigger !== 'object') return t('手动运行')
  if (trigger.type === 'manual') return TRIGGER_LABELS.manual
  if (trigger.type === 'schedule') return `${TRIGGER_LABELS.schedule}${trigger.triggerId ? ` · ${trigger.triggerId}` : ''}`
  if (trigger.type === 'workflow') return `${TRIGGER_LABELS.workflow}${trigger.parentRunId ? t(' · 父 run {run}', { run: shortRev(trigger.parentRunId) }) : ''}`
  if (trigger.plugin === 'trigger-webhook') return `Webhook · ${trigger.hook || ''}`
  if (trigger.type) return String(trigger.type)
  return t('触发器')
}

export function summarizeEvent(event) {
  const data = event.data || {}
  const node = data.node ? `${data.node}` : ''
  if (event.type === 'step/failed') {
    const error = data.error || {}
    return node ? `${node}: ${error.code || 'ERROR'} ${error.message || ''}` : `${error.code || 'ERROR'} ${error.message || ''}`
  }
  if (event.type === 'run/retry-scheduled') {
    return t('{node} · {code} · {time} 重试', { node, code: data.error?.code || t('临时错误'), time: formatTime(data.retryAt) })
  }
  if (event.type === 'run/failed' || event.type === 'run/interrupted') {
    const error = data.error || {}
    return `${error.code || 'ERROR'} · ${error.message || ''}`
  }
  if (event.type === 'step/completed' && data.output !== undefined) {
    return node ? `${node} → ${truncate(JSON.stringify(data.output), 90)}` : truncate(JSON.stringify(data.output), 90)
  }
  if (event.type === 'step/waiting') {
    return node ? t('{node} 等待应答', { node }) : t('等待应答')
  }
  if (event.type === 'step/started' || event.type === 'step/completed') return node
  return ''
}

export function formatDateTime(value, withYear = false) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString(t.tag, {
    year: withYear ? 'numeric' : undefined,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return ''
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}

export function historyStateLabel(info) {
  if (info.isTrigger) return info.state === 'entry' ? t('触发入口') : t('未经过')
  if (info.isLoop) {
    const kind = info.loop?.kind === 'foreach' ? t('迭代') : t('循环')
    if (info.loop && info.state !== 'unexecuted' && info.state !== 'future') {
      const status = info.state === 'running' ? t('中') : STATUS_LABELS[info.state]
      return t('{kind}{status} · {index}/{total} 轮', { kind, status, index: info.loop.iterations, total: info.loop.total })
    }
  }
  if (info.state === 'future') return t('待播放')
  if (info.state === 'unexecuted') return t('未执行')
  if (info.state === 'completed' && info.count > 1) return t('已完成 ×{count}', { count: info.count })
  return STATUS_LABELS[info.state] || info.state
}
