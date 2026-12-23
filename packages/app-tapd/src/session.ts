import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import type { Connection, Connector, ScanGrant } from '@flowx/apps'
import { HttpError } from '@flowx/server'
import type { OpenBrowser, Browser } from './browser.ts'

const identity = '/api/aggregation/user_and_workspace_aggregation/get_user_and_workspace_basic_info?workspace_id=0&location=%2Ftapd_fe%2Fmy%2Fwork'
interface Identity {
  get_current_user_ret: { data: { user_id: string; user_nick: string } }
  my_workspaces: { data: { id: string; project_name: string }[] }
}

function expired() {
  return new HttpError(409, 'TAPD_EXPIRED', 'TAPD 登录已失效，请重新扫码')
}

async function profile(browser: Browser, expected?: string) {
  const data = await browser.call<Identity>({ op: 'request', path: identity })
  const user = data?.get_current_user_ret?.data
  const rows = data?.my_workspaces?.data
  if (!user?.user_id || !user.user_nick || (expected && String(user.user_id) !== expected)) throw expired()
  if (!Array.isArray(rows)) throw new Error('无法读取 TAPD 项目')
  const projects = rows.map(row => {
    if (!/^\d+$/.test(String(row.id)) || !row.project_name) throw new Error('无效的 TAPD 项目')
    return { site: '', key: String(row.id), name: row.project_name }
  })
  return { id: String(user.user_id), label: user.user_nick, projects }
}

type Profile = Awaited<ReturnType<typeof profile>>

export function webSession(ctx: Context, connector: Connector, open: OpenBrowser) {
  let active: { id: string; browser: Browser; ready?: ReturnType<typeof profile> } | undefined
  let invalid: string | undefined
  let idle: NodeJS.Timeout | undefined

  function close() {
    clearTimeout(idle)
    active?.browser.close()
    active = undefined
  }

  function touch() {
    clearTimeout(idle)
    idle = setTimeout(close, 120000).unref()
  }

  function restore(grant: ScanGrant) {
    let staged: string | undefined
    let verified = false
    const browser = open(grant.fields.cookies, cookies => {
      if (verified) ctx.apps.updateScanFields(connector, grant, { cookies })
      else staged = cookies
    })
    const ready = profile(browser, grant.fields.user).then(user => {
      if (staged) ctx.apps.updateScanFields(connector, grant, { cookies: staged })
      verified = true
      return user
    })
    return { browser, id: grant.sessionId, ready }
  }

  async function use<T>(grant: Connection, call: (browser: Browser, restored?: Profile) => Promise<T>, verify = false) {
    if (grant.method !== 'qr' || ctx.apps.savedScan(connector)?.sessionId !== grant.sessionId) throw expired()
    if (invalid === grant.sessionId && !verify) throw expired()
    if (active?.browser.closed) close()
    const session = active ??= restore(grant)
    if (session.id !== grant.sessionId) throw expired()
    touch()
    try {
      const restored = session.ready && await session.ready
      session.ready = undefined
      if (active !== session) throw expired()
      return await call(session.browser, restored)
    } catch (error) {
      if (active === session) {
        if (error instanceof HttpError && error.code === 'TAPD_EXPIRED') invalid = session.id
        // A rejected operation must not tear down unrelated requests in this session.
        if (session.ready || invalid === session.id || session.browser.closed) close()
      }
      throw error
    }
  }

  const qr: NonNullable<Connector['qr']> = {
    scanner: '企业微信',
    hint: '扫码后可同步项目、查看和更新缺陷。需求和任务请用个人令牌。',
    async start({ signal }) {
      let state = ''
      let bound: ScanGrant | undefined
      const browser = open(undefined, cookies => {
        if (bound) ctx.apps.updateScanFields(connector, bound, { cookies })
        else state = cookies
      })
      const cancel = () => browser.close()
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const image = await browser.call<string>({ op: 'scan' })
        return {
          image, expires: Date.now() + 180000,
          async poll() {
            const status = await browser.call<0 | 1 | 2>({ op: 'poll' })
            if (status !== 2) return status
            const user = await profile(browser)
            if (!state) throw expired()
            const grant: ScanGrant = { method: 'qr', sessionId: randomUUID(), label: user.label,
              resourceIds: [], fields: { user: user.id, cookies: state } }
            return {
              grant,
              finish(connected) {
                signal.removeEventListener('abort', cancel)
                if (!connected) return cancel()
                bound = grant
                invalid = undefined
                active = { id: grant.sessionId, browser }
                touch()
              },
            }
          },
        }
      } catch (error) {
        signal.removeEventListener('abort', cancel)
        cancel()
        throw error
      }
    },
    async probe(grant) {
      await use(grant, async (browser, restored) => restored ?? profile(browser, grant.fields.user), true)
      invalid = undefined
    },
    async profile(grant) {
      return { label: grant.label, unverified: grant.sessionId === invalid }
    },
  }
  ctx.effect(() => close)
  return {
    qr, close,
    projects(grant: Connection) {
      if (grant.method !== 'qr') throw expired()
      return use(grant, async (browser, restored) => (restored ?? await profile(browser, grant.fields.user)).projects)
    },
    request<T>(grant: Connection, path: string, body?: object) {
      return use(grant, browser => browser.call<T>({ op: 'request', path, body }))
    },
    write(grant: Connection, path: string, body: object, signal: AbortSignal) {
      return use(grant, browser => {
        signal.throwIfAborted()
        if (!ctx.apps.isCurrent('tapd', grant)) throw expired()
        return browser.call<void>({ op: 'request', path, body, write: true })
      })
    },
  }
}

export type WebSession = ReturnType<typeof webSession>
