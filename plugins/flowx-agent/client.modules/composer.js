import { createElement as h, useEffect, useRef, useState } from 'react'
import { button, icon, Menu } from './ui.js'

const levels = { none: '无', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '超高', persistent: '持续' }
const read = file => new Promise((resolve, reject) => {
  const reader = new window.FileReader()
  reader.onload = () => resolve(reader.result)
  reader.onerror = () => reject(new Error('无法读取附件'))
  if (file.type.startsWith('image/')) reader.readAsDataURL(file)
  else reader.readAsText(file)
})

export function Composer({ project, projects, select, settings, open, draft, change, models, provider, providers,
  chooseProvider, busy, running, submit, stop, fail, chat, input }) {
  const files = useRef(null)
  const speech = useRef(null)
  const [recording, record] = useState(false)
  const model = models.find(m => m.id === draft.model) || models.find(m => m.default) || models[0]
  const effort = model?.efforts.includes(draft.effort) ? draft.effort : model?.defaultEffort
  const mode = provider?.modes.find(m => m.id === draft.mode) || provider?.modes[0]
  const images = draft.images || []
  const bound = Object.keys(project.bindings).length > 0
  const disabled = !draft.text?.trim() || busy || !provider || !model
  const send = () => {
    if (running || disabled) return
    if (images.length && !model.images) return fail('此模型不支持图片，请移除附件或切换模型')
    submit({ text: draft.text.trim(), images, mode: mode.id, model: model.id, effort })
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
    !chat && h('div', { className: 'ag-context' },
      h(Menu, { title: '选择 Agent', trigger: [icon('laptop'), '此计算机'] },
        providers.map(p => button(p.name, () => chooseProvider(p.id), [p.name, p.id === provider?.id && icon('check')], { key: p.id }))),
      h(Menu, { title: '选择项目', trigger: [icon('folder'), h('span', null, project.name)] },
        projects.map(p => button(p.cwd, () => select(p.id), [p.name, p.id === project.id && icon('check')], { key: p.id })),
        button('添加项目', () => open({ type: 'add' }))),
      button('项目设置与绑定', settings, icon('more')),
      bound && h('span', { className: 'ag-bound' }, Object.values(project.bindings).map(b => b.key).join(' · '))),
    h('div', { className: 'ag-box', onDragOver: e => e.preventDefault(), onDrop: e => {
      e.preventDefault()
      if (e.dataTransfer.files.length) attach([...e.dataTransfer.files])
    } },
      images.length > 0 && h('div', { className: 'ag-images' },
        images.map((src, i) => button('移除图片 ' + (i + 1), () => change({ images: images.filter((_, n) => i !== n) }),
          [h('img', { src, alt: '附件' }), icon('close', 14)], { key: i }))),
      h('textarea', { ref: input, rows: 2, value: draft.text || '', 'aria-label': '发送消息', autoFocus: true,
        placeholder: chat ? '继续对话' : '向 ' + (provider?.name || 'Agent') + ' 提问，或描述一个任务',
        onChange: e => change({ text: e.target.value }),
        onPaste: e => {
          if (e.clipboardData.files.length) { e.preventDefault(); attach([...e.clipboardData.files]) }
        },
        onKeyDown: e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); send() }
        },
      }),
      h('div', { className: 'ag-bottom' },
        h('input', { ref: files, hidden: true, multiple: true, type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,text/*,.json,.ts,.js,.md,.log,.py,.go,.rs',
          onChange: e => { attach([...e.target.files]); e.target.value = '' } }),
        h(Menu, { title: '添加内容', trigger: icon('plus', 20) },
          button('添加图片或文本文件', () => files.current.click(), [icon('clip'), '添加图片或文本文件']),
          button(bound ? '引用工作项' : '绑定项目', () => bound ? open({ type: 'issue', project }) : settings(), [icon('folder'), bound ? '引用工作项' : '绑定项目'])),
        mode && h(Menu, { title: '权限模式', trigger: mode.name, className: 'ag-mode' },
          provider.modes.map(m => button(m.name, () => change({ mode: m.id }), [m.name, m.id === mode.id && icon('check')], { key: m.id }))),
        h('div', { className: 'ag-spacer' }),
        provider && !model && h('small', null, provider.name),
        model && h(Menu, { title: '模型与推理强度', className: 'ag-model', trigger: [
          h('span', null, model.name.replace(/^GPT-([0-9.]+)-/, 'GPT-$1 ')), h('small', null, levels[effort] || effort)] },
          h('small', null, '模型'),
          models.map(m => button(m.name, () => change({ model: m.id, effort: m.defaultEffort }),
            [m.name, m.id === model.id && icon('check')], { key: m.id })),
          !!model.efforts.length && h('small', null, '推理强度'),
          model.efforts.map(v => button(levels[v] || v, () => change({ effort: v }),
            [levels[v] || v, v === effort && icon('check')], { key: v }))),
        button(recording ? '停止听写' : '语音输入', dictate, icon('mic', 17), { className: recording ? 'ag-danger' : 'ag-mic' }),
        button(running ? '停止' : '发送', running ? stop : send, icon(running ? 'stop' : 'send', 17),
          { className: 'ag-send', disabled: !running && disabled }))))
}
