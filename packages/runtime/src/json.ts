import { createHash } from 'node:crypto'

export class JsonValueError extends TypeError {
  code = 'NOT_JSON'
}

function fail(message: string): never {
  throw new JsonValueError(message)
}

/**
 * Deterministic JSON representation: object keys are sorted recursively.
 * Only JSON-representable values are accepted (no undefined, bigint, Date,
 * functions, symbols or cycles).
 */
export function canonicalJson(value: unknown): string {
  const stack = new Set<object>()

  const visit = (current: unknown): string => {
    if (current === null) return 'null'
    switch (typeof current) {
      case 'string':
        return JSON.stringify(current)
      case 'boolean':
        return current ? 'true' : 'false'
      case 'number':
        if (!Number.isFinite(current)) fail('non-finite numbers are not valid JSON')
        return JSON.stringify(current)
      case 'object': {
        if (current === null) return 'null'
        const object = current as Record<string, unknown>
        if (stack.has(object)) fail('cyclic values are not valid JSON')
        stack.add(object)
        try {
          if (Array.isArray(current)) {
            return `[${current.map((item) => visit(item)).join(',')}]`
          }
          const prototype = Object.getPrototypeOf(current)
          if (prototype !== Object.prototype && prototype !== null) {
            fail('only plain objects are valid JSON values')
          }
          const keys = Object.keys(object).sort()
          const parts: string[] = []
          for (const key of keys) {
            const item = object[key]
            if (item === undefined) fail(`property "${key}" is undefined`)
            parts.push(`${JSON.stringify(key)}:${visit(item)}`)
          }
          return `{${parts.join(',')}}`
        } finally {
          stack.delete(object)
        }
      }
      default:
        fail(`values of type ${typeof current} are not valid JSON`)
    }
  }

  return visit(value)
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function jsonRoundTrip(value: unknown, label: string): unknown {
  return JSON.parse(canonicalJson(value)) as unknown
}

export function isJsonValue(value: unknown): boolean {
  try {
    canonicalJson(value)
    return true
  } catch {
    return false
  }
}
