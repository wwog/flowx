import { timingSafeEqual } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { FlowxError } from '@flowx/sdk'
import { HttpError, HttpResult, type FlowxRequest } from '@flowx/server'
import type { TriggersService } from '@flowx/triggers'

export interface WebhookHook {
  /** Unique id inside this plugin config; also the default route name. */
  id: string
  /** Route path, defaults to /hooks/<id>. Must start with "/". */
  path?: string
  /** `start` (default) creates a run; `resume` resolves a wait. */
  action?: 'start' | 'resume'
  /** Required for action=start. */
  definitionId?: string
  title?: string
  description?: string
  /**
   * Shared secret checked against the x-flowx-secret header or the
   * flowx_secret query parameter.  Prefer `secretEnv`.
   */
  secret?: string
  secretEnv?: string
  /**
   * Fixed merge base for start input.  If both this and the JSON body are
   * plain objects they are shallow-merged with the body winning.
   */
  input?: unknown
}

export interface TriggerWebhookConfig {
  hooks?: WebhookHook[]
}

function safeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function mapFlowxError(error: unknown): HttpError {
  if (error instanceof HttpError) return error
  if (error instanceof FlowxError) {
    const notFound = new Set(['DEFINITION_NOT_FOUND', 'RUN_NOT_FOUND', 'WAIT_NOT_FOUND'])
    const conflict = new Set(['INVALID_STATE', 'WAIT_ALREADY_RESOLVED'])
    const status = notFound.has(error.code) ? 404 : conflict.has(error.code) ? 409 : 400
    return new HttpError(status, error.code, error.message)
  }
  return new HttpError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : String(error))
}

function mergeStartInput(fixed: unknown, body: unknown): unknown {
  if (body === undefined) return fixed === undefined ? {} : fixed
  const isPlain = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  if (isPlain(fixed) && isPlain(body)) return { ...fixed, ...body }
  return body
}

function normalizePath(value: string): string {
  return value.startsWith('/') ? value : `/${value}`
}

export const inject = ['server', 'workflows']

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as TriggerWebhookConfig
  const hooks = config.hooks ?? []
  if (!Array.isArray(hooks)) throw new Error('trigger-webhook config.hooks must be an array')

  const seenIds = new Set<string>()
  const seenPaths = new Set<string>()
  const triggers = ctx.get<TriggersService>('triggers')

  for (const hook of hooks) {
    if (!hook || typeof hook.id !== 'string' || hook.id.length === 0) {
      throw new Error('every trigger-webhook hook needs a non-empty id')
    }
    if (seenIds.has(hook.id)) throw new Error(`duplicate trigger-webhook hook id "${hook.id}"`)
    seenIds.add(hook.id)

    const action = hook.action ?? 'start'
    if (action !== 'start' && action !== 'resume') {
      throw new Error(`trigger-webhook hook "${hook.id}" has invalid action "${String(action)}"`)
    }
    if (action === 'start' && (typeof hook.definitionId !== 'string' || hook.definitionId.length === 0)) {
      throw new Error(`trigger-webhook hook "${hook.id}" needs definitionId for action=start`)
    }
    const path = normalizePath(hook.path ?? `/hooks/${hook.id}`)
    if (seenPaths.has(path)) {
      throw new Error(`trigger-webhook path "${path}" is registered by more than one hook`)
    }
    seenPaths.add(path)

    let secret: string | undefined = hook.secret
    if (hook.secretEnv !== undefined) {
      const fromEnv = process.env[hook.secretEnv]
      if (typeof fromEnv !== 'string' || fromEnv.length === 0) {
        throw new Error(
          `trigger-webhook hook "${hook.id}" needs environment variable ${hook.secretEnv}`,
        )
      }
      secret = fromEnv
    }

    const handler = async (request: FlowxRequest): Promise<HttpResult> => {
      if (secret !== undefined) {
        const header = request.headers['x-flowx-secret']
        const fromHeader = Array.isArray(header) ? header[0] : header
        const candidate = fromHeader ?? request.query.get('flowx_secret') ?? ''
        if (!safeEquals(candidate, secret)) {
          throw new HttpError(401, 'UNAUTHORIZED', 'invalid webhook secret')
        }
      }
      try {
        if (action === 'start') {
          const input = mergeStartInput(hook.input, request.body)
          const result = await ctx.workflows.start(hook.definitionId!, input, {
            trigger: { plugin: 'trigger-webhook', hook: hook.id },
          })
          return HttpResult.json({ ok: true, runId: result.runId }, { status: 202 })
        }
        const body = request.body
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
          throw new HttpError(400, 'BAD_REQUEST', 'resume webhook needs a JSON object { waitId, payload }')
        }
        const { waitId, payload } = body as { waitId?: unknown; payload?: unknown }
        if (typeof waitId !== 'string' || waitId.length === 0) {
          throw new HttpError(400, 'BAD_REQUEST', 'waitId is required')
        }
        const result = await ctx.workflows.resume(waitId, payload)
        return HttpResult.json({ ok: true, runId: result.runId }, { status: 202 })
      } catch (error) {
        throw mapFlowxError(error)
      }
    }

    // Webhooks are called by external systems that do not hold the flowx
    // token, so the route itself is public; the optional secret (above) is
    // the endpoint's own authentication.
    ctx.server.route('POST', path, handler, { public: true })

    triggers?.register({
      name: `webhook.${hook.id}`,
      title: hook.title ?? `Webhook ${hook.id}`,
      description: hook.description ?? `POST ${path} → ${action}${action === 'start' ? ` ${hook.definitionId}` : ''}`,
      plugin: 'trigger-webhook',
      config: {
        path,
        action,
        ...(action === 'start' ? { definitionId: hook.definitionId } : {}),
        hasSecret: secret !== undefined,
      },
    })
  }
}
