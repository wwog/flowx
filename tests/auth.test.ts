import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'

function cookieFrom(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

test('flowx-auth: password login cookie authorises API requests when the token gate is off', async (t) => {
  const envName = 'FLOWX_TEST_AUTH_PASSWORD'
  process.env[envName] = 'correct horse battery staple'
  t.after(() => {
    delete process.env[envName]
  })

  const th = await startExampleHost({
    enabledPlugins: [...BASE_ENABLED, 'flowx-auth'],
    plugins: {
      'flowx-server': { tokenRequired: false },
      'flowx-auth': { passwordEnv: envName, cookieName: 'flowx_test_session' },
    },
  })
  t.after(async () => {
    await th.host.stop()
  })

  // With the built-in token gate disabled, the auth plugin's access check is
  // what protects both the API and the HTML shell.
  assert.equal((await fetch(`${th.base}/api/definitions`)).status, 401)
  assert.equal((await fetch(`${th.base}/`)).status, 401)
  assert.equal((await fetch(`${th.base}/auth/session`)).status, 401)

  const wrong = await fetch(`${th.base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'wrong' }),
  })
  assert.equal(wrong.status, 401)
  assert.equal(((await wrong.json()) as { error: { code: string } }).error.code, 'INVALID_CREDENTIALS')

  const login = await fetch(`${th.base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'correct horse battery staple' }),
  })
  assert.equal(login.status, 200)
  const setCookie = login.headers.get('set-cookie') ?? ''
  assert.match(setCookie, /flowx_test_session=/)
  assert.match(setCookie, /HttpOnly/i)
  assert.match(setCookie, /SameSite=Strict/i)
  const cookie = cookieFrom(login)

  const authorized = await fetch(`${th.base}/api/definitions`, { headers: { cookie } })
  assert.equal(authorized.status, 200)
  const html = await fetch(`${th.base}/`, { headers: { cookie } })
  assert.equal(html.status, 200)
  assert.match(await html.text(), /__FLOWX_BOOT__/)
  const session = await fetch(`${th.base}/auth/session`, { headers: { cookie } })
  assert.equal(session.status, 200)
  assert.deepEqual(await session.json(), { authenticated: true })

  const logout = await fetch(`${th.base}/auth/logout`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(logout.status, 200)
  assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/)
  // The old cookie is invalidated server-side, not just cleared in a browser.
  assert.equal((await fetch(`${th.base}/api/definitions`, { headers: { cookie } })).status, 401)
})

test('flowx-server: tokenRequired=false without access checks allows requests; access checks decide otherwise', async (t) => {
  const th = await startExampleHost({
    plugins: { 'flowx-server': { tokenRequired: false } },
  })
  t.after(async () => {
    await th.host.stop()
  })
  const response = await fetch(`${th.base}/api/definitions`)
  assert.equal(response.status, 200)
  const definitions = (await response.json()) as { definitions: Array<{ id: string }> }
  assert.ok(definitions.definitions.some((item) => item.id === 'chengdu-weather'))
})

test('flowx-auth without any password configuration does not add an access check', async (t) => {
  const originalWarn = console.warn
  let warned = ''
  console.warn = (...args: unknown[]) => {
    warned += args.map(String).join(' ')
  }
  t.after(() => {
    console.warn = originalWarn
  })
  const th = await startExampleHost({
    enabledPlugins: [...BASE_ENABLED, 'flowx-auth'],
    plugins: { 'flowx-server': { tokenRequired: false } },
  })
  t.after(async () => {
    await th.host.stop()
  })
  assert.match(warned, /flowx-auth is enabled but has no password/)
  // No access check was added, so with no checks and token gate off the
  // request is allowed (trust-proxy style).
  assert.equal((await fetch(`${th.base}/api/definitions`)).status, 200)
})
