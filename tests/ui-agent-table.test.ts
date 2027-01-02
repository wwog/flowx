import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { expectFields, expectLength } from './assertions.ts'
import { openChat } from './ui-agent-helpers.ts'
import { clientTest, expectCount, expectStyle, find, fire, mockDialogs, wait, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

clientTest('Agent table actions copy just the table and preview it without replacing the scroll area', async (mount, t) => {
  const stream = windowStream(t)
  const provider = { id: 'demo', name: 'Demo', modes: [{ id: 'ask', name: '由我批准' }] }
  const project = { id: 'p', name: '测试项目', cwd: '/private/project', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '测试表格', provider: 'demo', mode: 'ask' }
  const source = ['排名 | 美食 | 理由', ':--- | :---: | ---:', '1 | **河粉** | `a|b`<br>鲜美',
    '2 | [菜单](menu.md) | <script>示例</script>'].join('\n')
  const text = '### 推荐\n\n' + source + '\n\n结论\n\n城市 | 天气\n--- | ---\n杭州 | 晴'
  const turn = { id: 't', chat: chat.id, status: 'completed', input: { text: '推荐', images: [] },
    items: [{ id: 'answer', type: 'message', text }] }
  const copied: string[] = []
  const rich: Record<string, Blob>[] = []
  mockDialogs()
  Object.assign(window, { ClipboardItem: class {
    data: Record<string, Blob>
    constructor(data: Record<string, Blob>) { this.data = data }
  } })
  Object.defineProperty(window.navigator, 'clipboard', { value: {
    writeText: (value: string) => copied.push(value),
    write: ([item]: { data: Record<string, Blob> }[]) => {
      if (rich.length) throw Error('text only')
      rich.push(item.data)
    },
  } })
  await openChat(t, mount, {
    project, chat, provider, models: [{ id: 'test', name: 'Test', efforts: [] }],
    history: () => ({ turns: [turn], requests: [] }),
  })
  const block = await wait('.ag-table-block')
  const scroller = find('.ag-table')
  const feed = find('.ag-messages')
  const inlineStyle = window.getComputedStyle(scroller)
  expectFields(inlineStyle, { overflowX: 'auto', overscrollBehaviorX: 'contain' })
  assert.equal(inlineStyle.overscrollBehaviorY, 'auto', 'vertical scrolling reaches the message feed')
  scroller.scrollLeft = 93
  feed.scrollTop = 182
  expectCount('.ag-table-actions', 2)
  assert.equal(scroller.querySelector('.ag-table-actions'), null)
  find('[aria-label="复制表格"]').click()
  await wait('.ag-table-actions [aria-label="已复制"]')
  assert.equal(await rich[0]['text/plain'].text(), source)
  const html = JSDOM.fragment(await rich[0]['text/html'].text())
  expectLength(html.querySelectorAll('tr'), 3)
  assert.equal(html.querySelector('strong')?.textContent, '河粉')
  assert.ok(html.querySelector('br'))
  assert.equal(html.querySelector('button, script, [data-resource-hint]'), null)
  const trigger = find('[aria-label="放大表格"]')
  trigger.click()
  const preview = await wait('dialog.ag-table-preview[open]')
  expectStyle(find('dialog .ag-table'), { overscrollBehaviorY: 'contain' })
  expectLength(preview.querySelectorAll('tr'), 3)
  assert.equal(preview.querySelector<HTMLElement>('th:last-child')?.style.textAlign, 'right')
  find('dialog [aria-label="复制表格"]').click()
  await waitFor(() => copied.length)
  assert.deepEqual(copied, [source])
  stream().emit('turn', { turn: { ...turn, items: [{ ...turn.items[0], text: text + '\n\n结束' }] }, requests: [] })
  await waitFor(() => find('.ag-md').textContent?.includes('结束'))
  assert.ok(find('dialog') === preview)
  fire(preview, 'cancel', { cancelable: true })
  await waitFor(() => !find('dialog'))
  assert.ok(document.activeElement === trigger)
  assert.ok(find('.ag-table-block') === block)
  assert.ok(find('.ag-table') === scroller)
  assert.equal(scroller.scrollLeft, 93)
  assert.equal(feed.scrollTop, 182)
  trigger.click()
  ;(await wait('[aria-label="关闭表格预览"]')).click()
  await waitFor(() => !find('dialog'))
  assert.equal(feed.scrollTop, 182)
})
