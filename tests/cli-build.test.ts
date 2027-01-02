import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test, { type TestContext } from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { festivalArtwork } from '../packages/festivals/src/artwork.ts'
import { assembleCli } from '../scripts/build-cli.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'

const archive = process.env.FLOWX_CLI_ARCHIVE
const desktop = process.env.FLOWX_DESKTOP_APP

// Exercise the unmodified release host over HTTPS without a real account or an external request.
async function jiraFixture(t: TestContext, dir: string) {
  const cert = join(dir, 'jira.pem')
  const key = join(dir, 'jira.key')
  const config = join(dir, 'jira.cnf')
  writeFileSync(config, '[req]\ndistinguished_name=dn\n[dn]\n[extensions]\nsubjectAltName=IP:127.0.0.1\n')
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-config', config, '-extensions', 'extensions', '-keyout', key, '-out', cert],
  { stdio: 'pipe' })
  const account = 'user@example.org'
  const token = 'fixture-token'
  const authorization = 'Basic ' + Buffer.from(account + ':' + token).toString('base64')
  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
    if (req.url !== '/rest/api/2/myself' || req.headers.authorization !== authorization) {
      res.writeHead(401).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ displayName: 'Jira tester' }))
  })
  t.after(() => { server.close() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return { cert, binding: { url: 'https://127.0.0.1:' + address.port, account, token } }
}

test('macOS distribution offers Jira binding and runs the workbench, probes and JS workers', {
  skip: !desktop && !archive && process.platform !== 'darwin',
  timeout: 30000,
}, async t => {
  const dir = makeTempDir('cli-build-')
  const bundle = desktop ? join(desktop, 'Contents/Resources/cli') : join(dir, 'Flowx CLI')
  if (desktop) {
    assert.ok(existsSync(join(bundle, 'flowx')), 'Missing desktop host in ' + desktop)
  } else if (archive) {
    execFileSync('tar', ['-xzf', archive, '-C', dir])
    renameSync(join(dir, 'cli'), bundle)
  } else {
    await assembleCli(bundle)
  }
  const cli = join(bundle, 'flowx')
  const node = desktop ? join(desktop, 'Contents/MacOS/flowx') : join(bundle, 'bin/node')
  const runtime = desktop ? { ELECTRON_RUN_AS_NODE: '1' } : {}
  if (desktop) assert.ok(!existsSync(join(bundle, 'bin/node')))
  const arch = process.env.FLOWX_EXPECT_ARCH
  if (arch) {
    assert.equal(arch, 'arm64')
    assert.equal(execFileSync(node, ['-p', 'process.arch'], { encoding: 'utf8', env: runtime }).trim(), arch)
    if (desktop) {
      const app = join(desktop, 'Contents/MacOS/flowx')
      assert.equal(execFileSync('lipo', ['-archs', app], { encoding: 'utf8' }).trim(), arch)
      assert.equal(execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-',
        join(desktop, 'Contents/Info.plist')], { encoding: 'utf8' }).trim(), manifest.version)
    }
  }
  const fixture = await jiraFixture(t, dir)
  const options = { cwd: dir, env: {
    PATH: '/usr/bin:/bin', FLOWX_APP_DATA_DIR: join(dir, 'User Data'), NODE_EXTRA_CA_CERTS: fixture.cert,
  } }
  assert.equal(execFileSync(cli, ['--version'], { ...options, encoding: 'utf8' }).trim(), 'flowx ' + manifest.version)
  assert.ok(!existsSync(join(bundle, 'plugins/flowx-apps/oauth-clients.json')))
  const skills = join(bundle, 'node_modules/@flowx/discovery/skills')
  assert.ok(existsSync(join(bundle, 'plugins/flowx-discovery/plugin.json')))
  const guard = join(bundle, 'node_modules/@flowx/agent-codex/src/command-hook.js')
  const checked = spawnSync(node, [guard], { ...options, env: { ...options.env, ...runtime }, input: JSON.stringify({
    hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf sample' },
  }) })
  assert.equal(checked.status, 2, checked.stderr?.toString())
  assert.match(readFileSync(join(skills, 'workflow-development/SKILL.md'), 'utf8'), /workflow\.validate/)
  assert.ok(existsSync(join(skills, 'plugin-development/templates/page-plugin/client.js')))
  assert.match(readFileSync(join(skills, 'plugin-development/references/i18n.md'), 'utf8'), /locale\/change/)
  assert.match(readFileSync(join(skills, 'plugin-development/templates/node-plugin/client.js'), 'utf8'), /export const translate/)
  assert.ok(!existsSync(join(bundle, 'data')))
  assert.ok(!existsSync(join(bundle, 'index.jsonl')))
  const plugin = join(dir, 'probe')
  mkdirSync(plugin)
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({
    name: 'probe', version: '1', entry: './index.mjs', client: './client.js',
  }))
  writeFileSync(join(plugin, 'index.mjs'), 'export function apply() {}')
  writeFileSync(join(plugin, 'client.js'), 'export function apply() {}')
  const probe = execFileSync(cli, ['plugin', 'test', plugin], { ...options, encoding: 'utf8' })
  assert.equal(JSON.parse(probe).phase, 'tested')

  const home = join(dir, 'home')
  execFileSync(cli, ['start', '--managed'], {
    cwd: dir, env: { PATH: options.env.PATH, HOME: home }, input: '', timeout: 10000,
  })
  assert.ok(existsSync(join(home, 'Library/Application Support/Flowx-App/data/flowx.db')))
  const data = join(options.env.FLOWX_APP_DATA_DIR, 'data')
  mkdirSync(join(data, 'workflows'), { recursive: true })
  const extension = join(data, 'plugins', 'local-page')
  mkdirSync(join(extension, 'client.modules'), { recursive: true })
  writeFileSync(join(extension, 'plugin.json'), JSON.stringify({ name: 'local-page', version: '1', client: './client.js' }))
  writeFileSync(join(extension, 'client.js'), "export { apply } from './client.modules/page.js'")
  writeFileSync(join(extension, 'client.modules/page.js'), "export function apply() { return 'external-client' }")
  writeSteps(join(data, 'workflows'), 'run', ['js', { code: 'return { value: 42 }' }])
  async function start(withDesktop = false) {
    const child = spawn(cli, ['start', '--managed'], {
      ...options, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      env: { ...options.env, ...(withDesktop && { FLOWX_DESKTOP_TAPD_FD: '3' }) },
    })
    const done = once(child, 'exit')
    t.after(() => { if (child.exitCode === null) child.kill() })
    let log = ''
    child.stderr.on('data', chunk => { log += chunk })
    const lines = createInterface({ input: child.stdout })
    for await (const line of lines) {
      if (!line.startsWith('FLOWX_READY ')) continue
      const url = line.slice('FLOWX_READY '.length)
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
      return { url, async stop() {
        child.stdin.end()
        assert.deepEqual(await done, [0, null], log)
      } }
    }
    throw new Error('Missing readiness message: ' + log)
  }
  const first = await start()
  const html = await (await fetch(first.url)).text()
  assert.match(html, /"@flowx\/client-modules\/ui":"\/flowx\/vendor\/common\.js"/)
  const vendors = [...html.matchAll(/rel="modulepreload" href="\/flowx\/vendor\/([^"]+)"/g)]
  assert.deepEqual(vendors.map(match => match[1]).sort(), ['common.js', 'react.js'])
  const entries = [...html.matchAll(/rel="modulepreload" href="(\/flowx\/client\/[^"]+)"/g)]
  for (const name of ['ui-workbench', 'flowx-agent', 'local-page']) {
    const entry = entries.find(match => match[1]!.startsWith('/flowx/client/' + name + '/'))?.[1]
    assert.ok(entry, name)
    const response = await fetch(first.url + entry, { redirect: 'error' })
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.doesNotMatch(body, /from\s*['"]\.\//)
    if (name === 'local-page') assert.match(body, /external-client/)
    if (name === 'ui-workbench') assert.match(body, /import\("\.\/_chunks\/workbench-/)
    if (name !== 'local-page') {
      const rev = entry.split('/')[4]
      const bundleFile = join(bundle, 'node_modules/@flowx/client-modules/bundles', rev + '.json')
      assert.equal(JSON.parse(readFileSync(bundleFile, 'utf8'))['client.js'], body)
    }
  }
  const terminal = async (action: string, body: object) => fetch(first.url + '/api/resources/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-flowx-resource': '1' }, body: JSON.stringify(body),
  })
  const opened = await terminal('start', { cwd: dir, cols: 80, rows: 24 })
  assert.equal(opened.status, 200)
  const { id } = await opened.json()
  assert.ok(id)
  assert.equal((await terminal('control', { id, action: 'close' })).status, 200)
  const calendar = async (url: string) => (await fetch(url + '/api/festivals')).json()
  assert.equal((await calendar(first.url)).preview, null)
  const selection = await fetch(first.url + '/api/festivals/preview', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'spring' }),
  })
  assert.equal(selection.status, 200)
  const preview = (await calendar(first.url)).preview
  assert.equal(preview.id, 'spring')
  assert.ok(Number.isSafeInteger(preview.selectedAt))
  for (const image of ['agent/mascot.webp', ...festivalArtwork.map(file => 'festivals/' + file)]) {
    const art = await fetch(first.url + '/api/' + image)
    assert.equal(art.headers.get('content-type'), 'image/webp')
    assert.equal(Buffer.from(await art.arrayBuffer()).toString('ascii', 8, 12), 'WEBP')
  }
  const getJira = async (url: string) => {
    const apps = await (await fetch(url + '/api/apps')).json()
    return apps.find((app: { id: string }) => app.id === 'jira')
  }
  const catalog = await (await fetch(first.url + '/api/apps')).json()
  for (const id of ['jira', 'tapd', 'weixin', 'codex', 'github']) {
    const app = catalog.find((item: { id: string }) => item.id === id)
    assert.equal(app.icon, '/api/apps/' + id + '/icon')
    const image = await fetch(first.url + app.icon)
    if (id === 'github') {
      assert.equal(app.device, true)
      assert.equal(app.oauth, true)
      assert.ok(!app.token)
    }
    if (id === 'jira' || id === 'tapd' || id === 'github') {
      assert.equal(image.headers.get('content-type'), 'image/svg+xml')
      assert.match(await image.text(), /^<svg\b[^>]*viewBox=/)
    } else {
      assert.equal(image.headers.get('content-type'), 'image/png')
      const png = Buffer.from(await image.arrayBuffer())
      assert.equal(png.toString('ascii', 1, 4), 'PNG')
      assert.ok(png.readUInt32BE(16) >= 256 && png.readUInt32BE(20) >= 256)
    }
  }
  const tapd = catalog.find((app: { id: string }) => app.id === 'tapd')
  assert.ok(!tapd.qr && tapd.token, 'Managed CLI alone has no desktop plugin channel')
  assert.ok(!existsSync(join(bundle, 'plugins/flowx-app-tapd/native')))
  const jira = await getJira(first.url)
  assert.equal(jira.status, 'disconnected')
  assert.equal(jira.view, 'projects')
  assert.equal(jira.oauth, false)
  assert.ok(jira.token, 'A clean distribution must offer Jira token binding without private OAuth credentials')
  assert.deepEqual(jira.token.fields.map((field: { name: string }) => field.name), ['url', 'account'])
  const binding = await fetch(first.url + '/api/apps/jira/bind', {
    method: 'POST', headers: { 'X-Flowx-Apps': '1', 'content-type': 'application/json' },
    body: JSON.stringify(fixture.binding),
  })
  assert.equal(binding.status, 200, await binding.text())
  assert.equal((await getJira(first.url)).status, 'connected')
  for (const path of ['/', '/flowx/client-kernel.js', '/flowx/vendor/react.js', '/flowx/client/ui-shell.js',
    '/flowx/client/flowx-apps.js', '/flowx/client/ui-projects.js', '/flowx/client/flowx-festivals.js',
    '/flowx/client/flowx-media-preview.js']) {
    const response = await fetch(first.url + path)
    assert.equal(response.status, 200, path)
    assert.ok((await response.text()).length)
  }
  const { runId } = await (await fetch(first.url + '/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ definitionId: 'run' }),
  })).json()
  const get = async (url: string) => (await (await fetch(url + '/api/runs/' + runId)).json()).run
  for (let i = 0; i < 100 && (await get(first.url)).status === 'running'; i++) await sleep(20)
  assert.deepEqual((await get(first.url)).output, { value: 42 })
  await first.stop()
  const second = await start(true)
  assert.deepEqual((await calendar(second.url)).preview, preview)
  const intro = await fetch(second.url + '/api/festivals/intro', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preview: true }),
  })
  assert.deepEqual(await intro.json(), { play: true })
  const apps = await (await fetch(second.url + '/api/apps')).json()
  const connectedDesktop = apps.find((app: { id: string }) => app.id === 'tapd')
  assert.ok(connectedDesktop.qr && connectedDesktop.token)
  assert.equal(second.url, first.url)
  assert.equal((await getJira(second.url)).workspaces[0].account, 'Jira tester')
  assert.equal((await get(second.url)).status, 'completed')
  await second.stop()
  assert.equal(existsSync(join(bundle, 'data')), false)
})
