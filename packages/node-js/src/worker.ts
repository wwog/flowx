import { parentPort, workerData } from 'node:worker_threads'

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
const run = new AsyncFunction('ctx', '"use strict";\n' + workerData.code)
const result = await run(workerData.context)
if (!result || typeof result !== 'object' || Array.isArray(result)) {
  throw new TypeError('请用 return 返回 JSON 对象，例如 return { comment: ctx.prev.title }')
}

// Check before structured clone or JSON serialization can silently discard values.
const json = JSON.stringify(result, function (key, value) {
  const original = this[key]
  if (original !== value || (typeof value === 'number' && !Number.isFinite(value))
    || ['undefined', 'function', 'symbol', 'bigint'].includes(typeof value)
    || (value && typeof value === 'object' && !Array.isArray(value)
      && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) {
    throw new TypeError('脚本输出必须为 JSON 值，请检查字段 ' + key)
  }
  return value
})
if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw new Error('脚本输出超过 2 MB')
parentPort!.postMessage(JSON.parse(json))
