import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@flowx/kernel'
import {
  CONDITION_NODE_TYPE,
  DEFAULT_LOOP_LIMIT,
  FOREACH_NODE_TYPE,
  FlowxError,
  LOOP_NODE_TYPE,
  itemErrorPolicy,
  parseLoopCount,
  defineNode,
  z,
} from '@flowx/sdk'

export const inject = ['nodes']

const onError = itemErrorPolicy.optional().meta({
  title: '单项失败时', literal: true, default: 'fail',
  enumLabels: { fail: '停止工作流', skip: '跳过并继续', collect: '收集失败项并继续' },
})

const loopOutput = z.object({
  results: z.array(z.unknown()).describe('按原顺序排列的成功结果'),
  count: z.number().describe('处理总数，含失败项'),
  failedCount: z.number().optional().describe('跳过或收集的失败项数'),
  errors: z.array(z.object({
    index: z.number(), item: z.unknown().optional(), nodeId: z.string(), node: z.string(),
    callIndex: z.number(), attempt: z.number(),
    error: z.object({ name: z.string(), code: z.string().optional(), message: z.string(),
      kind: z.string(), retryAfterMs: z.number().optional() }),
  })).optional().describe('收集的失败项，index 从 0 开始'),
})

const failureHelp = ' 单项失败默认停止。跳过或收集时，节点重试耗尽后直接进入下一轮。count 包含失败项，results 只含成功结果，failedCount 为失败数。收集模式额外提供 errors。结果未知时仍须人工处理。'

const OPERATORS = ['truthy', 'falsy', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains'] as const
type Operator = (typeof OPERATORS)[number]

function isTruthy(value: unknown): boolean {
  if (typeof value !== 'string') return Boolean(value)
  return !['', 'false', '0', 'null', 'undefined'].includes(value.trim().toLowerCase())
}

function maybeNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

function equalValues(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' || typeof right === 'number') {
    const leftNumber = maybeNumber(left)
    const rightNumber = maybeNumber(right)
    if (leftNumber !== undefined && rightNumber !== undefined) return leftNumber === rightNumber
  }
  if (typeof left === 'boolean' && typeof right === 'string') return String(left) === right
  if (typeof right === 'boolean' && typeof left === 'string') return String(right) === left
  return isDeepStrictEqual(left, right, { skipPrototype: true })
}

function compareOrder(left: unknown, right: unknown, operator: 'gt' | 'gte' | 'lt' | 'lte'): boolean {
  const leftNumber = maybeNumber(left)
  const rightNumber = maybeNumber(right)
  let a: number | string, b: number | string
  if (leftNumber !== undefined && rightNumber !== undefined) {
    a = leftNumber
    b = rightNumber
  } else if (typeof left === 'string' && typeof right === 'string') {
    a = left
    b = right
  } else return false
  if (operator === 'gt') return a > b
  if (operator === 'gte') return a >= b
  if (operator === 'lt') return a < b
  return a <= b
}

function evaluate({ left, operator = 'truthy', right }: {
  left?: unknown; operator?: Operator; right?: unknown
}): boolean {
  switch (operator) {
    case 'truthy': return isTruthy(left)
    case 'falsy': return !isTruthy(left)
    case 'eq': return equalValues(left, right)
    case 'ne': return !equalValues(left, right)
    case 'gt': case 'gte': case 'lt': case 'lte':
      return compareOrder(left, right, operator)
    case 'contains':
      if (typeof left === 'string') return right != null && left.includes(String(right))
      return Array.isArray(left) && left.some(item => equalValues(item, right))
    default:
      throw new FlowxError('INVALID_CONDITION_OPERATOR', `unknown condition operator "${String(operator)}"`)
  }
}

const loopOptions = {
  onError,
  maxIterations: z.number().int().min(1).max(100000).optional().describe('安全上限，默认 1000'),
}

