import type { Context } from '@flowx/kernel'
import {
  CONDITION_NODE_TYPE,
  FOREACH_NODE_TYPE,
  FlowxError,
  LOOP_NODE_TYPE,
  itemErrorPolicy,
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
      kind: z.string().optional(), retryAfterMs: z.number().optional() }),
  })).optional().describe('收集的失败项，index 从 0 开始'),
})

const failureHelp = ' 单项失败默认停止。跳过或收集时，节点重试耗尽后直接进入下一轮。count 包含失败项，results 只含成功结果，failedCount 为失败数。收集模式额外提供 errors。结果未知时仍须人工处理。'

const OPERATORS = ['truthy', 'falsy', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains'] as const
type Operator = (typeof OPERATORS)[number]

function isTruthy(value: unknown): boolean {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    return normalized !== '' && normalized !== 'false' && normalized !== '0' && normalized !== 'null' && normalized !== 'undefined'
  }
  return Boolean(value)
}

function maybeNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => deepEqual(item, right[index]))
  }
  const leftObject = left as Record<string, unknown>
  const rightObject = right as Record<string, unknown>
  const leftKeys = Object.keys(leftObject)
  const rightKeys = Object.keys(rightObject)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(
    (key) => Object.prototype.hasOwnProperty.call(rightObject, key) && deepEqual(leftObject[key], rightObject[key]),
  )
}

function equalValues(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' || typeof right === 'number') {
    const leftNumber = maybeNumber(left)
    const rightNumber = maybeNumber(right)
    if (leftNumber !== undefined && rightNumber !== undefined) return leftNumber === rightNumber
  }
  if (typeof left === 'boolean' || typeof right === 'boolean') {
    const leftBoolean = typeof left === 'boolean' ? left : left === 'true' ? true : left === 'false' ? false : undefined
    const rightBoolean = typeof right === 'boolean' ? right : right === 'true' ? true : right === 'false' ? false : undefined
    if (leftBoolean !== undefined && rightBoolean !== undefined) return leftBoolean === rightBoolean
  }
  return deepEqual(left, right)
}

function compareOrder(left: unknown, right: unknown, operator: 'gt' | 'gte' | 'lt' | 'lte'): boolean {
  let a: number | string
  let b: number | string
  const leftNumber = maybeNumber(left)
  const rightNumber = maybeNumber(right)
  if (leftNumber !== undefined && rightNumber !== undefined) {
    a = leftNumber
    b = rightNumber
  } else if (typeof left === 'string' && typeof right === 'string') {
    a = left
    b = right
  } else {
    return false
  }
  if (operator === 'gt') return a > b
  if (operator === 'gte') return a >= b
  if (operator === 'lt') return a < b
  return a <= b
}

function evaluate(input: {
  left?: unknown
  operator?: Operator
  right?: unknown
}): boolean {
  const operator = input.operator ?? 'truthy'
  const left = input.left
  const right = input.right
  switch (operator) {
    case 'truthy':
      return isTruthy(left)
    case 'falsy':
      return !isTruthy(left)
    case 'eq':
      return equalValues(left, right)
    case 'ne':
      return !equalValues(left, right)
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return compareOrder(left, right, operator)
    case 'contains':
      if (typeof left === 'string') return right !== undefined && right !== null && left.includes(String(right))
      if (Array.isArray(left)) return left.some((item) => equalValues(item, right))
      return false
    default:
      throw new FlowxError('INVALID_CONDITION_OPERATOR', `unknown condition operator "${String(operator)}"`)
  }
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

  ctx.nodes.register(
    defineNode({
      name: LOOP_NODE_TYPE,
      title: '循环',
      description: '按 count 次数重复执行 body 分支。',
      help: '重复执行 body 分支 count 次，然后走 done 分支。count 可填数字，也可填 {{node.path}} 变量模板（解析后为非负整数；默认 1）。body 路径的最后要连回本节点；body 内可用 {{loop.index}} / {{loop.results}}，完成后可用 {{节点id.count}} / {{节点id.results}}。maxIterations 是安全上限（默认 1000）。' + failureHelp,
      effect: 'pure',
      builtin: true,
      input: z.object({
        count: z
          .union([z.number().int().min(0), z.string().min(1)])
          .optional()
          .describe('循环次数：数字或 {{node.path}} 变量模板；默认 1'),
        onError,
        maxIterations: z
          .number()
          .int()
          .min(1)
          .max(100000)
          .optional()
          .describe('安全上限，默认 1000'),
      }),
      output: loopOutput,
      execute() {
        throw new FlowxError(
          'GRAPH_ONLY_NODE',
          'flow.loop 是画布控制节点，由图形执行器处理',
        )
      },
    }),
  )

  ctx.nodes.register(
    defineNode({
      name: FOREACH_NODE_TYPE,
      title: '迭代',
      description: '遍历 items 数组，每个元素执行一次 body 分支。',
      help: '遍历 items 数组，每个元素执行一次 body 分支，然后走 done 分支。items 可填 JSON 数组，也可填 {{node.path}} 变量模板。body 路径的最后要连回本节点；body 内可用 {{loop.index}} / {{loop.item}} / {{loop.results}}，完成后可用 {{节点id.count}} / {{节点id.results}}。maxIterations 是安全上限（默认 1000）。' + failureHelp,
      effect: 'pure',
      builtin: true,
      input: z.object({
        items: z
          .union([z.array(z.unknown()), z.string().min(1)])
          .describe('要遍历的数组：JSON 数组或 {{node.path}} 变量模板'),
        onError,
        maxIterations: z
          .number()
          .int()
          .min(1)
          .max(100000)
          .optional()
          .describe('安全上限，默认 1000'),
      }),
      output: loopOutput,
      execute() {
        throw new FlowxError(
          'GRAPH_ONLY_NODE',
          'flow.foreach 是画布控制节点，由图形执行器处理',
        )
      },
    }),
  )
}
