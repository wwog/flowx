import test from 'node:test'
import assert from 'node:assert/strict'
import {
  all, boot, clientPlugin, clientTest, expectCount, find, fire, installDom, keyDown, mockApi, moduleUrl, wait,
} from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

function fixture(id: string, cache?: string) {
  return { name: 'fixture-' + id, url: moduleUrl(`
    export const inject = ['slots', 'shell']
    export function apply(ctx) {
      const id = '${id}'
      ctx.shell.registerPage({ id, sidebar: true, cache: ${JSON.stringify(cache)} }, ({ page, sidebar }) => {
        const node = document.createElement('section')
        node.innerHTML = '<input><div><p>content</p></div>'
        node.id = id
        sidebar.textContent = id
        const record = { node, sidebar, page, visits: [], events: [] }
        ctx.emit('mounted', record)
        return [null, {
          node, activate(visit) {
            record.visits.push(visit)
            record.events.push('active:' + (page.active && node.isConnected && sidebar.isConnected))
          },
          deactivate() { record.events.push('inactive:' + !page.active) },
          dispose() { record.events.push('disposed') },
        }]
      })
    }`) }
}

interface Mounted {
  node: HTMLElement
  sidebar: HTMLElement
  page: { pin(): () => void; setCache(value: string): void; cache: string; active: boolean }
  visits: { target: unknown; initial: boolean; signal: AbortSignal }[]
  events: string[]
}

test('a window keeps four first-party pages plus the four most recently visited default pages', async t => {
  const restore = installDom(undefined, true)
  mockApi(t, url => {
    if (url === '/api/agent') return { projects: [], chats: [], channels: [], providers: [] }
    if (url.startsWith('/api/apps')) return []
    if (url === '/api/plugins') return { plugins: [] }
    if (url === '/api/workflows') return { workflows: [] }
    if (url === '/api/nodes') return { nodes: [] }
    if (url === '/flowx/storage/ui-workbench') return { entries: [] }
  })
  const kernel = await boot({ plugins: [
    ...['ui-shell', 'ui-workbench', 'flowx-apps', 'flowx-agent', 'flowx-plugins'].map(clientPlugin),
    ...['one', 'two', 'three', 'four', 'five', 'six'].map(id => fixture(id)),
  ] })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  const shell = kernel.get('shell')
  const mounted = new Map<string, Mounted>()
  kernel.on('mounted', (view: Mounted) => mounted.set(view.node.id, view))
  const roots = new Map<string, Element>()
  for (const id of ['main', 'apps', 'plugins', 'agent']) {
    shell.navigate(id)
    roots.set(id, find('main > :first-child'))
    assert.ok(roots.get(id))
  }
  await wait('.ag-error')
  for (const id of ['one', 'two', 'three', 'four']) shell.navigate(id)
  const one = mounted.get('one')!
  assert.equal(one.page.cache, 'default')
  assert.ok([...mounted.values()].every(view => !view.events.includes('disposed')))
  shell.navigate('one')
  shell.navigate('five')
  assert.deepEqual(mounted.get('two')!.events, ['active:true', 'inactive:true', 'disposed'])
  shell.navigate('six')
  assert.equal(mounted.get('three')!.events.at(-1), 'disposed')
  assert.equal(mounted.get('four')!.events.at(-1), 'inactive:true')
  for (const [id, node] of roots) {
    shell.navigate(id)
    assert.equal(find('main > :first-child'), node, id)
  }
  shell.navigate('one')
  assert.equal(mounted.get('one'), one)
})

