import assert from 'node:assert/strict'
import { expectFields } from './assertions.ts'
import {
  absent, click, clientTest, expectAttribute, expectStyle, find, fire, mockApi, mockDialogs, present, wait,
} from './dom.ts'
import { waitFor } from './helpers.ts'

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('.fx-market button')].find(b => b.textContent === label)!
}
const base = '/api/marketplace/submissions'
const plugin = { name: 'demo', version: '1', description: '示例', source: 'external', dir: '/demo', enabled: true }
const info = { ...plugin, icons: [], title: '测试插件', types: ['功能增强'], warnings: [] }
const record = { name: 'demo', version: '1', fields: { title: '测试插件' }, number: 42, id: 'id', status: 'review' }
const ready = () => waitFor(() => !find('.fx-post [aria-busy]'))

clientTest('market submissions retain draft edits, require public confirmation and preserve history position', async (start, t) => {
  mockDialogs()
  const open = t.mock.method(window, 'open', () => null)
  let submits = 0, reads = 0, cancelled = false
  const records: object[] = []
  mockApi(t, (url, init = {}) => {
    if (url === '/api/marketplace/updates') return { catalogs: [], count: 0, repositories: {}, plugins: [] }
    if (url === '/api/plugins') return { plugins: [plugin] }
    if (url === '/api/nodes') return { nodes: [] }
    if (url === '/api/apps/github/connect') {
      return { userCode: 'ABCD-1234', ticket: 'device', url: 'https://github.com/login/device' }
    }
    if (url === '/api/apps/github/authorization') {
      cancelled = JSON.parse(String(init.body)).cancel
      return Response.json({ status: cancelled ? 'cancelled' : 'pending' })
    }
    if (url === base) {
      reads++
      return { enabled: true, account: 'alice', sources: ['dev:other', 'external:demo'], drafts: [], records }
    }
    if (url.startsWith(base + '/')) {
      assert.equal(new Headers(init.headers).get('x-flowx-apps'), '1')
      const body = JSON.parse(String(init.body))
      if (url === base + '/inspect') {
        assert.equal(body.source, 'external:demo')
        return { ...info, platforms: ['macos-arm64'], icons: ['icon.svg', 'logo.png'], image: 'logo.png' }
      }
      if (['draft', 'preview', 'submit'].some(action => url === base + '/' + action)) {
        assert.equal(body.image, 'logo.png')
        assert.deepEqual(body.platforms, ['macos-arm64', 'windows-x64', 'linux'])
      }
      if (url === base + '/preview') return {
        ...info, entry: { ...info, platforms: body.platforms }, changes: [{ path: 'plugin.json', action: '新增', size: 32 }],
        filesCount: 1, size: 32, ticket: 'once', account: 'alice',
      }
      if (url === base + '/submit') {
        submits++
        expectFields(body, { confirm: true, ticket: 'once', notes: '编辑后' })
        records.push(record)
      }
      return { ok: true }
    }
    return {}
  })
  const kernel = await start(['flowx-marketplace', 'flowx-plugins', 'ui-shell'])
  find('[data-nav=plugins]').click()
  await click('[data-plugin-name=demo]')
  present('[data-action=export-plugin]')
  absent('[data-action=submit-plugin]')
  assert.doesNotMatch(document.body.textContent, /提交到默认市场/)
  find('[data-action=show-marketplace]').click()
  await waitFor(() => button('上架插件'))
  button('上架插件').click()
  await waitFor(() => button('下一步'))
  await ready()
  const picker = find<HTMLSelectElement>('select[aria-label=投稿来源]')
  picker.value = 'external:demo'
  fire(picker, 'change')
  button('下一步').click()
  await waitFor(() => button('保存草稿'))
  await ready()
  const root = find('.fx-settings')
  const target = (id: string) => find('.fx-post-platforms input[value="' + id + '"]') as HTMLInputElement
  assert.equal(target('macos-arm64').checked, true)
  root.scrollTop = 170
  target('windows').click()
  target('windows-x64').click()
  assert.equal(target('windows').checked, false)
  target('linux-x64').click()
  target('linux').click()
  assert.equal(target('linux-x64').checked, false)
  assert.equal(root.scrollTop, 170)
  const notes = find<HTMLTextAreaElement>('textarea[aria-label=更新说明]')
  notes.value = '编辑后'
  notes.focus()
  root.scrollTop = 220
  button('重新授权').click()
  await waitFor(() => find('dialog[open] code')?.textContent === 'ABCD-1234')
  assert.equal(open.mock.callCount(), 1)
  expectAttribute(find('dialog[open] a'), 'href', 'https://github.com/login/device')
  expectStyle(find('dialog[open] a'), { textDecoration: 'underline' })
  assert.doesNotMatch(find('dialog[open]').textContent, /前往授权/)
  find('dialog[open] button').click()
  await ready()
  assert.equal(cancelled, true)
  assert.equal(root.scrollTop, 220)
  assert.equal(notes.value, '编辑后')
  notes.focus()
  button('保存草稿').click()
  await waitFor(() => find('.fx-post-message').textContent === '已保存草稿')
  await ready()
  const previous = reads
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => reads > previous)
  assert.equal(document.activeElement, notes)
  assert.equal(root.scrollTop, 220)
  button('检查并预览').click()
  await waitFor(() => button('确认并提交 PR'))
  await ready()
  assert.match(find('.fx-post pre').textContent, /新增.*plugin.json/)
  assert.match(find('.fx-post').textContent, /支持平台 · macos-arm64、windows-x64、linux/)
  assert.match(find('.fx-post').textContent, /仅新增本插件目录。合并后由 GitHub Actions 根据 plugin.json 生成市场条目和总索引/)
  assert.equal(button('确认并提交 PR').disabled, true)
  assert.equal(submits, 0)
  find('.fx-post-consent input').click()
  button('确认并提交 PR').click()
  button('确认并提交 PR').click()
  const article = await wait('.fx-post-list article')
  await ready()
  assert.equal(submits, 1)
  const pr = article.querySelector('a')!
  assert.equal(pr.href, 'https://github.com/wwog/flowx-marketplace/pull/42')
  expectStyle(pr, { textDecoration: 'none' })
  root.scrollTop = 166
  button('我的投稿').click()
  button('刷新').click()
  await ready()
  assert.equal(root.scrollTop, 166)
  assert.equal(article, find('.fx-post-list article'))
  button('浏览市场').click()
  assert.ok(find('.fx-post').hidden)
})

