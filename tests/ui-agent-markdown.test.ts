/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
// @ts-expect-error React is provided to the client as plain JS
import { createElement as h } from 'react'
// @ts-expect-error React DOM is provided without declarations
import { renderToStaticMarkup } from 'react-dom/server'
// @ts-expect-error browser client is a plain JS module
import { Messages } from '../plugins/flowx-agent/client.modules/messages.js'

function message(...lines: string[]) {
  const turn = { id: 'history', status: 'completed', input: { text: '## 原始提问', images: [] },
    items: [{ id: 'answer', type: 'message', text: lines.join('\n') }] }
  const doc = JSDOM.fragment(renderToStaticMarkup(h(Messages, { turns: [turn] })))
  assert.equal(doc.querySelector('.ag-user')!.textContent, '## 原始提问')
  return doc.querySelector('.ag-message')!
}

test('Agent replies render headings, nested quotations and ordered, unordered and task lists', () => {
  const el = message('标题', '===', '', '## 二级标题 ##', '### 三级', '#### 四级', '##### 五级', '###### 六级',
    '', '> **说明**', '> 下一行', '>', '> > 再引用', '', '---', '',
    '3. 开始', '   + 子项', '   + 第二项', '4. 结束', '', '- [x] 已完成', '- [ ] 待处理')
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(level => el.querySelector('h' + level)?.textContent),
    ['标题', '二级标题', '三级', '四级', '五级', '六级'])
  assert.equal(el.querySelector('blockquote strong')!.textContent, '说明')
  assert.ok(el.querySelector('blockquote p br'))
  assert.equal(el.querySelector('blockquote blockquote')!.textContent, '再引用')
  assert.equal(el.querySelectorAll('hr').length, 1)
  assert.equal(el.querySelector('ol')!.start, 3)
  assert.equal(el.querySelectorAll('ol > li > ul > li').length, 2)
  assert.deepEqual(Array.from(el.querySelectorAll<HTMLInputElement>('li input[type=checkbox]:disabled'), box => box.checked), [true, false])
})

test('Agent emphasis, escapes, entities and breaks work in paragraphs and table cells', () => {
  const el = message('__粗体和 *斜体*__、_强调_、~~删除~~、\\*原样\\* &amp; &lt;x&gt;  ', '下一行',
    '', '列一 | 列二', ':--- | ---:', '***组合*** | ``a`b|c``<br/>A\\|B', '表格下方')
  assert.equal(el.querySelector('p strong em')!.textContent, '斜体')
  assert.equal(el.querySelector('p > em')!.textContent, '强调')
  assert.equal(el.querySelector('del')!.textContent, '删除')
  assert.ok(el.querySelector('p')!.textContent!.includes('*原样* & <x>'))
  assert.ok(el.querySelector('p br'))
  assert.equal(el.querySelector('td strong')!.textContent, '组合')
  assert.equal(el.querySelector('td code')!.textContent, 'a`b|c')
  assert.ok(el.querySelector('td br'))
  assert.equal(el.querySelector('tbody')!.rows.length, 1)
  assert.equal(el.querySelector('p:last-child')!.textContent, '表格下方')
})

test('Agent bold labels can end in punctuation immediately before Chinese text', () => {
  const el = message('**注意：**这里要检查**输出（示例）**和**说明**。行内 `**原样：**内容`。')
  assert.deepEqual(Array.from(el.querySelectorAll('strong'), node => node.textContent), ['注意：', '输出（示例）', '说明'])
  assert.equal(el.querySelector('code')!.textContent, '**原样：**内容')
})

test('Agent code spans and blocks preserve whitespace, Markdown and incomplete streams', () => {
  const el = message('行内 ``a ` b``', '', '    **缩进**', '', '````md', '```js', '  1 < 2', '```', '````',
    '', '~~~sh', 'echo **test**  ', '~~~', '', '```ts', 'const n = 1')
  assert.equal(el.querySelector('p code')!.textContent, 'a ` b')
  assert.deepEqual(Array.from(el.querySelectorAll('pre > code'), node => node.textContent),
    ['**缩进**', '```js\n  1 < 2\n```', 'echo **test**  ', 'const n = 1'])
  assert.equal(el.querySelectorAll('section header button').length, 4)
  assert.equal(el.querySelector('strong'), null)
})

