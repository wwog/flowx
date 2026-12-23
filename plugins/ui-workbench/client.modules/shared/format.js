export const EFFECT_LABELS = { pure: '纯函数', idempotent: '幂等', external: '外部 / 人工' }
export const TRIGGER_LABELS = { manual: '手动运行', schedule: '定时触发', workflow: '工作流调用', webhook: 'Webhook' }
export const STATUS_LABELS = {
  running: '运行中',
  waiting: '等待中',
  retry_wait: '等待重试',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

export function shortRev(value) {
  const text = String(value || '')
  return text.length > 10 ? text.slice(0, 8) : text
}

export function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleTimeString('zh-CN', { hour12: false })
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
  if (run?.target) return `${run.target.mode === 'only' ? '运行此节点' : '运行到此节点'} · ${run.target.nodeId}`
  const trigger = run?.trigger
  if (!trigger || typeof trigger !== 'object') return '手动运行'
  if (trigger.type === 'manual') return TRIGGER_LABELS.manual
  if (trigger.type === 'schedule') return `${TRIGGER_LABELS.schedule}${trigger.triggerId ? ` · ${trigger.triggerId}` : ''}`
  if (trigger.type === 'workflow') return `${TRIGGER_LABELS.workflow}${trigger.parentRunId ? ` · 父 run ${shortRev(trigger.parentRunId)}` : ''}`
  if (trigger.plugin === 'trigger-webhook') return `Webhook · ${trigger.hook || ''}`
  if (trigger.type) return String(trigger.type)
  return '触发器'
}

export function summarizeEvent(event) {
  const data = event.data || {}
  const node = data.node ? `${data.node}` : ''
  if (event.type === 'step/failed') {
    const error = data.error || {}
    return node ? `${node}: ${error.code || 'ERROR'} ${error.message || ''}` : `${error.code || 'ERROR'} ${error.message || ''}`
  }
  if (event.type === 'run/retry-scheduled') {
    return `${node} · ${data.error?.code || '临时错误'} · ${formatTime(data.retryAt)} 重试`
  }
  if (event.type === 'run/failed' || event.type === 'run/interrupted') {
    const error = data.error || {}
    return `${error.code || 'ERROR'} · ${error.message || ''}`
  }
  if (event.type === 'step/completed' && data.output !== undefined) {
    return node ? `${node} → ${truncate(JSON.stringify(data.output), 90)}` : truncate(JSON.stringify(data.output), 90)
  }
  if (event.type === 'step/waiting') {
    return node ? `${node} 等待应答` : '等待应答'
  }
  if (event.type === 'step/started' || event.type === 'step/completed') return node
  return ''
}

export function formatDateTime(value, withYear = false) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', {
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
  if (info.isTrigger) return info.state === 'entry' ? '触发入口' : '未经过'
  if (info.isLoop) {
    const kind = info.loop?.kind === 'foreach' ? '迭代' : '循环'
    if (info.loop && info.state !== 'unexecuted' && info.state !== 'future') {
      const status = info.state === 'running' ? '中' : STATUS_LABELS[info.state]
      return `${kind}${status} · ${info.loop.iterations}/${info.loop.total} 轮`
    }
  }
  if (info.state === 'future') return '待播放'
  if (info.state === 'unexecuted') return '未执行'
  if (info.state === 'completed' && info.count > 1) return `已完成 ×${info.count}`
  return STATUS_LABELS[info.state] || info.state
}
