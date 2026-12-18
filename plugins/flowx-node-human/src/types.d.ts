declare module '@flowx/sdk' {
  interface NodeCalls {
    'human.confirm': {
      input: { question: string }
      output: boolean
    }
  }
}

export {}
