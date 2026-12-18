declare module '@flowx/sdk' {
  interface NodeCalls {
    bash: {
      input: {
        command: string
        cwd?: string
        env?: Record<string, string>
        timeoutMs?: number
      }
      output: {
        command: string
        exitCode: number | null
        signal: string | null
        stdout: string
        stderr: string
        ok: boolean
        durationMs: number
      }
    }
  }
}

export {}
