import { t } from './locale.js'
import { createElement as h, useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fileBase64 } from '@flowx/client-modules/ui'
import { button, icon, Menu, useAgentRead, useDictation } from './ui.js'
import { browserIcon, MentionInput } from './browser-mention.js'
import { ModelPicker, ModePicker } from './pickers.js'
import { FileCard, ImageAttachments } from './files.js'

function useFileDrop(main, attach) {
  const [dragging, show] = useState(false)
  const add = useEffectEvent(attach)
  useEffect(() => {
    const area = main.current
    let depth = 0
    const clear = () => { depth = 0; show(false) }
    const over = event => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      if (event.type === 'dragenter') depth++
      show(true)
    }
    const leave = () => { if (--depth <= 0) clear() }
    const drop = event => {
      clear()
      if (!event.dataTransfer?.files.length) return
      event.preventDefault()
      add(event)
    }
    const controller = new window.AbortController()
    const { signal } = controller
    area.addEventListener('dragenter', over, { signal })
    area.addEventListener('dragover', over, { signal })
    area.addEventListener('dragleave', leave, { signal })
    area.addEventListener('drop', drop, { signal })
    window.addEventListener('dragend', clear, { signal })
    window.addEventListener('blur', clear, { signal })
    return () => controller.abort()
  }, [main])
  return dragging && createPortal(h('div', { className: 'ag-drop' }, h('span', null, t('松开即可添加'))), main.current)
}