clientTest('a cached view restores both roots, consumes targets once and disposes once on hot removal', async start => {
  const kernel = await start(['ui-shell', fixture('note', 'unknown'), fixture('temp', 'disposable')])
  const shell = kernel.get('shell')
  const mounts: Mounted[] = []
  kernel.on('mounted', (view: Mounted) => mounts.push(view))
  shell.navigate('note', { id: 1 })
  const { page, node, sidebar, visits, events } = mounts[0]
  assert.equal(page.cache, 'default')
  const input = node.querySelector('input')!
  input.value = 'unfinished'
  const main = node.parentElement!
  main.scrollTop = 55
  sidebar.scrollTop = 82
  const nested = node.querySelector('div')!
  nested.scrollTop = 149
  nested.scrollLeft = 23
  shell.navigate('temp')
  assert.equal(main.scrollTop, 0)
  assert.ok(visits[0].signal.aborted)
  assert.equal(page.active, false)
  assert.equal(node.isConnected || sidebar.isConnected, false)
  // Simulate a browser dropping offsets while detached.
  sidebar.scrollTop = nested.scrollTop = nested.scrollLeft = 0
  shell.navigate('note')
  assert.deepEqual(mounts[1].events, ['active:true', 'inactive:true', 'disposed'])
  assert.equal(main.scrollTop, 55)
  assert.equal(find('main input'), input)
  assert.equal(input.value, 'unfinished')
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.deepEqual([sidebar.scrollTop, nested.scrollTop, nested.scrollLeft], [82, 149, 23])
  shell.navigate('note')
  shell.navigate('note', { id: 2 })
  assert.deepEqual(visits.map(v => [v.initial, v.target]), [[true, { id: 1 }], [false, undefined], [false, { id: 2 }]])
  assert.ok(visits[1].signal.aborted)
  assert.ok(!visits[2].signal.aborted)
  shell.navigate('main')
  const unlock = page.pin()
  await kernel.updateModules([clientPlugin('ui-shell'), fixture('temp', 'disposable')])
  unlock()
  assert.deepEqual(events, ['active:true', 'inactive:true', 'active:true', 'active:true', 'inactive:true', 'disposed'])
  assert.equal(shell.activeView(), 'main')
  assert.equal(shell.pages().includes('note'), false)
  await kernel.updateModules([clientPlugin('ui-shell'), fixture('note', 'unknown')])
  shell.navigate('note')
  assert.equal(find<HTMLInputElement>('main input')!.value, '')
  assert.notEqual(find('#note'), node)
})

clientTest('kernel caches isolate mounts and respect concurrent pins, policy changes and temporary overflow', async start => {
  const plugin = { name: 'views', url: moduleUrl(`
    export const inject = ['slots']
    export function apply(ctx) {
      for (const name of ['a', 'b', 'c', 'd']) {
        ctx.slots.define(name)
        ctx.slots.register(name, () => ({ node: name, dispose: () => ctx.emit('removed', name) }))
      }
    }`) }
  const kernel = await start([plugin])
  const removed: string[] = []
  kernel.on('removed', (name: string) => removed.push(name))
  const create = () => kernel.slots.createViewCache(document.createElement('section'), 2)
  const left = create()
  const right = create()
  const a = left.show('a').page
  const first = a.pin()
  const last = a.pin()
  const b = left.show('b', { cache: 'pinned' }).page
  const c = left.show('c').page
  assert.equal(c.active, true)
  assert.deepEqual(removed, [])
  const other = right.show('a').page
  assert.equal(other.cache, 'default')
  first()
  first()
  assert.equal(a.cache, 'pinned')
  assert.deepEqual(removed, [])
  last()
  assert.deepEqual(removed, ['a'])
  assert.equal(other.active, true)
  b.setCache('disposable')
  assert.deepEqual(removed, ['a', 'b'])
  const release = c.pin()
  c.setCache('disposable')
  left.show('a')
  assert.deepEqual(removed, ['a', 'b'])
  release()
  assert.deepEqual(removed, ['a', 'b', 'c'])
  left.dispose()
  left.dispose()
  assert.equal(other.active, true)
  right.dispose()
  assert.deepEqual(removed, ['a', 'b', 'c', 'a', 'a'])

  const ordered = kernel.slots.createViewCache(document.createElement('section'), 3)
  removed.length = 0
  const unpin = ordered.show('a').page.pin()
  ordered.show('b')
  ordered.show('c')
  unpin()
  ordered.show('d')
  assert.deepEqual(removed, ['a'], 'releasing a pin does not count as a new visit')
  ordered.dispose()
})

