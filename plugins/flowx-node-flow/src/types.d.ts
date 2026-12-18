declare module '@flowx/sdk' {
  interface NodeCalls {
    'flow.if': {
      input: {
        left?: unknown
        operator?: 'truthy' | 'falsy' | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains'
        right?: unknown
      }
      output: { result: boolean }
    }
    'flow.loop': {
      input: {
        count?: number | string
        maxIterations?: number
      }
      output: { results: unknown[]; count: number }
    }
    'flow.foreach': {
      input: {
        items: unknown[] | string
        maxIterations?: number
      }
      output: { results: unknown[]; count: number }
    }
  }
}

export {}
