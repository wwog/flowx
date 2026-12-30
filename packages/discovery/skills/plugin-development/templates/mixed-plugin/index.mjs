export const inject = ['server']
export function apply(ctx) {
  ctx.server.route('GET', '/api/my-greeting', () => ({ message: ctx.storage.get('message') ?? null }))
}
