declare module '@flowx/sdk' {
  interface NodeCalls {
    'workflow.call': {
      input: { definitionId: string; input?: unknown }
      output: {
        runId: string
        status: 'completed'
        output: unknown
      }
    }
  }
}

export {}
