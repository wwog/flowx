import { t } from './locale.js'
import { basename, h, icon, tool } from './ui.js'
import { formatOf, render } from './preview.js'

const modes = new Map()
for (const [parser, extensions] of Object.entries({
  python: 'py pyi pyw', ruby: 'rb gemspec rakefile', go: 'go', rust: 'rs', c: 'c h', cpp: 'cc cpp hpp hxx cxx',
  objectiveC: 'm', objectiveCpp: 'mm', csharp: 'cs', java: 'java', kotlin: 'kt kts', scala: 'scala', swift: 'swift',
  xml: 'xml svg plist xhtml', shell: 'sh bash zsh bashrc zshrc fish env', powerShell: 'ps1', lua: 'lua',
  properties: 'ini properties cfg', toml: 'toml', yaml: 'yml yaml', sql: 'sql', dockerFile: 'dockerfile',
  diff: 'patch diff',
})) for (const ext of extensions.split(' ')) modes.set(ext, parser)

function language(cm, path) {
  const ext = path.split('.').pop().toLowerCase()
  if (/^[cm]?[jt]sx?$/.test(ext)) return cm.javascript({ typescript: ext.includes('ts'), jsx: ext.endsWith('x') })
  if (/^(jsonc?|jsonl|json5)$/.test(ext)) return cm.json()
  if (/^(html?|vue|svelte|astro)$/.test(ext)) return cm.html()
  if (/^(css|scss|less)$/.test(ext)) return cm.css()
  if (/^(md|mdx|markdown)$/.test(ext)) return cm.markdown()
  const parser = modes.get(basename(path).toLowerCase()) || modes.get(ext)
  return parser ? cm.StreamLanguage.define(cm[parser]) : []
}

function editor(cm, path, content, changed, wrap, readOnly) {
  const t = cm.tags
  const syntax = cm.HighlightStyle.define([
    { tag: [t.comment, t.meta], color: 'var(--fx-muted)' },
    { tag: [t.keyword, t.modifier, t.operatorKeyword], color: 'var(--fx-purple)' },
    { tag: [t.string, t.regexp], color: 'var(--fx-green)' },
    { tag: [t.propertyName, t.tagName, t.function(t.variableName)], color: 'var(--fx-blue)' },
    { tag: [t.number, t.bool, t.atom], color: 'var(--fx-amber)' },
    { tag: [t.inserted], color: 'var(--fx-green)', backgroundColor: 'var(--fx-green-bg)' },
    { tag: [t.deleted], color: 'var(--fx-red)', backgroundColor: 'var(--fx-red-bg)' },
    { tag: [t.typeName, t.className, t.definition(t.variableName)], color: 'var(--fx-blue)' },
    { tag: t.heading, fontWeight: 'bold' },
  ])
  const view = new cm.EditorView({
    doc: content,
    extensions: [cm.basicSetup, wrap.of([]), cm.EditorState.readOnly.of(readOnly), cm.EditorView.editable.of(!readOnly),
      cm.syntaxHighlighting(syntax), language(cm, path),
      cm.EditorState.phrases.of({
        Find: t('查找'), Replace: t('替换'), next: t('下一个'), previous: t('上一个'), all: t('全选'), close: t('关闭查找'),
        'match case': t('区分大小写'), regexp: t('正则'), 'by word': t('全词'), replace: t('替换'), 'replace all': t('全部替换'),
        'Go to line': t('跳转到行'), go: t('跳转'), 'current match': t('当前匹配'), 'on line': t('行号'),
      }),
      cm.EditorView.contentAttributes.of({ 'aria-label': (readOnly ? t('查看 ') : t('编辑 ')) + basename(path), spellcheck: 'false' }),
      cm.EditorView.updateListener.of(update => { if (update.docChanged) changed() })],
  })
  return view
}


export function placeholder(title, message, type = 'file') {
  return h('div', { class: 'rb-empty' }, icon(type, 32), h('strong', {}, title), h('span', {}, message))
}

export async function viewer(path, data, changed, backToFile) {
  const format = formatOf(path, data)
  const text = typeof data.content === 'string'
  const cm = text && await import('./editor-vendor.js')
  const wrap = text && new cm.Compartment()
  const source = data.action === 'patch' ? 'change.diff' : data.action === 'blame' ? 'blame.txt' : path
  const edit = text ? editor(cm, source, data.content, changed, wrap, !!data.action) : null
  const preview = h('div', { class: 'rb-preview rb-scroll fx-scroll' })
  const node = h('div', { class: 'rb-document' }, edit?.dom, preview)
  const state = {
    node, path, format, action: data.action, version: data.version, editor: edit,
    original: edit?.state.doc, newline: data.content?.includes('\r\n') ? '\r\n' : '\n',
    find: () => cm.openSearchPanel(edit),
    setWrap(enabled) {
      this.wrapped = enabled
      edit.dispatch({ effects: wrap.reconfigure(enabled ? cm.EditorView.lineWrapping : []) })
    },
    goTo({ line, column = 0, length = 0, endLine, endColumn }) {
      if (!edit || !line) return
      this.setMode('source')
      const row = edit.state.doc.line(Math.min(line, edit.state.doc.lines))
      const anchor = Math.min(row.to, row.from + column)
      const end = endLine && edit.state.doc.line(Math.min(endLine, edit.state.doc.lines))
      const head = end ? Math.min(end.to, end.from + (endColumn ?? end.length)) : Math.min(row.to, anchor + length)
      edit.dispatch({ selection: { anchor, head },
        effects: cm.EditorView.scrollIntoView(anchor, { y: 'center' }) })
      edit.focus()
    },
    setMode(mode) {
      this.mode = mode
      if (edit) edit.dom.hidden = mode === 'preview'
      preview.hidden = mode === 'source'
      if (!preview.hidden && (!this.rendered || edit && this.rendered !== edit.state.doc)) {
        this.rendered = edit ? edit.state.doc : true
        const before = preview.scrollTop
        preview.replaceChildren(render(format, path, data, edit && edit.state.doc.toString(), vendor))
        preview.scrollTop = before
      }
      edit?.requestMeasure()
    },
    dispose() {
      edit?.destroy()
      if (data.url) URL.revokeObjectURL(data.url)
      for (const el of preview.querySelectorAll('audio, video')) el.pause()
    },
  }
  const vendor = ['markdown', 'csv', 'tsv', 'zip', 'office'].includes(format) && await import('./preview-vendor.js')
  if (data.base64) {
    data.bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0))
    if (format !== 'zip' && format !== 'office') {
      data.url = URL.createObjectURL(new Blob([data.bytes], { type: data.mime }))
      delete data.bytes
    }
    delete data.base64
  }
  if (data.action) {
    const back = tool('close', t('返回文件'), backToFile)
    const count = h('span', {}, data.action === 'blame' ? t('Git 逐行追溯') : t('文件更改'))
    const history = h('div', { class: 'rb-history' }, count)
    if (data.action === 'patch') {
      const starts = [...data.content.matchAll(/^@@ /gm)].map(match => match.index)
      let index = 0
      function move(step) {
        index = (index + step + starts.length) % starts.length
        count.textContent = (index + 1) + '/' + starts.length
        edit.dispatch({ effects: cm.EditorView.scrollIntoView(starts[index], { y: 'start', yMargin: 10 }) })
      }
      if (starts.length) {
        count.textContent = '1/' + starts.length
        history.append(tool('up', t('上一个更改'), () => move(-1)), tool('down', t('下一个更改'), () => move(1)))
      }
    }
    history.append(back)
    node.append(history)
  }
  state.setMode(format ? 'preview' : 'source')
  return state
}