export function Composer({ visit, browserAgent, project, projects, select, settings, open, draft, change, models, provider, providers, suggestionTurn, compact, floating, reveal,
  mode, syncReplies, chooseProvider, changeChannelMode, busy, upload, running, steerable, submit, stop, fail, chat, input, main, desktop, FilePicker, greeting, placeholder }) {
  const picker = useRef(null)
  const { recording, dictate } = useDictation(visit, words => change({ text: input.current.value + words }), fail)
  const [browsing, browse] = useState(false)
  const [composing, compose] = useState(false)
  const [dismissed, dismiss] = useState()
  const text = draft.text || ''
  const images = draft.images || []
  const files = draft.files || []
  const hasAttachments = !!(images.length || files.length)
  const singleLine = compact || (floating && !text && !hasAttachments)
  const target = suggestionTurn && dismissed !== suggestionTurn && !text && !hasAttachments && !running && !busy
  const prediction = useAgentRead(target && '/chats/' + encodeURIComponent(chat.id) + '/prompt-suggestion',
    { body: { turn: suggestionTurn }, visit, version: visit })
  const suggestion = target && !prediction.loading && !recording && !composing && !browsing && !visit.aborted &&
    prediction.data?.turn === suggestionTurn && prediction.data.suggestion
  function accept() {
    if (!suggestion || input.current.value || visit.aborted) return
    dismiss(suggestionTurn)
    change({ text: suggestion })
    input.current.focus({ preventScroll: true })
  }
  const [mention, choose] = useState()
  const [index, highlight] = useState(0)
  const options = browserAgent && mention && !composing && text === mention.text ? mention.options : null
  function suggestBrowser(value, end, force = false) {
    if (!browserAgent) return
    const match = /(?:^|[^\w@])(@[^\s@\[\]]{0,80})$/i.exec(value.slice(0, end))
    if (!force && !match) return choose()
    const query = force ? '' : match[1].slice(1).toLowerCase()
    const entries = [{ title: 'Browser', shortcut: '@Browser', hint: t('控制应用内浏览器') }, ...browserAgent.choices(chat?.id)]
      .filter(item => (item.title + ' ' + (item.hint || '')).toLowerCase().includes(query))
    highlight(0)
    choose(entries.length ? { text: value, start: force ? end : end - match[1].length, end, options: entries } : null)
  }
  async function insert(item) {
    choose()
    const target = input.current
    try {
      const token = item.shortcut || await item.mention()
      if (!target || target !== input.current || target.value !== mention.text) return
      const before = text.slice(0, mention.start)
      const prefix = before + (before && !/\s$/.test(before) ? ' ' : '') + token + ' '
      change({ text: prefix + text.slice(mention.end) })
      target.focus({ preventScroll: true })
      requestAnimationFrame(() => {
        if (target === input.current) target.setSelectionRange(prefix.length, prefix.length)
      })
    } catch (e) { fail(e.message) }
  }
  async function annotate() {
    const target = input.current
    try {
      const result = await browserAgent.annotate(chat?.id, visit)
      if (!result || target !== input.current) return
      const { text: note, mention, image } = result
      change(current => {
        const images = image ? [...current.images || [], image] : current.images
        if (images && (images.length > 6 || images.reduce((n, v) => n + v.length, 0) > 22000000)) throw Error(t('最多 6 张图片，总大小不超过 16 MB'))
        return { images, text: (current.text ? current.text + '\n' : '') + mention + ' ' + note + '\n' }
      })
      target.focus({ preventScroll: true })
    } catch (e) { fail(e.message) }
  }
  useEffect(() => {
    if (!options) return
    const close = event => { if (!event.target.closest('.ag-mentions')) choose() }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [options])
  function onKeyDown(e) {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (options && !e.shiftKey && ['Tab','Enter','Escape','ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault()
      if (e.key === 'Escape') choose()
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const next = (index + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length
        highlight(next)
        const list = input.current.closest('.ag-box').querySelector('.ag-mentions')
        const row = list?.children[next]
        if (row && row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
        if (row && row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
      } else if (!e.repeat) insert(options[index])
      return
    }
    if (suggestion && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
        ['Tab', 'ArrowRight', 'Enter', 'Escape'].includes(e.key)) {
      e.preventDefault()
      if (e.key === 'Escape') dismiss(suggestionTurn)
      else if (!e.repeat) accept()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!e.repeat) send()
    }
  }
  const model = models.find(m => m.id === draft.model) || models.find(m => m.default) || models[0]
  const effort = model?.efforts.includes(draft.effort) ? draft.effort : model?.defaultEffort
  const projectDefaults = !!(provider?.projectSessions && project.id && !chat?.channel)
  const bound = Object.keys(project.bindings).length > 0
  const hasContent = !!text.trim() || hasAttachments
  const disabled = !hasContent || busy || (running ? !steerable : !provider || !model)
  const send = () => {
    if (disabled) return
    const message = { text: text.trim(), images, files: files.length ? files : undefined }
    if (steerable) return submit(message)
    message.serviceTier = draft.serviceTier
    if (images.length && !model.images) return fail(t('此模型不支持图片，请移除附件或切换模型'))
    // An explicit reset clears the chat override. Displaying a default must not pin it.
    if (projectDefaults && !draft.model && !draft.effort) {
      return submit({ ...message, model: draft.model, effort: draft.effort })
    }
    submit({ ...message,
      model: !chat?.channel || draft.model === model.id ? model.id : undefined,
      effort: !chat?.channel || draft.effort === effort ? effort : undefined })
  }
  function attachEvent(e) {
    const event = e.nativeEvent || e
    const files = desktop?.filesForEvent?.(event) ?? Array.from(
      (event.clipboardData || event.dataTransfer || event.target).files || [],
      file => ({ file, name: file.name, size: file.size }))
    if (!files.length) return
    if (event.type === 'paste') e.preventDefault()
    attach(files)
  }
  async function attach(list) {
    const target = input.current
    try {
      const added = []
      const documents = []
      for (const ref of list) {
        const { file } = ref
        if (/^image\/(png|gif|webp|jpeg)$/.test(file?.type)) {
          if (file.size > 8 * 1024 * 1024) throw new Error(t('单张图片最大 8 MiB'))
          added.push('data:' + file.type + ';base64,' + await fileBase64(file))
        } else documents.push(ref)
      }
      if (target !== input.current) return
      change(current => {
        const next = [...(current.images || []), ...added]
        if (next.length > 6 || next.reduce((n, v) => n + v.length, 0) > 22000000) throw new Error(t('最多 6 张图片，总大小不超过 16 MB'))
        const refs = [...(current.files || [])]
        for (const ref of documents) {
          if (!ref.path || !refs.some(item => item.path === ref.path)) refs.push(ref)
        }
        if (refs.length > 16) throw new Error(t('每条消息最多添加 16 个文件'))
        if (refs.reduce((n, ref) => ref.path ? n : n + ref.size, 0) > 1024 ** 3) throw new Error(t('单次上传合计最大 1 GiB，可改为引用主机文件'))
        return { images: next, files: refs }
      })
      target.focus({ preventScroll: true })
    } catch (e) { if (target === input.current) fail(e.message) }
  }
  function remove(field, index) {
    upload?.abort()
    change(current => ({ [field]: current[field].filter((_, i) => i !== index) }))
    input.current.focus({ preventScroll: true })
  }
  const dropOverlay = useFileDrop(main, attachEvent)
  const context = !chat && h('div', { className: 'ag-context' },
    providers.length > 1 && h(Menu, { title: t('选择智能体'), trigger: [h('span', null, provider.name), icon('down', 12)] },
      providers.map(p => button(p.name, () => chooseProvider(p.id), [p.name, p.id === provider?.id && icon('check')], { key: p.id }))),
    h(Menu, { title: t('选择项目'), className: 'ag-project-picker', trigger: [icon('folder'), h('span', null, project.name)] },
      projects.map(p => button(p.cwd ?? p.name, () => select(p.id), [p.name, p.id === project.id && icon('check')], { key: p.id })),
      button(t('添加项目'), () => open({ type: 'add' }))),
    settings && button(t('项目设置与绑定'), settings, icon('more')),
    bound && h('span', { className: 'ag-bound' }, Object.values(project.bindings).map(b => b.key).join(' · ')))
  const access = mode && h(ModePicker, { key: provider.id, mode, provider, channel: chat?.targets?.map(target => target.name).join('、'), running,
    runningMode: chat?.runningMode ?? (running && chat?.mode),
    change: chat?.channel ? changeChannelMode : change })
  const tuning = model && h(ModelPicker, { model, models, effort, serviceTier: draft.serviceTier, change,
    automatic: projectDefaults || !!chat?.channel })
  return h('div', { className: 'ag-compose' },
    dropOverlay,
    browsing && h(FilePicker, { mode: 'file', initial: project.cwd, onClose: path => {
      browse(false)
      if (path) attach([{ name: path.split(/[/\\]/).at(-1), path }])
      else input.current?.focus({ preventScroll: true })
    } }),
    !!chat?.targets?.length && h('div', { className: 'ag-hint ag-channel' }, icon('chat', 15),
      h('span', { role: 'status' }, [syncReplies ? t('本地回复同步到已绑定私聊') : t('本地提问仅在 Flowx 回复'),
        ...chat.targets.map(target => target.sendBlocked)].filter(Boolean).join(' · ')),
      chat.targets.map(target => button(t('直发') + target.name, () => submit({ direct: target.id, text: text.trim() }), undefined, {
        key: target.id, 'data-tooltip': target.sendBlocked || t('直接发送文字，不调用智能体'),
        disabled: !!target.sendBlocked || !text.trim() || busy || running || !provider || hasAttachments,
      }))),
    !floating && context,
    h('div', { className: singleLine ? 'ag-box ag-compact' : 'ag-box' },
      hasAttachments && h('div', { className: 'ag-images' },
        images.length > 0 && h(ImageAttachments, { images, remove: i => remove('images', i) }),
        files.map((attachment, i) => h(FileCard, { key: i, attachment, remove: () => remove('files', i) }))),
      options && h('div', { className: 'ag-popup ag-mentions', role: 'listbox', 'aria-label': t('引用浏览器标签页') },
        options.map((item, i) => button(item.title, () => insert(item), [browserIcon(), h('span', null, item.title),
          item.hint && h('small', null, item.hint), item.selected && h('small', null, t('当前页'))],
        { key: i, role: 'option', 'aria-selected': i === index, onPointerDown: e => e.preventDefault(),
          onPointerMove: e => { if (e.pointerType !== 'touch') highlight(i) } }))),
      h(MentionInput, { input, titles: browserAgent?.titles, rows: singleLine ? 1 : 2, value: text, 'aria-label': t('发送消息'), autoFocus: !floating,
        className: suggestion ? 'ag-prediction' : placeholder ? 'ag-personal-input' : undefined,
        placeholder: suggestion || placeholder || (floating ? t('输入消息') : steerable ? (compact ? t('补充消息') : t('补充信息或调整当前任务')) : (greeting || '') + (provider?.name ? t('向 {provider} 提问', { provider: provider.name }) : t('向智能体提问'))),
        'aria-description': suggestion ? t('建议输入“') + suggestion + t('”。按 Tab 采纳，按 Esc 忽略。') : undefined,
        onCompositionStart: () => compose(true), onCompositionEnd: () => compose(false),
        onFocus: floating ? reveal : undefined,
        onClick: floating ? reveal : undefined,
        onChange: e => {
          if (floating) reveal()
          change({ text: e.target.value })
          suggestBrowser(e.target.value, e.target.selectionStart)
        },
        onPaste: attachEvent,
        onKeyDown,
      }),
      h('div', { className: 'ag-bottom' },
        h('input', { ref: picker, hidden: true, multiple: true, type: 'file',
          onChange: e => { attachEvent(e); e.target.value = '' } }),
        h(Menu, { title: t('添加内容'), trigger: icon('plus', 20) },
          browserAgent && button(t('引用浏览器标签页'), () => {
            input.current.focus({ preventScroll: true })
            suggestBrowser(text, input.current.selectionStart, true)
          }, [icon('browser'), t('引用浏览器标签页')]),
          browserAgent && button(t('批注当前网页'), annotate, [icon('rename'), t('批注当前网页')]),
          FilePicker && button(t('引用主机文件'), () => browse(true), [icon('open'), t('引用主机文件')]),
          button(t('添加图片和文件'), () => picker.current.click(), [icon('clip'), t('添加图片和文件')]),
          bound ? button(t('引用工作项'), () => open({ type: 'issue', project }), [icon('folder'), t('引用工作项')])
            : settings && button(t('绑定项目'), settings, [icon('folder'), t('绑定项目')])),
        !floating && access,
        h('div', { className: 'ag-spacer' },
          suggestion && button(t('采纳建议'), accept, [h('kbd', { key: 'tab' }, 'Tab'), t('采纳')], { className: 'ag-accept' }),
          upload && h('small', { role: 'status', className: 'ag-upload' }, t('正在上传附件…'))),
        !floating && provider && !model && h('small', null, provider.name),
        floating ? h(Menu, { title: t('聊天选项'), className: 'ag-options', closeOnSelect: false,
          trigger: icon(mode?.confirmation ? 'shield' : 'tune', 17) }, context, access, tuning) : tuning,
        button(recording ? t('停止听写') : t('语音输入'), dictate, icon('mic', 17), { className: recording ? 'ag-danger' : 'ag-mic' }),
        upload ? button(t('取消上传'), () => upload.abort(), icon('close', 17), { className: 'ag-send' })
          : running && (!hasContent || chat?.channel) ? button(t('停止'), stop, icon('stop', 17), { className: 'ag-send' })
          : button(running ? t('发送补充消息') : t('发送'), send, icon('send', 17), { className: 'ag-send', disabled }))))
}