clientTest('nine pinned requests reserve four first-party slots, grant three others and downgrade the rest to LRU', async (start, t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const extra = ['a', 'b', 'c', 'd', 'e'].map(id => fixture(id, 'pinned'))
  const plugins = [
    clientPlugin('ui-shell'), ...extra,
    { ...fixture('apps', 'pinned'), name: 'flowx-apps' },
    { ...fixture('agent', 'pinned'), name: 'flowx-agent' },
    fixture('ordinary'),
  ]
  const kernel = await start(plugins)
  const shell = kernel.get('shell')
  const mounted = new Map<string, Mounted>()
  kernel.on('mounted', (view: Mounted) => mounted.set(view.node.id, view))
  // Reservations are independent of startup order and do not mount a view.
  const policy = (id: string) => shell.viewPolicies().get('fixture-' + id)[0]
  assert.deepEqual(policy('d'), { slot: 'page:d', declared: 'pinned', requested: 'pinned', cache: 'default' })
  assert.equal(warnings.mock.callCount(), 2)
  for (const id of ['e', 'd', 'a', 'b', 'c', 'agent', 'apps', 'plugins']) shell.navigate(id)
  for (const id of ['agent', 'apps', 'a', 'b', 'c']) {
    assert.equal(mounted.get(id)!.page.cache, 'pinned')
    assert.equal(mounted.get(id)!.events.at(-1), 'inactive:true')
  }
  assert.equal(mounted.get('e')!.events.at(-1), 'disposed')
  const d = mounted.get('d')!
  assert.equal(d.page.cache, 'default')
  shell.navigate('ordinary')
  assert.equal(d.events.at(-1), 'disposed')
  const ordinary = mounted.get('ordinary')!.page
  ordinary.setCache('pinned')
  assert.equal(ordinary.cache, 'default')
  assert.equal(warnings.mock.callCount(), 3)
  const unlock = ordinary.pin()
  assert.equal(ordinary.cache, 'pinned')
  assert.equal(policy('ordinary').cache, 'default', 'temporary locks do not consume permanent grants')
  unlock()
  assert.equal(ordinary.cache, 'default')
  mounted.get('a')!.page.setCache('default')
  assert.equal(policy('d').cache, 'pinned')
  assert.equal(policy('e').cache, 'default')
  await kernel.updateModules(plugins.filter(plugin => plugin.name !== 'fixture-b'))
  assert.equal(policy('e').cache, 'pinned')
  shell.navigate('d')
  assert.notEqual(mounted.get('d'), d)
  assert.equal(mounted.get('d')!.page.cache, 'pinned')
})

clientTest('a lock released during deactivation cannot evict the destination and nested navigation keeps both roots together', async start => {
  const plugin = { name: 'navigation', url: moduleUrl(`
    export const inject = ['slots', 'shell']
    export function apply(ctx) {
      let release, redirect = true
      for (const id of ['note', 'second', 'third']) {
        ctx.shell.registerPage({ id, sidebar: true }, ({ page, sidebar }) => {
          const node = document.createElement('input')
          node.id = id
          sidebar.textContent = id
          if (id === 'note') release = page.pin()
          return {node, deactivate() {
            if (id === 'second') release()
            if (id === 'third' && redirect) {
              redirect = false
              ctx.shell.navigate('second')
            }
          }}
        })
      }
    }`) }
  const locked = ['a', 'b', 'c', 'd', 'e', 'f']
  const kernel = await start(['ui-shell', ...locked.map(id => fixture(id)), plugin])
  const shell = kernel.get('shell')
  kernel.on('mounted', (view: Mounted) => view.page.pin())
  for (const id of locked) shell.navigate(id)
  shell.navigate('note')
  const input = find<HTMLInputElement>('#note')!
  input.value = 'draft'
  shell.navigate('second')
  shell.navigate('note')
  assert.equal(find('#note'), input)
  assert.equal(input.value, 'draft')
  shell.navigate('third')
  shell.navigate('note')
  assert.equal(shell.activeView(), 'second')
  assert.equal(find('main > :only-child')?.id, 'second')
  assert.equal(find('.fx-page-sidebar')?.textContent, 'second')
  shell.navigate('third')
  assert.equal(find('main > :only-child')?.id, 'third')
  expectCount('.fx-page-sidebar', 1)
})