test('Agent recognizes only standalone file references in inline code', () => {
  const literal = ['![预览](图.png)', '[网站](https://example.org/a.png)', '打开 [文件](a.ts)', '[a](a.ts) [b](b.ts)',
    '[调试](run)', '[空]()', '[危险](javascript:alert)', '[内层](a.ts)']
  const el = message('`[示例](sandbox:/tmp/图 1.png)` `@src/demo.ts`',
    ...literal.slice(0, -1).map(text => '`' + text + '`'), '[`[内层](a.ts)`](https://example.org)',
    '', '~~~md', '[查看效果](图.png)', '~~~')
  assert.equal(el.querySelector('[title="/tmp/图 1.png"]')!.textContent, '示例')
  assert.equal(el.querySelector('[title="src/demo.ts"]')!.textContent, 'demo.ts')
  assert.deepEqual(Array.from(el.querySelectorAll('p code'), code => code.textContent), literal)
  assert.equal(el.querySelector('pre code')!.textContent, '[查看效果](图.png)')
  assert.equal(el.querySelectorAll('a').length, 1)
  assert.equal(el.querySelector('img, .ag-md-image, a [role=link]'), null)
})

test('Agent numbers source lines through blank lines and multiline tokens without changing selectable code', () => {
  const source = '/* 首行\n\n\t注释 */\nconst x = "' + 'a'.repeat(240) + '"'
  const el = message('行内 `x`', '', '```js', source, '```', '', '~~~text', 'one', '', 'three', '~~~', '', '    indented')
  assert.equal(el.querySelector('p [data-line]'), null)
  const blocks = [...el.querySelectorAll('pre code')]
  assert.deepEqual(blocks.map(code => code.textContent), [source, 'one\n\nthree', 'indented'])
  assert.deepEqual(blocks.map(code => [...code.querySelectorAll('[data-line]')].map(marker => {
    assert.equal(marker.textContent, '')
    assert.equal(marker.getAttribute('aria-hidden'), 'true')
    return marker.getAttribute('data-line')
  })), [['1', '2', '3', '4'], ['1', '2', '3'], ['1']])
  assert.equal(el.querySelector('pre .hljs-comment')!.textContent, '/* 首行\n\n\t注释 */')
  assert.equal(el.querySelector('pre .hljs-keyword')!.textContent, 'const')
  const trailing = message('~~~text', 'first', '', '~~~')
  assert.equal(trailing.querySelectorAll('[data-line]').length, 2)
  assert.equal(trailing.querySelector('code')!.textContent, 'first\n\n')
})

test('Agent shows twelve source lines before offering independent code previews', () => {
  const lines = Array.from({ length: 12 }, (_, i) => 'const n = ' + i).join('\n')
  const el = message('```js', lines, '```', '', '```', lines, 'console.log(n)', '```', '', '~~~text', lines, 'last', '~~~')
  const [short, ...long] = el.querySelectorAll('section')
  assert.equal(short!.querySelector('button[aria-expanded]'), null)
  assert.equal(short!.querySelector('code')!.textContent, lines)
  assert.equal(long.length, 2)
  const ids = new Set()
  for (const section of long) {
    const button = section.querySelector('button[aria-label="展开代码"]')!
    assert.equal(button.getAttribute('aria-expanded'), 'false')
    assert.equal(button.getAttribute('aria-controls'), section.querySelector('pre')!.id)
    ids.add(button.getAttribute('aria-controls'))
    assert.match(section.querySelector('header')!.textContent!, /13 行/)
    assert.equal(section.querySelectorAll('[data-line]').length, 12)
    assert.equal(section.querySelector('code')!.textContent, lines)
  }
  assert.equal(ids.size, 2)
})

test('Agent highlights the fence language independently of casing, aliases and extra info', () => {
  const source = '// 说明\nconst n: number = 42\nconsole.log("中文")'
  const el = message('```TS title="example.ts"', source, '```', '', '~~~py', 'def hello():', '    return True', '~~~',
    '', '```shell', 'echo "$HOME"', '```', '', '```json', '{"count": 2}', '```', '', '```js', 'const unfinished = "ok')
  const [ts, py, shell, json, js] = el.querySelectorAll('pre code')
  assert.equal(ts!.textContent, source)
  assert.equal(ts!.querySelector('.hljs-comment')!.textContent, '// 说明')
  assert.equal(ts!.querySelector('.hljs-keyword')!.textContent, 'const')
  assert.equal(ts!.querySelector('.hljs-number')!.textContent, '42')
  assert.equal(ts!.querySelector('.hljs-string')!.textContent, '"中文"')
  assert.equal(py!.querySelector('.hljs-keyword')!.textContent, 'def')
  assert.equal(shell!.querySelector('.hljs-string')!.textContent, '"$HOME"')
  assert.equal(json!.querySelector('.hljs-attr')!.textContent, '"count"')
  assert.equal(js!.querySelector('.hljs-keyword')!.textContent, 'const')
  assert.equal(js!.textContent, 'const unfinished = "ok')
})

