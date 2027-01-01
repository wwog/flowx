/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('market cards stay visible in collapsed Agent replies and install only the reviewed market revision', async t => {
  const mount = setupClient(t, { unmountMs: 20 })
  const stream = windowStream(t)
  const repo = { id: 'custom', url: 'https://example.org/market.git', ref: 'main', dir: 'extras' }
  const project = { id: 'p', name: 'flowx', cwd: '/work/flowx', self: true, bindings: {} }
  const name = 'sample-weather'
  const chat = { id: 'c', project: project.id, title: '天气', provider: 'fixture', mode: 'ask', channel: '微信', connected: true }
  const refresh = () => stream().emit('refresh', {})
  const card = (repositoryId: string, canInstall = true) => ({
    id: 'card-' + repositoryId, type: 'card', text: '城市天气', card: {
      kind: 'marketplace', title: '城市天气', data: { name, repositoryId, version: '1', canInstall, description: '<b>天气预报</b>' },
    },
  })
  const turn = { id: 'one', status: 'completed', input: { text: '安装城市天气', images: [] }, items: [
    { id: 'tool', type: 'activity', text: '搜索 Flowx 能力', status: 'completed' },
    card(repo.id), card('flowx', false), { id: 'final', type: 'message', text: '请选择插件。' },
  ] }
  const plugin = { name, version: '1', enabled: true, dir: '/plugins/weather', hotReloadable: true }
  let removed = false
  let installed = false
  let previews = 0
  let attempts = 0
  let revision = 'cached'
  const catalogReads: string[] = []
  const firstRead = Promise.withResolvers<void>()
  const localIcon = 'data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64')
  const remoteIcon = 'https://example.org/weather.png'
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/flowx/storage/flowx-agent?key=view') return Response.json({})
    if (path === '/api/agent') return Response.json({ projects: [project], chats: [], tasks: [], channels: [chat],
      providers: [{ id: chat.provider, name: 'Fixture', modes: [{ id: 'ask', name: 'Ask', policy: 'ask' }] }] })
    if (path.startsWith('/api/agent/models/fixture')) return Response.json([])
    if (path === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (path === '/api/marketplace/updates') return Response.json({ count: 0, repositories: {}, plugins: [],
      installed: installed ? { [name]: '1' } : {}, catalogs: [
        { repository: { id: 'flowx' }, revision: 'builtin' },
        ...removed ? [] : [{ repository: repo, revision }],
      ] })
    if (path === '/api/marketplace/repositories/custom/plugins') {
      catalogReads.push('custom')
      await firstRead.promise
      return Response.json({ revision, plugins: [{ name: 'other', image: remoteIcon },
        { name, image: revision === 'cached' ? localIcon : remoteIcon,
          platformError: revision === 'restricted' ? '仅支持 linux-x64' : undefined }] })
    }
    if (path === '/api/marketplace/repositories/flowx/plugins') {
      catalogReads.push('flowx')
      return Response.json({ revision: 'builtin', plugins: [{ name, image: remoteIcon }] })
    }
    paths.push(path)
    if (path === '/api/marketplace/repositories/custom/preview') {
      previews++
      assert.deepEqual(JSON.parse(String(init.body)), { revision, name })
      return Response.json({ plugin, registrations: { nodes: ['weather.get'] }, revision: 'reviewed',
        source: 'git', fingerprint: 'checked' })
    }
    if (path === '/api/marketplace/repositories/custom/install') {
      attempts++
      assert.deepEqual(JSON.parse(String(init.body)), { revision: 'reviewed', name, fingerprint: 'checked' })
      if (attempts === 1) return Response.json({ error: { message: '仓库已更新' } }, { status: 409 })
      installed = true
      return Response.json({ plugin, restartRequired: true })
    }
    throw Error(path)
  })
  const kernel = await mount(['flowx-marketplace', 'flowx-agent', 'flowx-plugins', 'ui-shell'])
  kernel.get('shell').navigate('personal', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const firstIcon = '.fx-market-card:first-of-type > img'
  const secondIcon = '.fx-market-card + .fx-market-card > img'
  const button = await waitFor(() => find('.fx-market-card button')?.textContent === '安装' && find('.fx-market-card button'))
  const thread = find('.ag-messages')
  thread.scrollTop = 134
  const remote = await waitFor(() => find(secondIcon))
  assert.equal(remote.getAttribute('src'), remoteIcon)
  assert.equal(remote.getAttribute('referrerpolicy'), 'no-referrer')
  assert.equal(remote.getAttribute('loading'), 'lazy')
  assert.ok(find('.fx-market-card > svg'))
  firstRead.resolve()
  const icon = await waitFor(() => find(firstIcon))
  assert.equal(icon.getAttribute('src'), localIcon)
  assert.equal(icon.getAttribute('alt'), '')
  remote.dispatchEvent(new window.Event('error'))
  await waitFor(() => find('.fx-market-card + .fx-market-card > svg'))
  assert.equal(find(secondIcon), null)
  assert.equal(document.querySelectorAll('.fx-market-card').length, 2)
  assert.match(find('.fx-market-card').textContent!, /城市天气.*<b>天气预报<\/b>.*example.org/)
  assert.equal(find('.fx-market-card b'), null)
  find('.ag-steps').click()
  await waitFor(() => find('.ag-process'))
  assert.equal(document.querySelectorAll('.fx-market-card').length, 2)
  assert.equal(find('.ag-process .fx-market-card'), null)
  assert.equal(find('.fx-market-card button'), button)
  find('.fx-market-card + .fx-market-card button').click()
  assert.deepEqual(paths, [])
  async function preview() {
    button.click()
    button.click()
    const modal = await waitFor(() => find('dialog.fx-modal'))
    assert.match(modal.textContent!, /example.org.*reviewed.*weather.get/)
  }
  await preview()
  find('dialog footer button').click()
  await waitFor(() => button.textContent === '安装')
  assert.equal(previews, 1)
  assert.equal(attempts, 0)
  await preview()
  find('dialog .fx-btn-primary').click()
  await waitFor(() => find('.fx-market-card [role=alert]')?.textContent === '仓库已更新')
  await preview()
  find('dialog .fx-btn-primary').click()
  await waitFor(() => button.textContent === '已安装')
  assert.match(find('.fx-market-card').textContent!, /重启 Flowx 后生效/)
  assert.equal(attempts, 2)
  assert.equal(previews, 3)
  assert.equal(find('.fx-market-card button'), button)
  assert.equal(find(firstIcon), icon)
  assert.deepEqual(catalogReads.sort(), ['custom', 'flowx'])
  assert.equal(thread.scrollTop, 134)
  installed = false
  revision = 'newer'
  kernel.emit('invalidate', 'marketplace')
  await waitFor(() => button.textContent === '安装')
  await waitFor(() => find(firstIcon)?.getAttribute('src') === remoteIcon)
  assert.deepEqual(catalogReads, ['custom', 'flowx', 'custom'])
  button.click()
  await waitFor(() => find('dialog.fx-modal'))
  chat.connected = false
  refresh()
  await waitFor(() => !find('dialog.fx-modal') && find('.fx-market-card button').textContent === '只读')
  find('.fx-market-card button').click()
  assert.equal(attempts, 2)
  assert.equal(previews, 4)
  await waitFor(() => find('.ag-disconnected'))
  assert.equal(find('.fx-market-card button').textContent, '只读')
  chat.connected = true
  refresh()
  await waitFor(() => find('.fx-market-card button').textContent === '安装')
  assert.equal(thread.scrollTop, 134)
  revision = 'restricted'
  kernel.emit('invalidate', 'marketplace')
  await waitFor(() => find('.fx-market-card button').textContent === '不兼容')
  assert.match(find('.fx-market-card').textContent!, /linux-x64/)
  find('.fx-market-card button').click()
  assert.equal(previews, 4)
  removed = true
  kernel.emit('invalidate', 'marketplace')
  await waitFor(() => find('.fx-market-card button').textContent === '不可用')
  assert.equal(find(firstIcon), null)
  find('.fx-market-card button').click()
  assert.equal(previews, 4)
})