clientTest('plugin details and search filter live view policies, including downgrades and hot promotion', async (start, t) => {
  t.mock.method(console, 'warn', () => {})
  const shared = { name: 'mixed-views', url: moduleUrl(`
    export const inject = ['slots', 'shell']
    export function apply(ctx) {
      ctx.shell.registerPage({id:'unmarked'}, () => 'default')
      ctx.shell.registerPage({id:'release', cache:'disposable'}, () => 'disposable')
      ctx.slots.define('other')
      ctx.slots.register('other', () => 'other')
    }`) }
  const plugins = [clientPlugin('ui-shell'), clientPlugin('flowx-plugins'), shared,
    ...['alpha','beta','gamma','delta'].map(id => fixture(id, 'pinned'))]
  const names = ['host-only', 'flowx-plugins', 'mixed-views', ...plugins.slice(3).map(p => p.name)]
  mockApi(t, url => {
    assert.equal(url, '/api/plugins')
    return { plugins: names.map(name => ({ name, version: '1', source: 'system', enabled: true, active: true })) }
  })
  const kernel = await start(plugins, { lastPage: 'plugins' })
  const shell = kernel.get('shell')
  const rows = () => Array.from(all<HTMLElement>('.fx-plugin-row'), el => el.dataset.pluginName)
  await waitFor(() => rows().length === names.length)
  const filter = find<HTMLButtonElement>('[aria-label="视图缓存策略"]')!
  assert.ok(filter.closest('.fx-plugin-search')?.querySelector('input[type="search"]'))
  assert.equal(filter.textContent, '')
  for (const key of ['Enter', 'End', 'Enter']) {
    keyDown(filter, key)
  }
  assert.equal(document.activeElement, filter)
  assert.equal(filter.textContent, '已降级')
  assert.deepEqual(rows(), ['fixture-delta'])
  function choose(label: string) {
    filter.click()
    const menu = find('body > .fx-dropdown-list')
    assert.equal(menu.style.width, '192px')
    const options = all<HTMLElement>('.fx-dropdown-list [role="option"]')
    Array.from(options).find(node => node.textContent === label)!.click()
  }
  const select = (id: string) => find<HTMLButtonElement>('.fx-plugin-row[data-plugin-name="' + id + '"]')!.click()
  choose('已注册视图')
  assert.deepEqual(rows(), names.slice(1))
  choose('离开即释放')
  assert.deepEqual(rows(), ['mixed-views'])
  select('mixed-views')
  expectCount('.fx-plugin-views li', 3)
  assert.match(find('[data-view-slot="other"]').textContent!, /不参与页面缓存/)
  choose('常驻')
  assert.deepEqual(rows(), ['flowx-plugins', 'fixture-alpha', 'fixture-beta', 'fixture-gamma'])
  choose('普通缓存（LRU）')
  assert.equal(filter.textContent, 'LRU')
  assert.deepEqual(rows(), ['mixed-views', 'fixture-delta'])
  const search = find<HTMLInputElement>('.fx-plugin-search input')!
  search.value = 'delta'
  fire(search, 'input')
  assert.deepEqual(rows(), ['fixture-delta'])
  choose('常驻已降级')
  select('fixture-delta')
  const details = find('.fx-plugin-details')
  assert.match(details.textContent!, /名额已满/)
  shell.navigate('main')
  shell.navigate('plugins')
  assert.equal(search.value, 'delta')
  assert.equal(filter.value, 'downgraded')
  assert.equal(find('.fx-plugin-details'), details)
  await kernel.updateModules(plugins.filter(p => p.name !== 'fixture-alpha'))
  assert.deepEqual(rows(), [])
  assert.equal(find('.fx-plugin-details'), details)
  assert.equal(details.querySelector('[data-view-cache]')?.getAttribute('data-view-cache'), 'pinned')
  assert.doesNotMatch(details.textContent!, /名额已满/)
  choose('常驻')
  assert.deepEqual(rows(), ['fixture-delta'])
})
