import { createElement as h, useEffect, useRef, useState } from 'react'
import { button, icon, Menu } from './ui.js'
import { ModelPicker, ModePicker } from './pickers.js'

const read = file => new Promise((resolve, reject) => {
  const reader = new window.FileReader()
  reader.onload = () => resolve(reader.result)
  reader.onerror = () => reject(new Error('无法读取附件'))
  if (file.type.startsWith('image/')) reader.readAsDataURL(file)
  else reader.readAsText(file)
})

export function Composer({ project, projects, commands = [], select, settings, open, draft, change, models, provider, providers,
  chooseProvider, busy, running, submit, stop, fail, chat, input, FilePicker, greeting }) {
  const files = useRef(null)
  const speech = useRef(null)
  const [recording, record] = useState(false)
  const [browsing, browse] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [dismissed, dismiss] = useState(false)
  const text = draft.text || ''
  const prefix = text.trimStart().match(/^\/\S*/)?.[0]
  const matches = !dismissed && prefix && prefix === text.trimStart()
    ? commands.filter(c => c.name.startsWith(prefix)) : []
  const command = commands.find(c => c.name === prefix)
  function insert(name) {
    const rest = command || matches.length ? text.trimStart().slice(prefix.length).trimStart() : text
    change({ text: name + ' ' + rest })
    dismiss(true)
    input.current?.focus()
  }
  function onKeyDown(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (matches.length) {
      if (e.key === 'Escape') { dismiss(true); return }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlight((highlight + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !command)) {
        e.preventDefault()
        insert(matches[highlight % matches.length].name)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
  }
  const model = models.find(m => m.id === draft.model) || models.find(m => m.default) || models[0]
  const effort = model?.efforts.includes(draft.effort) ? draft.effort : model?.defaultEffort
  const mode = provider?.modes.find(m => m.id === (draft.mode ?? provider.defaultChatMode)) || provider?.modes[0]
  const images = draft.images || []
  const bound = Object.keys(project.bindings).length > 0
  const disabled = !draft.text?.trim() || busy || !provider || !model
  const send = () => {
    if (running || disabled) return
    if (images.length && !model.images) return fail('此模型不支持图片，请移除附件或切换模型')
    // Leave automatic channel choices unset so future messages follow the live catalog.
    submit({ text: draft.text.trim(), images, mode: mode.id,
      model: !chat?.channel || draft.model === model.id ? model.id : undefined,
      effort: !chat?.channel || draft.effort === effort ? effort : undefined })
  }
  useEffect(() => () => {
    if (speech.current) {
      speech.current.onresult = null
      speech.current.abort()
    }
  }, [])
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
  async function attach(list) {
    const target = input.current
    try {
      const next = [...images]
      let text = ''
      for (const file of list) {
        const image = /^image\/(png|gif|webp|jpeg)$/.test(file.type)
        if (!image && !file.type.startsWith('text/') && !/\.(json|md|jsx?|tsx?|py|sh|rs|go|toml|ya?ml|csv|log)$/i.test(file.name)) {
          throw new Error('请选择图片或纯文本文件')
        }
        if (file.size > (image ? 8 * 1024 * 1024 : 180000)) throw new Error('单张图片最大 8 MB，文本文件最大 180 KB')
        const content = await read(file)
        if (image) next.push(content)
        else text += '\n' + file.name + '\n\n' + content + '\n'
      }
      if (next.length > 6 || next.reduce((n, v) => n + v.length, 0) > 22000000) throw new Error('最多 6 张图片，总大小不超过 16 MB')
      if (target !== input.current) return
      change({ images: next, text: target.value + text })
      target.focus()
    } catch (e) { fail(e.message) }
  }
  return h('div', { className: 'ag-compose' },
    browsing && h(FilePicker, { mode: 'file', initial: project.cwd, onClose: path => {
      browse(false)
      if (path) change({ text: (text ? text + '\n' : '') + '文件路径 ' + JSON.stringify(path) + '\n' })
      input.current?.focus()
    } }),
    chat?.connected && h('div', { className: 'ag-hint ag-channel' }, icon('chat', 15),
      h('span', { role: 'status' }, chat.sendBlocked || 'Agent 的最终回复会同步到' + chat.channel + '。'),
      button('直发' + chat.channel, () => submit({ direct: true, text: text.trim() }), undefined, {
        title: chat.sendBlocked || '直接发送文字，不调用 Agent',
        disabled: !!chat.sendBlocked || !text.trim() || busy || running || !provider || !!images.length,
      })),
    !chat && h('div', { className: 'ag-context' },
      h(Menu, { title: '选择 Agent', trigger: [icon('laptop'), '此计算机'] },
        providers.map(p => button(p.name, () => chooseProvider(p.id), [p.name, p.id === provider?.id && icon('check')], { key: p.id }))),
      h(Menu, { title: '选择项目', trigger: [icon('folder'), h('span', null, project.name)] },
        projects.map(p => button(p.cwd, () => select(p.id), [p.name, p.id === project.id && icon('check')], { key: p.id })),
        button('添加项目', () => open({ type: 'add' }))),
      settings && button('项目设置与绑定', settings, icon('more')),
      bound && h('span', { className: 'ag-bound' }, Object.values(project.bindings).map(b => b.key).join(' · '))),
    h('div', { className: 'ag-box', onDragOver: e => e.preventDefault(), onDrop: e => {
      e.preventDefault()
      if (e.dataTransfer.files.length) attach([...e.dataTransfer.files])
    } },
      !!matches.length && h('div', { className: 'ag-popup ag-commands', role: 'listbox', id: 'ag-commands', 'aria-label': 'Flowx 指令' },
        matches.map((c, i) => button(c.name, () => insert(c.name), [h('strong', null, c.name), h('small', null, c.hint)],
          { key: c.name, id: 'ag-command-' + i, role: 'option', 'aria-selected': i === highlight % matches.length,
            onMouseDown: e => e.preventDefault() }))),
      command && !matches.length && h('div', { className: 'ag-hint' }, command.hint,
        button('取消指令', () => { change({ text: text.trimStart().slice(prefix.length).trimStart() }); input.current.focus() }, icon('close', 14))),
      images.length > 0 && h('div', { className: 'ag-images' },
        images.map((src, i) => button('移除图片 ' + (i + 1), () => change({ images: images.filter((_, n) => i !== n) }),
          [h('img', { src, alt: '附件' }), icon('close', 14)], { key: i }))),
      h('textarea', { ref: input, rows: 2, value: draft.text || '', 'aria-label': '发送消息', autoFocus: true,
        placeholder: (greeting || '') + '向 ' + (provider?.name || 'Agent') + ' 提问' +
          (commands.length ? '，输入 / 使用指令' : ''),
        title: commands.length ? '输入 / 使用指令' : '向 Agent 提问',
        'aria-controls': matches.length ? 'ag-commands' : undefined,
        'aria-activedescendant': matches.length ? 'ag-command-' + (highlight % matches.length) : undefined,
        onChange: e => { setHighlight(0); dismiss(false); change({ text: e.target.value }) },
        onBlur: () => dismiss(true),
        onPaste: e => {
          if (e.clipboardData.files.length) { e.preventDefault(); attach([...e.clipboardData.files]) }
        },
        onKeyDown,
      }),
      h('div', { className: 'ag-bottom' },
        h('input', { ref: files, hidden: true, multiple: true, type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,text/*,.json,.ts,.js,.md,.log,.py,.go,.rs',
          onChange: e => { attach([...e.target.files]); e.target.value = '' } }),
        h(Menu, { title: '添加内容', trigger: icon('plus', 20) },
          commands.map(c => button(c.name, () => insert(c.name), undefined, { key: c.name })),
          FilePicker && button('引用主机文件', () => browse(true), [icon('open'), '引用主机文件']),
          button('添加图片或文本文件', () => files.current.click(), [icon('clip'), '添加图片或文本文件']),
          bound ? button('引用工作项', () => open({ type: 'issue', project }), [icon('folder'), '引用工作项'])
            : settings && button('绑定项目', settings, [icon('folder'), '绑定项目'])),
        mode && (chat?.channel ? h('small', null, mode.name) : h(ModePicker, { mode, provider, change })),
        h('div', { className: 'ag-spacer' }),
        provider && !model && h('small', null, provider.name),
        model && h(ModelPicker, { model, models, effort, change, automatic: !!chat?.channel }),
        button(recording ? '停止听写' : '语音输入', dictate, icon('mic', 17), { className: recording ? 'ag-danger' : 'ag-mic' }),
        button(running ? '停止' : '发送', running ? stop : send, icon(running ? 'stop' : 'send', 17),
          { className: 'ag-send', disabled: !running && disabled }))))
}
