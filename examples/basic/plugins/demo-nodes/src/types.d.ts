declare module '@flowx/sdk' {
  interface NodeCalls {
    'demo.echo': { input: { text: string }; output: { text: string } }
    'demo.confirm': { input: { question: string }; output: boolean }
    'demo.check': { input: { ok: boolean; message?: string }; output: boolean }
  }
}

export {}
