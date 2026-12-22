import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { RuntimeMcp } from './provider.ts'

interface ToolResult { success: boolean; text: string }
export interface AgentTool {
  name: string
  label: string
  description: string
  inputSchema: Record<string, unknown>
  execute(args: unknown): ToolResult
}

export interface AsyncAgentTool extends Omit<AgentTool, 'execute'> {
  readOnly: boolean
  execute(args: unknown, signal: AbortSignal): Promise<ToolResult>
}
type Tool = AgentTool | AsyncAgentTool

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']

async function dispatch(tools: Tool[], method: string, params: Record<string, unknown>, signal: AbortSignal) {
  switch (method) {
    case 'initialize': {
      const version = versions.find(v => v === params.protocolVersion) ?? versions[0]
      return { result: {
        protocolVersion: version, capabilities: { tools: {} },
        serverInfo: { name: 'flowx_runtime', version: '0.1.0' },
        instructions: '需要 flowx 运行时信息时按需查询。不要读取数据库或日志。每轮最多查询 4 次运行摘要。',
      } }
    }
    case 'ping': return { result: {} }
    case 'tools/list':
      return { result: { tools: tools.map(tool => {
        const { name, label, description, inputSchema } = tool
        const readOnly = !('readOnly' in tool) || tool.readOnly
        return {
          name, title: label, description, inputSchema,
          annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: !readOnly },
        }
      }) } }
    case 'tools/call': {
      const tool = tools.find(t => t.name === params.name)
      if (!tool) return { error: { code: -32602, message: 'Unknown tool' } }
      const result = await tool.execute(params.arguments === undefined ? {} : params.arguments, signal)
      return { result: { isError: !result.success, content: [{ type: 'text', text: result.text }] } }
    }
    default: return { error: { code: -32601, message: 'Method not found' } }
  }
}

// Stateless Streamable HTTP. Each turn gets its own listener and credential.
export async function withRuntimeMcp(tools: Tool[], signal: AbortSignal, run: (server: RuntimeMcp) => Promise<void>) {
  signal.throwIfAborted()
  const authorization = 'Bearer ' + randomBytes(32).toString('hex')
  const lifetime = new AbortController()
  let host: string
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const fail = (status: number) => res.writeHead(status, { connection: 'close' }).end()
    if (req.headers.origin !== undefined || req.headers.host !== host) return fail(403)
    if (req.url !== '/mcp' || req.headers.authorization !== authorization) return fail(401)
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return fail(415)
    const version = req.headers['mcp-protocol-version']
    if (version && !versions.includes(String(version))) return fail(400)
    const reply = (value: object) => res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify({ jsonrpc: '2.0', ...value }))
    try {
      let bytes = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 16384) return fail(413)
        chunks.push(chunk)
      }
      if (signal.aborted || !server.listening) return fail(410)
      const message = JSON.parse(Buffer.concat(chunks).toString())
      const { jsonrpc, method, params = {}, id } = message ?? {}
      if (jsonrpc !== '2.0' || typeof method !== 'string' || !params || typeof params !== 'object' ||
          Array.isArray(params) || (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) {
        return reply({ id: null, error: { code: -32600, message: 'Invalid request' } })
      }
      if (id === undefined) return res.writeHead(202).end()
      const connection = new AbortController()
      res.once('close', () => connection.abort())
      const result = await dispatch(tools, method, params, AbortSignal.any([connection.signal, lifetime.signal, signal]))
      if (!res.destroyed) reply({ id, ...result })
    } catch {
      if (!res.destroyed) reply({ id: null, error: { code: -32700, message: 'Parse error' } })
    }
  })
  function close() {
    lifetime.abort()
    server.close()
    server.closeAllConnections()
  }
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    signal.throwIfAborted()
    signal.addEventListener('abort', close, { once: true })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('无法启动运行摘要 MCP 服务')
    host = '127.0.0.1:' + address.port
    await run({
      name: 'flowx_runtime', url: 'http://' + host + '/mcp', headers: { Authorization: authorization },
      labels: Object.fromEntries(tools.map(t => [t.name, t.label])),
    })
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}
