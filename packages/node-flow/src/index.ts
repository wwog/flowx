import type { Context } from '@flowx/kernel'
import {
  CONDITION_NODE_TYPE,
  FlowxError,
  LOOP_NODE_TYPE,
  defineNode,
  z,
} from '@flowx/sdk'

export const inject = ['nodes']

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
 * Official control-flow nodes.
 *
 * `flow.if` is a normal step node: it evaluates a boolean condition and the
 * graph interpreter follows its "true" or "false" edge.  `flow.loop` is a
 * graph-interpreter control node (body/done edges); calling it directly from
 * a TS workflow is rejected because TS already has for/while.
 */
export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: CONDITION_NODE_TYPE,
      title: '条件判断',
      description:
        '计算条件并走 true/false 分支；left/right 支持 {{node.path}} 模板。operator 支持 truthy/falsy/eq/ne/gt/gte/lt/lte/contains。',
      effect: 'pure',
      builtin: true,
      input: z.object({
        left: z.unknown().optional().describe('左值，支持 {{nodeId.path}} 模板或字面量'),
        operator: z
          .enum(OPERATORS)
          .default('truthy')
          .describe('比较运算：truthy/falsy/eq/ne/gt/gte/lt/lte/contains'),
        right: z.unknown().optional().describe('右值，支持模板或字面量；truthy/falsy 不需要'),
      }),
      output: z.object({ result: z.boolean() }),
      execute(input) {
        return { result: evaluate(input) }
      },
    }),
  )

  ctx.nodes.register(
    defineNode({
      name: LOOP_NODE_TYPE,
      title: '循环',
      description:
        '图形工作流循环：按 items 数组遍历或固定 count 次数重复执行 body 分支（每条路径最终回到本节点），完成后走 done 分支。body 内可用 {{loop.index}} / {{loop.item}}。',
      effect: 'pure',
      builtin: true,
      input: z.object({
        items: z.array(z.unknown()).optional().describe('要遍历的数组；可写 {{node.path}} 模板或 JSON 数组'),
        count: z.number().int().min(0).optional().describe('固定循环次数；items 优先；都不填时默认 1 次'),
        maxIterations: z
          .number()
          .int()
          .min(1)
          .max(100000)
          .optional()
          .describe('安全上限，默认 1000；count/items 超过则报错'),
      }),
      output: z.object({ results: z.array(z.unknown()), count: z.number() }),
      execute() {
        throw new FlowxError(
          'GRAPH_ONLY_NODE',
          'flow.loop 是图形工作流控制节点，只能在 defineGraphWorkflow 的 graph 中使用；TS 工作流请直接写 for / while',
        )
      },
    }),
  )
}
