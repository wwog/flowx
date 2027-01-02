import assert from 'node:assert/strict'

// Check individual properties with strict identity, including DOM getters and
// optional fields. A deep subset comparison would also accept copied objects.
export function expectFields<T extends object>(actual: T, expected: Partial<Record<keyof T, unknown>>) {
  for (const key of Object.keys(expected) as (keyof T)[]) {
    assert.equal(actual[key], expected[key], String(key))
  }
}

export function expectLength(items: ArrayLike<unknown>, length: number, message?: string) {
  assert.equal(items.length, length, message)
}
