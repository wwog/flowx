declare module '@flowx/sdk' {
  interface NodeCalls {
    delay: {
      input: { durationMs: number }
      output: { durationMs: number }
    }
  }
}

export {}
