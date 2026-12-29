import { createElement as h, useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fileBase64 } from '@flowx/client-modules/ui'
import { button, icon, Menu, useAgentRead } from './ui.js'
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
  return dragging && createPortal(h('div', { className: 'ag-drop' }, h('span', null, '松开即可添加')), main.current)
}

export function Composer({ visit, project, projects, select, settings, open, draft, change, models, provider, providers, suggestionTurn,
  mode, chooseProvider, changeChannelMode, busy, upload, running, steerable, submit, stop, fail, chat, input, main, desktop, FilePicker, greeting }) {
  const picker = useRef(null)
  const speech = useRef(null)
  const [recording, record] = useState(false)
  const [browsing, browse] = useState(false)
  const [composing, compose] = useState(false)
  const [dismissed, dismiss] = useState()
  const text = draft.text || ''
  const images = draft.images || []
  const files = draft.files || []
  const hasAttachments = !!(images.length || files.length)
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
  function onKeyDown(e) {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return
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
    if (images.length && !model.images) return fail('此模型不支持图片，请移除附件或切换模型')
    // An explicit reset clears the chat override. Displaying a default must not pin it.
    if (projectDefaults && !draft.model && !draft.effort) {
      return submit({ ...message, model: draft.model, effort: draft.effort })
    }
    submit({ ...message,
      model: !chat?.channel || draft.model === model.id ? model.id : undefined,
      effort: !chat?.channel || draft.effort === effort ? effort : undefined })
  }
  useEffect(() => {
    function stop() {
      if (!speech.current) return
      speech.current.onresult = null
      speech.current.onerror = null
      speech.current.abort()
      speech.current = null
    }
    visit.addEventListener('abort', stop, { once: true })
    return () => { visit.removeEventListener('abort', stop); stop() }
  }, [visit])
  function dictate() {
    if (recording) return speech.current.stop()
    const Dictation = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Dictation) return fail('此浏览器不支持语音输入，可使用系统听写。')
    const session = speech.current = new Dictation()
    session.lang = 'zh-CN'
    session.onresult = event => change({ text: input.current.value + event.results[0][0].transcript })
    session.onend = () => record(false)
    session.onerror = () => fail('无法使用听写，请检查浏览器麦克风权限。')
    session.start()
    record(true)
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
          if (file.size > 8 * 1024 * 1024) throw new Error('单张图片最大 8 MiB')
          added.push('data:' + file.type + ';base64,' + await fileBase64(file))
        } else documents.push(ref)
      }
      if (target !== input.current) return
      change(current => {
        const next = [...(current.images || []), ...added]
        if (next.length > 6 || next.reduce((n, v) => n + v.length, 0) > 22000000) throw new Error('最多 6 张图片，总大小不超过 16 MB')
        const refs = [...(current.files || [])]
        for (const ref of documents) {
          if (!ref.path || !refs.some(item => item.path === ref.path)) refs.push(ref)
        }
        if (refs.length > 16) throw new Error('每条消息最多添加 16 个文件')
        if (refs.reduce((n, ref) => ref.path ? n : n + ref.size, 0) > 1024 ** 3) throw new Error('单次上传合计最大 1 GiB，可改为引用主机文件')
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
  return h('div', { className: 'ag-compose' },
    dropOverlay,
    browsing && h(FilePicker, { mode: 'file', initial: project.cwd, onClose: path => {
      browse(false)
      if (path) attach([{ name: path.split(/[/\\]/).at(-1), path }])
      else input.current?.focus({ preventScroll: true })
    } }),
    chat?.connected && h('div', { className: 'ag-hint ag-channel' }, icon('chat', 15),
      h('span', { role: 'status' }, chat.sendBlocked || '进度和最终回复会同步到' + chat.channel + '。'),
      button('直发' + chat.channel, () => submit({ direct: true, text: text.trim() }), undefined, {
        title: chat.sendBlocked || '直接发送文字，不调用 Agent',
        disabled: !!chat.sendBlocked || !text.trim() || busy || running || !provider || hasAttachments,
      })),
    !chat && h('div', { className: 'ag-context' },
      providers.length > 1 && h(Menu, { title: '选择 Agent', trigger: [h('span', null, provider.name), icon('down', 12)] },
        providers.map(p => button(p.name, () => chooseProvider(p.id), [p.name, p.id === provider?.id && icon('check')], { key: p.id }))),
      h(Menu, { title: '选择项目', className: 'ag-project-picker', trigger: [icon('folder'), h('span', null, project.name)] },
        projects.map(p => button(p.cwd ?? p.name, () => select(p.id), [p.name, p.id === project.id && icon('check')], { key: p.id })),
        button('添加项目', () => open({ type: 'add' }))),
      settings && button('项目设置与绑定', settings, icon('more')),
      bound && h('span', { className: 'ag-bound' }, Object.values(project.bindings).map(b => b.key).join(' · '))),
    h('div', { className: 'ag-box' },
      hasAttachments && h('div', { className: 'ag-images' },
        images.length > 0 && h(ImageAttachments, { images, remove: i => remove('images', i) }),
        files.map((attachment, i) => h(FileCard, { key: i, attachment, remove: () => remove('files', i) }))),
      h('textarea', { ref: input, rows: 2, value: text, 'aria-label': '发送消息', autoFocus: true,
        className: suggestion ? 'ag-prediction' : undefined,
        placeholder: suggestion || (steerable ? '补充信息或调整当前任务' : (greeting || '') + '向 ' + (provider?.name || 'Agent') + ' 提问'),
        title: suggestion || (steerable ? '补充信息或调整当前任务' : '向 Agent 提问'),
        'aria-description': suggestion ? '建议输入“' + suggestion + '”。按 Tab 采纳，按 Esc 忽略。' : undefined,
        onCompositionStart: () => compose(true), onCompositionEnd: () => compose(false),
        onChange: e => change({ text: e.target.value }),
        onPaste: attachEvent,
        onKeyDown,
      }),
      h('div', { className: 'ag-bottom' },
        h('input', { ref: picker, hidden: true, multiple: true, type: 'file',
          onChange: e => { attachEvent(e); e.target.value = '' } }),
        h(Menu, { title: '添加内容', trigger: icon('plus', 20) },
          FilePicker && button('引用主机文件', () => browse(true), [icon('open'), '引用主机文件']),
          button('添加图片和文件', () => picker.current.click(), [icon('clip'), '添加图片和文件']),
          bound ? button('引用工作项', () => open({ type: 'issue', project }), [icon('folder'), '引用工作项'])
            : settings && button('绑定项目', settings, [icon('folder'), '绑定项目'])),
        mode && h(ModePicker, { key: provider.id, mode, provider, channel: chat?.channel, running,
          runningMode: chat?.runningMode ?? (running && chat?.mode),
          change: chat?.channel ? changeChannelMode : change }),
        h('div', { className: 'ag-spacer' },
          suggestion && button('采纳建议', accept, [h('kbd', { key: 'tab' }, 'Tab'), '采纳'], { className: 'ag-accept' }),
          upload && h('small', { role: 'status', className: 'ag-upload' }, '正在上传附件…')),
        provider && !model && h('small', null, provider.name),
        model && h(ModelPicker, { model, models, effort, change, automatic: projectDefaults || !!chat?.channel }),
        button(recording ? '停止听写' : '语音输入', dictate, icon('mic', 17), { className: recording ? 'ag-danger' : 'ag-mic' }),
        upload ? button('取消上传', () => upload.abort(), icon('close', 17), { className: 'ag-send' })
          : running && !hasContent ? button('停止', stop, icon('stop', 17), { className: 'ag-send' })
          : button(running ? '发送补充消息' : '发送', send, icon('send', 17), { className: 'ag-send', disabled }))))
}