test('Agent detects languages in unlabelled fences and indented code, preserving the complete source', () => {
  const samples = [
    ['javascript', 'const x = 1'],
    ['typescript', 'async function run(id: string) { return id }'],
    ['python', 'def greet(name):\n    print(f"你好 {name}")'],
    ['bash', 'echo "$HOME"'],
    ['sql', 'SELECT id, title FROM tasks WHERE active = 1;'],
    ['json', '{"enabled": true, "count": 3}'],
    ['json', '[1, 2, 3]'],
    ['yaml', 'name: demo\nsteps:\n  - run: pnpm test'],
    ['c', 'int main() { return 0; }'],
    ['cpp', '#include <iostream>\nint main() { std::cout << "hello"; }'],
    ['java', 'public static void main(String[] args) { System.out.println("hello"); }'],
    ['kotlin', 'fun main() { println("hello") }'],
    ['xml', '<img src="x" onerror="run()">'],
  ] as const
  for (const [language, source] of samples) {
    const el = message('```', source, '```')
    assert.equal(el.querySelector('section header')!.textContent, language, source)
    assert.equal(el.querySelector('pre code')!.textContent, source)
    assert.ok(el.querySelector('pre code [class^="hljs-"]'), source)
    assert.equal(el.querySelector('img'), null)
  }
  const long = 'const value = "' + 'abc'.repeat(1000) + '";\nconsole.log(42)'
  const el = message('    print("ok")', '', '~~~', long, '~~~')
  assert.equal(el.querySelector('pre .hljs-built_in')!.textContent, 'print')
  assert.equal(el.querySelector('section:last-child pre')!.textContent, long)
  assert.equal(el.querySelector('section:last-child .hljs-number')!.textContent, '42')
})

test('Agent leaves uncertain unlabelled blocks as plain text', () => {
  for (const source of ['这是普通文本。', 'hello world\nthis is regular text', '[WARN] run(job) failed',
    'Run console.log(1) in the browser', 'hello();', 'a = 1']) {
    const el = message('```', source, '```')
    assert.equal(el.querySelector('section header')!.textContent, '代码', source)
    assert.equal(el.querySelector('pre code')!.textContent, source)
    assert.equal(el.querySelector('pre [class^="hljs-"]'), null)
  }
})

test('Agent treats highlighted HTML as code and respects inline code, text and unknown language labels', () => {
  const html = '<script>alert("hi")</script>\n<img src="x" onerror="run()"> &amp;'
  const el = message('`const x = 1`', '', '```html', html, '```', '', '```text', 'const x = 1', '```',
    '', '```unknown-language', 'const x = 2', '```')
  const [markup, plain, unknown] = el.querySelectorAll('pre code')
  assert.equal(markup!.textContent, html)
  assert.ok(markup!.querySelector('.hljs-tag'))
  assert.equal(el.querySelector('img,script,p code span'), null)
  assert.equal(plain!.querySelector('[class^="hljs-"]'), null)
  assert.equal(unknown!.querySelector('[class^="hljs-"]'), null)
  assert.equal(unknown!.textContent, 'const x = 2')
})

test('Agent links handle references, balanced URLs and Chinese punctuation without embedding untrusted HTML', () => {
  const el = message('[**文档**][doc] 和 <https://example.org/a>、https://example.org/b。下一句',
    '', '[doc]: https://example.org/a_(b) "说明"', '',
    '[x](javascript:alert(1)) [y](data:text/plain,1) [z](file:///demo) ![x](data:image/png,abc)',
    '', '<img src=x onerror=alert(1)>', '', '<script>unsafe()</script>')
  const links = [...el.querySelectorAll('a')]
  assert.deepEqual(links.map(link => link.href), ['https://example.org/a_(b)', 'https://example.org/a', 'https://example.org/b'])
  assert.equal(links[0]!.title, '说明')
  assert.equal(links[0]!.querySelector('strong')!.textContent, '文档')
  assert.ok(links.every(link => link.target === '_blank' && link.relList.contains('noreferrer')))
  assert.match(el.textContent!, /。下一句/)
  assert.equal(el.querySelector('script,img,iframe'), null)
  assert.match(el.textContent!, /<script>unsafe\(\)<\/script>/)
})