clientTest('only the owner sees the delisting action in My submissions and has to preview and consent', async (start, t) => {
  const own = { name: 'remote-demo', title: '远端插件', version: '1.2.3' }
  const reason = '服务已停止维护，请将现有数据导出后迁移。'
  let account = 'other', writes = 0, reads = 0
  const records: any[] = []
  mockApi(t, (url, init = {}) => {
    if (url === '/api/marketplace/updates') return { catalogs: [], count: 0, repositories: {}, plugins: [] }
    if (url === '/api/plugins') return { plugins: [] }
    if (url === '/api/nodes') return { nodes: [] }
    if (url === base) {
      reads++
      return { account, enabled: true, owned: account === 'alice' ? [own] : [],
        categories: ['停止维护', '其他'], sources: [], drafts: [], records }
    }
    if (url.startsWith(base + '/delist-')) {
      const data = JSON.parse(String(init.body))
      assert.equal(new Headers(init.headers).get('x-flowx-apps'), '1')
      expectFields(data, { reason, category: '停止维护', name: own.name, version: own.version })
      const delist = { category: data.category, reason }
      if (url.endsWith('preview')) return Response.json({ account, ticket: 'remove', delist, entry: own,
        changes: [{ path: 'plugin.json', action: '删除' }], archive: '.delisted/remote-demo.json', body: reason })
      expectFields(data, { confirm: true, ticket: 'remove' })
      writes++
      records.push({ ...own, id: 'delist', number: 17, status: 'review', fields: { title: own.title }, delist })
    }
    return {}
  })
  const kernel = await start(['flowx-marketplace', 'flowx-plugins', 'ui-shell'])
  find('[data-nav=plugins]').click()
  await waitFor(() => button('我的投稿'))
  button('我的投稿').click()
  await waitFor(() => reads)
  await ready()
  assert.ok(button('申请下架').hidden)
  account = 'alice'
  records.push({ ...own, id: 'interrupted', status: 'failed', fields: { title: own.title } })
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => !button('申请下架').hidden)
  records.length = 0
  button('申请下架').click()
  const picker = find<HTMLSelectElement>('select[aria-label=下架插件]')
  assert.deepEqual([...picker.options].map(o => o.value), [own.name])
  const category = find<HTMLSelectElement>('select[aria-label=下架原因]')
  const input = find<HTMLTextAreaElement>('textarea[aria-label=下架说明]')
  category.value = '停止维护'
  fire(category, 'change')
  assert.ok(button('预览下架申请').disabled)
  input.value = reason
  fire(input, 'input')
  input.focus()
  const root = find('.fx-settings')
  root.scrollTop = 132
  const previous = reads
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => reads > previous)
  assert.equal(document.activeElement, input)
  assert.equal(root.scrollTop, 132)
  button('预览下架申请').click()
  await waitFor(() => button('确认并提交下架 PR'))
  await ready()
  assert.equal(writes, 0)
  assert.match(find('.fx-post').textContent, /remote-demo\/plugin.json/)
  assert.match(find('.fx-post').textContent, /审核合并后才会下架/)
  assert.ok(button('确认并提交下架 PR').disabled)
  button('返回编辑').click()
  assert.equal((find<HTMLTextAreaElement>('textarea[aria-label=下架说明]')).value, reason)
  button('预览下架申请').click()
  await waitFor(() => button('确认并提交下架 PR'))
  await ready()
  find('.fx-post-consent input').click()
  button('确认并提交下架 PR').click()
  await waitFor(() => button('修改下架申请'))
  await ready()
  assert.equal(writes, 1)
  assert.ok(button('申请下架').hidden)
  assert.match(find('.fx-post-list').textContent, /下架申请 · 审核中/)
  records[0].status = 'delisted'
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => find('.fx-post-list').textContent.includes('已下架'))
  assert.ok(!button('修改下架申请'))
})

