import { t } from './locale.js'
import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { browserText, displayMessage, MentionInput } from './browser-mention.js'
import { button, Copy, icon, sentTime } from './ui.js'
import { FileCard, ImageAttachments } from './files.js'

function Editor({ message, editor }) {
  const [text, change] = useState(message.text)
  const [error, fail] = useState('')
  const [sending, wait] = useState(false)
  const input = useRef(null)
  useLayoutEffect(() => {
    input.current.focus({ preventScroll: true })
    input.current.setSelectionRange(text.length, text.length)
    // A long prompt can shrink to a short editor above the reader's viewport.
    const box = input.current.closest('.ag-edit-message')
    const list = box.closest('.ag-messages')
    const bounds = list.getBoundingClientRect()
    const rect = box.getBoundingClientRect()
    if (rect.top < bounds.top || rect.height > bounds.height) list.scrollTop += rect.top - bounds.top
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
  }, [])
  const disabled = sending || !editor.send || (!text.trim() && !message.images?.length && !message.files?.length)
  async function submit() {
    if (disabled) return
    wait(true)
    fail('')
    try { await editor.send(text.trim()) }
    catch (e) { fail(e.message); wait(false) }
  }
  return h('div', { className: 'ag-box ag-edit-message' },
    h(MentionInput, { input, titles: message.browserTitles, rows: 2, value: text, 'aria-label': t('编辑消息'), readOnly: sending,
      onChange: e => change(e.target.value), onKeyDown: e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape' && !sending) { e.preventDefault(); editor.cancel() }
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!editor.newer && !e.repeat) submit() }
      } }),
    editor.newer && h('small', { role: 'status' }, t('编辑期间有新消息，请检查后再发送。')),
    h('small', null, t('发送后将替换原回复并移除后续消息。文件改动和已执行的命令不会撤销。')),
    error && h('div', { className: 'ag-error', role: 'alert' }, error),
    h('footer', null, button(t('取消'), editor.cancel, undefined, { disabled: sending }),
      button(editor.newer ? t('发送并移除后续消息') : t('发送'), submit, undefined, { disabled, className: 'ag-primary' })))
}

export function UserMessage({ message, images, edit, editor, sentAt = message.sentAt }) {
  const { text, files, responses } = message
  const editing = !!editor
  const restore = useRef(null)
  const pencil = useRef(null)
  function begin() {
    restore.current = pencil.current.closest('.ag-messages').scrollTop
    edit()
  }
  useLayoutEffect(() => {
    if (editing || restore.current === null) return
    if (pencil.current) {
      pencil.current.closest('.ag-messages').scrollTop = restore.current
      pencil.current.focus({ preventScroll: true })
    }
    restore.current = null
  }, [editing])
  const body = !editing && (responses?.length ? h('dl', { className: 'ag-responses' },
    responses.map(({ question, answer }, i) => h('div', { key: i },
      h('dt', null, question), h('dd', null, answer)))) : browserText(text, message.browserTitles))
  return h('div', { className: message.type === 'user' ? 'ag-prompt ag-steer' : 'ag-prompt', 'data-sent-at': sentAt },
    !!images?.length && h('div', { className: 'ag-sent-images' }, h(ImageAttachments, { images })),
    (!!body || !!files?.length) && h('div', { className: message.type === 'user' ? 'ag-user ag-followup' : 'ag-user' },
      files?.map((attachment, i) => h(FileCard, { attachment, key: i })), body),
    editing ? h(Editor, { message, editor }) : h('div', { className: 'ag-user-actions' },
      sentTime(sentAt),
      !!text && h(Copy, { text: displayMessage(text, message.browserTitles), label: t('复制消息') }),
      edit && button(t('编辑消息'), begin, icon('rename', 15), { ref: pencil })))
}
