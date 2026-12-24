import { join } from 'node:path'
import type { Context } from '@flowx/kernel'
import type { DefinitionsService, RecentRun, RunStore } from '@flowx/runtime'
import { HttpError } from '@flowx/server'
import type { AgentTool } from './mcp.ts'
import { pluginSourceDir } from './store.ts'

const pluginGuide = (dataDir: string) => [
  '创建或更新独立的 flowx 外部插件。需求为空先询问。只按需查接口，不扫描数据目录或读取凭据。',
  `源码放在 ${JSON.stringify(pluginSourceDir(dataDir))}/<name>，自带依赖，无链接。勿直接写安装目录 ${JSON.stringify(join(dataDir, 'plugins'))}。`,
  'plugin.json 示例 {"name":"my-plugin","version":"0.1.0","entry":"./index.mjs","hotReload":true}。纯页面用 client 代替 entry，也可混合。',
  '导出 inject 服务名数组和同步 apply(ctx, config)。热加载可注入 nodes、server、apps、definitions、workflows。注册资源使用 register、route、provide、effect，effect 返回同步清理函数。',
  '节点用 ctx.nodes.register({name,title,description,input,output,effect,execute})。自带 Zod 4，返回 JSON，尊重 exec.signal。effect 选 pure、idempotent 或 external，不设 builtin。',
  '页面注入 slots、shell，用 ctx.shell.registerPage({id,label,icon,order}, view)，view 返回 DOM 或 {node,dispose}。',
  '业务数据、配置、偏好、草稿及持久缓存统一走运行时 ctx.storage，禁止 localStorage、sessionStorage、IndexedDB、Cookie、Cache API 等浏览器存储。按插件名保存 JSON，get(key)、set(key, value)、delete(key)、entries()，主机同步调用，页面使用 await。主机与页面分区独立，凭据只留在主机，共享业务数据走主机 API。',
  '插件测试代码只能放在该插件自己的源码目录内。用 flowx_plugins 检查并用模拟输入测试。测试无沙箱。按用户要求安装或重载，遵守项目权限。',
].join('\n')

const create = { name: '/创建插件', hint: '按 flowx 插件规范实现需求' }
export const commands = [create]

export function isPluginCommand(text: string) {
  return text.split(/\s+/, 1)[0] === create.name
}

export function expandCommand(text: string, dataDir: string) {
  if (!isPluginCommand(text)) return text
  return pluginGuide(dataDir) + '\n\n用户需求\n' + (text.slice(create.name.length).trim() || '请先询问我的需求。')
}

function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_AGENT_QUERY', message)
}

function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid('数量须为 ' + min + ' 到 ' + max + ' 的整数')
  }
  return value
}

function term(value: unknown, max: number) {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid('查询条件为空或过长')
  return value.trim()
}

function summarize(rows: RecentRun[], limit: number, definitionId?: string) {
  const counts = { running: 0, waiting: 0, retry_wait: 0, completed: 0, failed: 0, cancelled: 0, interrupted: 0 }
  let completedMs = 0
  for (const row of rows) {
    counts[row.status]++
    if (row.status === 'completed') completedMs += Date.parse(row.updatedAt) - Date.parse(row.createdAt)
  }
  return {
    definitionId, latestBy: 'createdAt', limit, sampled: rows.length, counts,
    meanCompletedMs: counts.completed ? Math.round(completedMs / counts.completed) : null,
    oldestStart: rows.at(-1)?.createdAt, newestStart: rows[0]?.createdAt,
    recent: rows.slice(0, 3).map(row => ({
      definitionId: row.definitionId?.slice(0, 128), status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
    })),
  }
}

export function runtimeTools(ctx: Context, live: () => boolean) {
  const tools: AgentTool[] = []
  let remaining = 4
  let bytes = 8192
  function add(name: string, label: string, description: string, properties: Record<string, unknown>,
    read: (args: Record<string, unknown>) => unknown) {
    tools.push({
      name, label, description,
      inputSchema: { type: 'object', properties, additionalProperties: false },
      execute(args) {
        try {
          if (!live() || remaining-- <= 0 || bytes <= 0) invalid('本轮查询已结束或达到上限')
          if (!args || typeof args !== 'object' || Array.isArray(args) ||
              Object.keys(args).some(k => !Object.hasOwn(properties, k))) invalid('查询参数不受支持')
          const result = JSON.stringify(read(args as Record<string, unknown>))
          const size = Buffer.byteLength(result)
          if (size > Math.min(bytes, 4096)) invalid('摘要过长，请缩小查询范围')
          bytes -= size
          return { success: true, text: result }
        } catch (e) {
          return { success: false, text: e instanceof HttpError ? e.message : '无法读取运行摘要' }
        }
      },
    })
  }
  const definitions = ctx.get<DefinitionsService>('definitions')
  const store = ctx.get<RunStore>('runStore')
  if (definitions?.catalog) add('flowx_workflows', '查询工作流数量和匹配项',
    '默认计数。query 搜 ID 或标题，limit 最多 5 项。',
    { query: { type: 'string', maxLength: 64 }, limit: { type: 'integer', minimum: 0, maximum: 5 } },
    args => {
      const query = term(args.query, 64) ?? ''
      const limit = integer(args.limit, query ? 5 : 0, 0, 5)
      const result = definitions.catalog!(query, limit)
      return { total: result.total, workflows: result.workflows.slice(0, limit).map(row => ({
        id: row.id.slice(0, 128), title: row.title?.slice(0, 64), triggersEnabled: row.triggersEnabled,
      })) }
    })
  if (store?.recentRuns) add('flowx_run_history', '统计近期执行情况',
    '统计最近执行状态与成功耗时，默认 20 次，最多 50 次。',
    { definitionId: { type: 'string', maxLength: 128 }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
    args => {
      const id = term(args.definitionId, 128)
      const limit = integer(args.limit, 20, 1, 50)
      return summarize(store.recentRuns!(limit, id).slice(0, limit), limit, id)
    })

  return tools
}