clientTest('review is private to the owner, keeps drafts during AI review and confirms each public action', async (start, t) => {
  mockDialogs()
  let owner = false, merged = false, reads = 0, checks = 0
  const suggestion = Promise.withResolvers<Response>()
  let reviewing: AbortSignal | undefined
  const writes: string[] = []
  const item = { number: 1, title: '示例插件', author: 'alice', base: 'b'.repeat(40), head: 'a'.repeat(40), url: 'https://github.com/wwog/flowx-marketplace/pull/1' }
  mockApi(t, (url, init = {}) => {
    if (url === '/api/marketplace/updates') return { githubConnected: true, catalogs: [], count: 0, repositories: {}, plugins: [] }
    if (url === '/api/plugins') return { plugins: [plugin] }
    if (url === '/api/nodes') return { nodes: [] }
    if (url === base) {
      reads++
      return { enabled: true, account: owner ? 'wwog' : 'user', sources: [], drafts: [], records: [] }
    }
    if (!url.startsWith('/api/marketplace/reviews/')) return {}
    assert.equal(new Headers(init.headers).get('x-flowx-apps'), '1')
    const count = writes.length ? 0 : 1
    if (url.endsWith('/summary')) {
      checks++
      return owner ? { canReview: true, count } : { canReview: false }
    }
    const input = JSON.parse(String(init.body))
    if (url.endsWith('/list')) return { count, items: merged ? [] : [{ ...item, status: 'pending' }] }
    assert.equal(input.head, item.head)
    if (url.endsWith('/detail')) return { ...item, files: [{ path: 'demo/index.js', patch: '+<script>test</script>' }],
      history: [], ai: true, canMerge: false }
    assert.equal(input.confirm, true)
    if (url.endsWith('/ai')) {
      reviewing = init.signal!
      return suggestion.promise
    }
    if (url.endsWith('/submit')) {
      assert.equal(input.body, '初稿\n\n请补充测试')
      writes.push(input.event)
    }
    if (url.endsWith('/merge')) { merged = true; writes.push('merge') }
    return { ok: true }
  })
  const kernel = await start(['flowx-marketplace', 'flowx-plugins', 'ui-shell'])
  find('[data-nav=plugins]').click()
  await waitFor(() => button('我的投稿'))
  await waitFor(() => checks > 0)
  const tab = () => find('.fx-market-tabs [data-action=review-pr]')
  const mine = button('我的投稿')
  assert.ok(!tab())
  owner = true
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => tab()?.textContent === '审核 PR（1）')
  assert.equal(tab().previousElementSibling, mine)
  assert.equal(reads, 0)
  tab().click()
  await waitFor(() => button('查看变更'))
  await ready()
  expectAttribute(tab(), 'aria-pressed', 'true')
  expectAttribute(mine, 'aria-pressed', 'false')
  assert.equal(reads, 0)
  assert.ok(!button('返回我的投稿'))
  mine.click()
  await waitFor(() => reads > 0 && button('刷新'))
  await ready()
  expectAttribute(tab(), 'aria-pressed', 'false')
  assert.ok(!find('.fx-post [data-action=review-pr]'))
  tab().click()
  await waitFor(() => button('查看变更'))
  await ready()
  expectStyle(find('.fx-post-list a'), { textDecoration: 'none' })
  button('查看变更').click()
  await waitFor(() => button('AI 辅助审核'))
  await ready()
  const github = find('.fx-post-form > .fx-plugin-actions a')
  assert.equal(github.textContent, '在 GitHub 打开')
  expectAttribute(github, 'href', item.url)
  expectStyle(github, { textDecoration: 'none' })
  const draft = find<HTMLTextAreaElement>('textarea[aria-label=审核意见]')
  draft.value = '初稿'
  const top = find('.fx-settings')
  top.scrollTop = 120
  absent('.fx-review-files script')
  const confirm = async (name: string) => {
    button(name).click()
    await click('dialog[open] footer button:last-child')
    await ready()
  }
  const previous = checks
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => checks > previous)
  assert.equal(find('textarea[aria-label=审核意见]'), draft)
  const analysis = confirm('AI 辅助审核')
  await waitFor(() => reviewing)
  find('[data-nav=main]').click()
  assert.equal(draft.isConnected, false)
  kernel.emit('plugins/installed')
  assert.equal(reviewing!.aborted, false)
  suggestion.resolve(Response.json({ suggestion: '请补充测试' }))
  await analysis
  await waitFor(() => top.textContent.includes('已生成建议'))
  find('[data-nav=plugins]').click()
  assert.equal(find('textarea[aria-label=审核意见]'), draft)
  expectAttribute(tab(), 'aria-pressed', 'true')
  assert.equal(top.scrollTop, 120)
  assert.equal(draft.value, '初稿')
  button('追加到审核意见').click()
  assert.equal(draft.value, '初稿\n\n请补充测试')
  assert.ok(button('合并 PR').disabled)
  assert.deepEqual(writes, [])
  await confirm('批准 PR')
  assert.deepEqual(writes, ['APPROVE'])
  await waitFor(() => tab().textContent === '审核 PR')
  assert.equal(top.scrollTop, 120)
  assert.ok(!button('合并 PR').disabled)
  await confirm('合并 PR')
  assert.deepEqual(writes, ['APPROVE', 'merge'])
  assert.match(find('.fx-post').textContent, /暂无待审核/)
  owner = false
  kernel.emit('invalidate', 'submissions')
  await waitFor(() => !tab())
  expectAttribute(button('浏览市场'), 'aria-pressed', 'true')
  assert.equal(find('.fx-post').hidden, true)
})
