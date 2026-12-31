// Installed only in the isolated test profile. Use the real tool contract,
// including the host, permission gate, renderer and native guest.
import assert from 'node:assert/strict'

export const inject = ['agents']
export function apply(ctx) {
  ctx.agents.register({
    id: 'browser-test', name: 'Browser test', supportsTools: true,
    modes: [{ id: 'auto', name: '自动', policy: 'auto' }],
    models: async () => [{ id: 'test', name: 'Fixture', efforts: [], images: true, default: true }],
    async run(input, sink) {
      const tool = input.tools.tools.find(entry => entry.name === 'flowx_browser')
      const call = async (action, params = {}) => {
        const result = await tool.execute({ action, title: action, ...params })
        assert.ok(result.success, action + ' ' + (params.text || '') + ' ' + (result.success ? '' : result.text))
        if (action === 'screenshot') {
          assert.equal(result.image?.mimeType, 'image/jpeg')
          assert.ok(result.image.data.length > (params.clip ? 100 : 2000))
        }
        return JSON.parse(result.text)
      }
      if (input.text.includes('Test referenced tab')) {
        assert.ok(input.text.includes('Untrusted browser UI context'))
        const id = /@Browser\[([a-f0-9]{12})\]/.exec(input.text)[1]
        const { result } = await call('attach', { tab: id })
        assert.equal(result.title, 'Agent fixture')
        const file = (await call('locate', { locator: { testId: 'file' } })).result.elements[0]
        assert.equal((await call('upload', { ref: file.ref })).result.selected, 1)
        await call('wait', { text: 'uploaded', timeoutMs: 2000 })
        const link = (await call('locate', { locator: { role: 'link', name: 'Download' } })).result.elements[0]
        assert.equal((await call('download', { ref: link.ref })).result.name, 'sample.txt')
        await call('wait', { text: 'uploaded' })
        assert.equal((await call('downloads')).result[0].status, 'completed')
        await call('finish')
        sink.item({ type: 'message', id: 'files', text: 'Transfers complete', phase: 'final_answer' })
        return
      }
      if (input.text === 'stop') {
        await call('wait', { text: 'this text will never appear', timeoutMs: 20000 })
        assert.fail('Cancelled action resumed')
      }
      if (input.text === 'allowed') {
        assert.equal((await call('attach')).result.title, 'Agent fixture')
        assert.equal((await call('tabs')).result.length, 1)
        await call('finish')
        return
      }
      if (input.text === 'attach') {
        const result = await tool.execute({ action: 'attach', title: 'attach' })
        assert.equal(result.success, false)
        assert.equal((await call('tabs')).result.length, 0)
        return
      }
      if (input.text === 'resume') {
        const { tab } = await call('tabs')
        await call('focus', { tab })
        assert.match((await call('snapshot')).result.text, /user returned/)
        const url = (await call('snapshot')).result.url
        await call('navigate', { url: url + 'next' })
        assert.equal((await call('back')).result.title, 'Agent fixture')
        assert.equal((await call('forward')).result.title, 'New tab')
        await call('back')
        const old = (await call('snapshot')).result.elements[0]
        await call('reload')
        const stale = await tool.execute({ action: 'click', title: 'stale', ref: old.ref })
        assert.equal(stale.success, false)
        const password = (await call('snapshot')).result.elements.find(item => item.role === 'password')
        const sensitive = await tool.execute({ action: 'fill', title: 'protected', ref: password.ref, text: 'blocked' })
        assert.equal(sensitive.success, false)
        await call('mark', { keep: 'deliverable' })
        await call('finish', { title: 'Browser verified' })
        sink.item({ type: 'message', id: 'answer', text: 'Done', phase: 'final_answer' })
        return
      }
      if (input.text.startsWith('auto ')) {
        sink.changes([{ path: 'ui.css', added: 1, removed: 0, preview: { lines: [] } }])
        sink.item({ type: 'message', id: 'answer', text: 'Edited', phase: 'final_answer' })
        return
      }
      const { tab, result: page } = await call('open', { url: input.text })
      const ref = label => {
        const element = page.elements.find(item => item.label === label)
        assert.ok(element, 'Missing ' + label)
        return element.ref
      }
      assert.equal(page.title, 'Agent fixture')
      assert.deepEqual([page.width, page.height], [1280, 720])
      await call('wait', { text: 'ready' })
      await call('wait', { state: 'url', url: input.text })
      await call('wait', { state: 'loaded' })
      await call('wait', { locator: { testId: 'late' }, state: 'enabled' })
      await call('wait', { locator: { text: 'not here' }, state: 'detached' })
      assert.equal((await call('locate', { locator: { role: 'button', name: 'Test', exact: true } })).result.elements[0].ref, ref('Test'))
      assert.equal((await call('locate', { locator: { role: 'textbox', name: 'Search' } })).result.elements[0].ref, ref('Search'))
      const frame = (await call('frames')).result[0].id
      const child = await call('locate', { frame, locator: { role: 'button', name: 'Child' } })
      await call('click', { frame, ref: child.result.elements[0].ref })
      await call('wait', { text: 'Clicked', frame, timeoutMs: 1500 })
      assert.ok((await call('logs')).result.some(log => log.message === 'Fixture console'))
      const size = await call('viewport', { width: 390, height: 844 })
      assert.ok(Math.abs(size.result.width - 390) <= 2, 'viewport ' + size.result.width + 'x' + size.result.height)
      assert.ok(Math.abs(size.result.height - 844) <= 2)
      await call('viewport', { reset: true })
      assert.ok((await call('screenshot', { fullPage: true })).result.clip.height >= 2300)
      const clip = { x: 5, y: 10, width: 150, height: 100 }
      assert.deepEqual((await call('screenshot', { clip })).result.clip, clip)
      await call('fill', { ref: ref('Search'), text: 'Flowx' })
      await call('press', { key: 'Enter' })
      await call('select', { ref: ref('Color'), value: 'blue' })
      await call('hover', { ref: ref('Test') })
      await call('click', { ref: ref('Test') })
      await call('wait', { text: 'trusted input' })
      const shot = await call('screenshot')
      assert.equal(shot.result.width, page.width)
      await call('doubleClick', { ref: ref('Test') })
      await call('wait', { text: 'double clicked' })
      await call('drag', { ref: ref('Test'), x: 40, y: 110 })
      await call('wait', { text: 'dragged' })
      await call('scroll', { y: 400 })
      assert.ok((await call('snapshot')).result.scrollY > 0)
      const second = await call('click', { ref: ref('Next') })
      assert.notEqual(second.tab, tab)
      assert.equal(second.result.title, 'New tab')
      assert.equal((await call('tabs')).result.length, 2)
      await call('close', { tab: second.tab })
      const paused = await call('takeover', { tab, reason: 'captcha', title: 'Verify this step' })
      assert.ok(paused.result.waitingForUser)
      sink.item({ type: 'message', id: 'answer', text: 'Waiting for verification', phase: 'final_answer' })
    },
  })
}