/**
 * System control-flow nodes.
 *
 * `flow.if` is a normal step node: it evaluates a boolean condition and the
 * graph interpreter follows its "true"/"false" edge.  `flow.loop` (count) and
 * `flow.foreach` (array items) are graph-interpreter control nodes using
 * body/done edges. Their registrations provide the canvas with metadata.
 */
export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: CONDITION_NODE_TYPE,
      title: '条件判断',
      description: '按条件走「是 / 否」两个分支。',
      help: '比较 left 与 right，operator 支持 truthy/falsy/eq/ne/gt/gte/lt/lte/contains。left/right 可填 {{node.path}} 模板或 JSON 字面量。从节点右侧的「是 / 否」端口连线；循环体内两个分支都要连回所属循环。循环体外未连线的分支会结束工作流。',
      effect: 'pure',
      builtin: true,
      input: z.object({
        left: z.unknown().optional().describe('左值（支持 {{node.path}} 或字面量）'),
        operator: z
          .enum(OPERATORS)
          .default('truthy')
          .describe('比较运算'),
        right: z.unknown().optional().describe('右值（支持模板或字面量）'),
      }),
      output: z.object({ result: z.boolean().describe('条件是否成立') }),
      execute(input) {
        return { result: evaluate(input) }
      },
    }),
  )

  const loops = [
    {
      name: LOOP_NODE_TYPE,
      title: '循环',
      description: '按 count 次数重复执行 body 分支。',
      help: '重复执行 body 分支 count 次，然后走 done 分支。count 可填数字，也可填 {{node.path}} 变量模板（解析后为非负整数；默认 1）。body 路径的最后要连回本节点；body 内可用 {{loop.index}} / {{loop.results}}，完成后可用 {{节点id.count}} / {{节点id.results}}。maxIterations 是安全上限（默认 1000）。' + failureHelp,
      input: z.object({
        count: z.union([z.number().int().min(0), z.string().min(1)]).optional()
          .describe('循环次数：数字或 {{node.path}} 变量模板；默认 1'),
        ...loopOptions,
      }),
    },
    {
      name: FOREACH_NODE_TYPE,
      title: '迭代',
      description: '遍历 items 数组，每个元素执行一次 body 分支。',
      help: '遍历 items 数组，每个元素执行一次 body 分支，然后走 done 分支。items 可填 JSON 数组，也可填 {{node.path}} 变量模板。body 路径的最后要连回本节点；body 内可用 {{loop.index}} / {{loop.item}} / {{loop.results}}，完成后可用 {{节点id.count}} / {{节点id.results}}。maxIterations 是安全上限（默认 1000）。' + failureHelp,
      input: z.object({
        items: z.union([z.array(z.unknown()), z.string().min(1)])
          .describe('要遍历的数组：JSON 数组或 {{node.path}} 变量模板'),
        ...loopOptions,
      }),
    },
  ]
  for (const loop of loops) {
    ctx.nodes.register({
      ...loop, effect: 'pure', builtin: true, output: loopOutput,
      checkConfig(config, dynamic) {
        const each = loop.name === FOREACH_NODE_TYPE
        if (each && config.count !== undefined) return '数组迭代请使用 items，移除 count'
        if (!each && config.items !== undefined) return '按次数循环请使用 count，移除 items'
        if (dynamic.has(each ? 'items' : 'count')) return
        const total = each ? (Array.isArray(config.items) ? config.items.length : undefined)
          : parseLoopCount(config.count === undefined ? 1 : config.count)
        if (total === undefined) return each ? '请填写数组或数组变量' : '循环次数须为非负整数'
        const limit = config.maxIterations ?? DEFAULT_LOOP_LIMIT
        if (typeof limit === 'number' && total > limit) return `迭代次数 ${total} 超过安全上限 ${limit}`
      },
      execute() {
        throw new FlowxError('GRAPH_ONLY_NODE', `${loop.name} 是画布控制节点，由图形执行器处理`)
      },
    })
  }
}
