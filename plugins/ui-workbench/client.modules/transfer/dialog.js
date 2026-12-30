import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { checkCanvas, inspectFiles, post } from './files.js'
import { previewItem, problems } from './preview.js'
import { css } from './styles.js'

function status(item) {
  if (item.invalid || item.error) return ['error', item.invalid ? t('无法导入') : t('操作失败')]
  if (item.skipped) return ['', t('已跳过')]
  if (item.installed) {
    if (!item.installed.plugin.enabled) return ['warning', t('已安装 · 未启用')]
    return item.installed.restartRequired ? ['warning', t('已安装 · 需重启')] : ['ok', t('已安装')]
  }
  if (item.saved) return problems(item).length ? ['warning', t('已导入 · 需处理')] : ['ok', t('已导入')]
  if (item.preview?.currentVersion) return ['warning', t('将替换本机版本')]
  if (problems(item).length) return ['warning', t('需检查')]
  return ['', t('待确认')]
}

function pending(item) {
  return !(item.invalid || item.installed || item.saved || item.skipped)
}

export function reviewImports(entries, controller, summary) {
  const { signal } = controller
  const dialog = h('dialog', { class: 'fx-modal fx-transfer', 'aria-label': t('导入工作流和插件') })
  const close = h('button', { class: 'fx-btn', 'data-transfer': 'close', text: t('取消'), onClick: finish })
  const info = h('span', { class: 'fx-transfer-note', role: 'status', text: t('正在读取文件并检查本机配置…') })
  const heading = h('header', {}, h('h2', { text: t('导入工作流和插件') }), info)
  const list = h('div', { class: 'fx-transfer-list fx-scroll' })
  const main = h('div', { class: 'fx-transfer-main' }, list)
  const footer = h('footer', {}, close)
  dialog.append(h('style', { text: css }), heading, main, footer)
  let items = []
  let selected
  let busy = false
  let resolve
  const promise = new Promise(done => { resolve = done })
  function finish() {
    if (!busy) controller.abort()
  }
  signal.addEventListener('abort', () => {
    dialog.close?.()
    dialog.remove()
    resolve(items)
  }, { once: true })
  dialog.addEventListener('cancel', event => {
    event.preventDefault()
    finish()
  })

  function render() {
    const ready = items.filter(pending)
    const plugins = ready.filter(item => item.preview)
    const conflict = new Set(plugins.map(item => item.name)).size < plugins.length
    const completed = items.filter(item => item.saved || item.installed).length
    const failures = items.filter(item => item.error || item.invalid).length
    info.textContent = t('共 ') + items.length + t(' 项 · 已完成 ') + completed + t(' 项') + (failures ? ' · ' + failures + t(' 项失败') : '')
    const scroll = list.scrollTop
    list.replaceChildren(...items.map(item => {
      const [tone, label] = status(item)
      const kind = item.kind === 'workflow' ? t('工作流') : item.kind === 'plugin' ? t('插件') : t('文件')
      const version = item.preview ? ' v' + item.preview.plugin.version : ''
      return h('button', {
        'aria-pressed': String(selected === item), 'data-kind': item.kind, disabled: busy,
        onClick() { selected = item; render(); list.querySelector('[aria-pressed=true]').focus() },
      }, h('small', {}, kind, h('span', { class: 'fx-transfer-' + tone, text: label })),
      h('strong', { text: item.name + version }))
    }))
    main.replaceChildren(list, previewItem(selected, summary))
    list.scrollTop = scroll
    close.disabled = busy
    close.textContent = completed || !ready.length ? t('完成') : t('取消')
    const action = selected.preview ? selected.preview.currentVersion ? t('确认替换') : t('确认安装') : t('确认导入')
    footer.replaceChildren(h('span', { class: 'fx-transfer-note', text: busy ? t('正在处理…') : conflict
      ? t('同名插件内容不同，请先逐项选择要安装的版本') : t('待确认 ') + ready.length + t(' 项') }), close)
    if (pending(selected)) footer.append(h('button', {
      class: 'fx-btn' + (items.length === 1 ? ' fx-btn-primary' : ''),
      'data-transfer': 'one', disabled: busy, text: action, onClick: () => confirm([selected]),
    }))
    if (items.length > 1 && ready.length) footer.append(h('button', {
      class: 'fx-btn fx-btn-primary', 'data-transfer': 'all', disabled: busy || conflict,
      text: t('全部确认（') + ready.length + '）', onClick: () => confirm(ready),
    }))
  }

  async function confirm(batch) {
    if (busy || signal.aborted) return
    busy = true
    render()
    let changed = false
    for (const item of batch) {
      if (signal.aborted) return
      if (!pending(item)) continue
      item.error = null
      info.textContent = (item.preview ? t('正在安装 ') : t('正在导入 ')) + item.name
      try {
        if (item.preview) {
          item.installed = await post('/plugins/install/local', {
            files: item.files, fingerprint: item.preview.fingerprint,
          }, signal)
          changed = true
          for (const other of items) {
            if (other !== item && other.preview && other.name === item.name) other.skipped = true
          }
        } else {
          const { workflow } = await post('/workflows/import', item.spec, signal)
          item.saved = workflow
          item.check = workflow.check
        }
      } catch (error) {
        item.error = error.message
      }
    }
    // Also update workflows confirmed separately before their dependencies.
    if (changed) {
      for (const item of items) {
        if (item.spec && !batch.includes(item)) {
          try { await checkCanvas(item, signal) }
          catch (error) { item.error = t('无法重新检查：') + error.message }
        }
      }
    }
    if (signal.aborted) return
    busy = false
    if (items.length === 1 && selected.saved) return finish()
    selected = batch.find(item => item.error) || items.find(pending) || selected
    render()
    list.querySelector('[aria-pressed=true]')?.scrollIntoView?.({ block: 'nearest' })
    if (!items.some(pending)) close.focus()
  }

  document.body.append(dialog)
  if (dialog.showModal) dialog.showModal()
  else dialog.open = true
  inspectFiles(entries, signal).then(found => {
    if (signal.aborted) return
    items = found
    selected = items[0]
    if (items.some(item => item.preview)) {
      main.before(h('div', { class: 'fx-transfer-banner fx-transfer-warning',
        text: t('插件可以访问本机文件和网络，安装后可能立即运行。请审核源码并确认来源可信。全部确认会先安装插件，再导入工作流。') }))
    }
    render()
  }).catch(error => {
    if (!signal.aborted) info.textContent = t('读取失败：') + error.message
  })
  return promise
}
