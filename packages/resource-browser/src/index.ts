import type { Context } from '@flowx/kernel'
import { HttpError, objectBody } from '@flowx/server'
import { file, search } from './files.ts'
import { page } from './page.ts'
import { terminals } from './terminal.ts'

export const inject = ['server']

export function apply(ctx: Context) {
  const sessions = terminals()
  ctx.effect(() => sessions.dispose)
  ctx.server.route('POST', '/api/resources/:action', req => {
    if (req.headers['x-flowx-resource'] !== '1') {
      throw new HttpError(403, 'RESOURCE_HEADER', '请从资源浏览器访问')
    }
    const body = objectBody(req.body)
    switch (req.params.action) {
      case 'search': return search(body, req.signal)
      case 'file': return file(body, false)
      case 'save': return file(body, true)
      case 'page': return page(body.url, req.signal, req.listener ? undefined : ctx.server.address()?.port)
      case 'start': return sessions.start(body, req.signal)
      case 'read': return sessions.read(body, req.signal)
      case 'control': return sessions.control(body)
      default: throw new HttpError(404, 'RESOURCE_ACTION', '未知操作')
    }
  })
}
