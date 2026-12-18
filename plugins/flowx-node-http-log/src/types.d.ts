declare module '@flowx/sdk' {
  interface NodeCalls {
    'http.fetch': {
      input: { url: string; headers?: Record<string, string>; timeoutMs?: number }
      output: {
        status: number
        ok: boolean
        text: string
        contentType: string | null
        json: unknown
      }
    }
    'log.print': {
      input: { message: string; level?: 'info' | 'warn' | 'error' }
      output: { printed: true; message: string }
    }
  }
}

export {}
