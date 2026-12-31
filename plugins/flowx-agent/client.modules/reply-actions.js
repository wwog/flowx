import { t } from './locale.js'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { ActionMenu, button, Copy, icon, sentTime } from './ui.js'

// Use the rendered reply only. Neither activity text, link destinations nor
// controls inside Markdown (including the copy buttons) belong in the audio.
function spokenText(trigger) {
  const body = trigger.closest('.ag-message').querySelector(':scope > .ag-md, :scope > .ag-literal')?.cloneNode(true)
  if (!body) return ''
  for (const node of body.querySelectorAll('header, button:not([role=link]), .ag-md-image, [aria-hidden=true]')) node.remove()
  for (const node of body.querySelectorAll('p, h1, h2, h3, h4, h5, h6, br, pre, li, td, th, hr')) node.after(' ')
  return body.textContent.replace(/\s+/gu, ' ').trim()
}

function* chunks(text) {
  while (text.length > 4096) {
    const head = text.slice(0, 4096)
    const end = head.match(/^.*[。！？.!?]\s*/u)?.[0] || head.match(/^.*\s/u)?.[0] || head.replace(/[\uD800-\uDBFF]$/, '')
    yield end
    text = text.slice(end.length)
  }
  if (text) yield text
}

// Voice enumeration can be unavailable on the first click. Never wait for
// voiceschanged before calling speak() within the user's gesture.
function preferredVoice(speech, language) {
  try {
    const locale = language.replace('_', '-').toLowerCase()
    const voices = speech.getVoices?.().filter(v => v.localService) ?? []
    return voices.find(v => v.lang.replace('_', '-').toLowerCase() === locale)
      ?? voices.find(v => v.lang.toLowerCase().split(/[-_]/)[0] === locale.split('-')[0])
  } catch { return undefined }
}

// Speech synthesis has a single queue per window, shared by all providers.
let playback

function ReadAloud({ visit, fail, nativeSpeak }) {
  const readError = t('未能朗读此回复')
  const [status, setStatus] = useState('idle')
  const control = useRef(null)
  const loading = status === 'loading'
  const active = status !== 'idle'
  useEffect(() => {
    if (!active) return
    const stop = () => control.current?.()
    if (visit?.aborted) return stop()
    visit?.addEventListener('abort', stop, { once: true })
    return () => {
      visit?.removeEventListener('abort', stop)
      stop()
    }
  }, [visit, active])
  function toggle(e) {
    if (control.current) return control.current()
    playback?.()
    const controller = nativeSpeak && new AbortController()
    const speech = !nativeSpeak && window.speechSynthesis
    const text = spokenText(e.currentTarget)
    if (!text) return fail(readError)
    fail(previous => previous === readError ? '' : previous)
    const parts = chunks(text)
    const language = /\p{Script=Han}/u.test(text) ? 'zh-CN' : document.documentElement.lang || window.navigator.language
    const local = speech && preferredVoice(speech, language)
    let useDefault = false
    let current
    function finish() {
      playback = control.current = null
      setStatus('idle')
    }
    function stop() {
      finish()
      if (controller) controller.abort()
      else speech.cancel()
    }
    function error() {
      if (playback !== stop) return
      finish()
      fail(readError)
    }
    function next() {
      if (playback !== stop) return
      const part = parts.next()
      if (part.done) return finish()
      if (nativeSpeak) {
        return nativeSpeak(part.value, language, controller.signal, () => {
          if (playback === stop) setStatus('playing')
        }).then(completed => completed ? next() : error(), error)
      }
      speak(part.value)
    }
    function speak(value) {
      try {
        const utterance = new window.SpeechSynthesisUtterance(value)
        current = utterance
        if (!useDefault) {
          utterance.lang = local?.lang.replace('_', '-') ?? language
          if (local) utterance.voice = local
        }
        let started = false
        utterance.onstart = () => {
          if (playback !== stop || current !== utterance) return
          started = true
          setStatus('playing')
        }
        utterance.onend = () => { if (current === utterance) next() }
        utterance.onerror = event => {
          if (playback !== stop || current !== utterance) return
          if (!started && !useDefault && ['voice-unavailable', 'language-unavailable', 'synthesis-failed'].includes(event?.error)) {
            useDefault = true
            return speak(value)
          }
          error()
        }
        speech.speak(utterance)
      } catch { error() }
    }
    playback = control.current = stop
    setStatus('loading')
    next()
  }
  return button(loading ? t('正在加载音频…') : active ? t('停止朗读') : t('朗读'), toggle,
    loading ? h('span', { className: 'ag-speech-loading', 'aria-hidden': true }) : icon(active ? 'stop' : 'speaker', 16),
    { 'aria-pressed': active, 'aria-busy': loading,
      ...(!active && { 'data-tooltip': nativeSpeak ? t('朗读（使用本地语音）') : t('朗读（优先使用本地语音，浏览器可能使用在线语音）') }) })
}

function More({ turn, actions }) {
  const { branch, pending, visit, branchDisabled } = actions
  const [target, open] = useState(null)
  useEffect(() => {
    if (!target) return
    const close = () => open(null)
    visit?.addEventListener('abort', close, { once: true })
    return () => visit?.removeEventListener('abort', close)
  }, [target, visit])
  function show(e) {
    if (target) return open(null)
    const trigger = e.currentTarget
    const rect = trigger.getBoundingClientRect()
    open({ trigger, x: rect.left, y: rect.bottom + 4, above: rect.top - 4 })
  }
  const label = t('在新聊天中创建分支')
  return h('div', { className: 'ag-menu' },
    button(t('更多操作'), show, icon('more', 16), {
      'aria-haspopup': 'menu', 'aria-expanded': !!target, 'aria-busy': pending === turn,
    }),
    target && h(ActionMenu, { label: t('更多操作'), target, dismiss: open },
      button(label, () => {
        open(null)
        target.trigger.focus({ preventScroll: true })
        branch(turn)
      }, [icon('branch', 16), label], { role: 'menuitem', tabIndex: -1, disabled: branchDisabled, 'aria-busy': pending === turn })))
}

export function ReplyActions({ turn, latest, text, time, actions }) {
  const { visit, fail, branch, speak } = actions ?? {}
  const hasText = !!text?.trim()
  if (!hasText && !branch) return null
  return h('div', { className: latest ? 'ag-reply-actions latest' : 'ag-reply-actions' },
    hasText && h(Copy, { text }),
    hasText && (speak || (typeof window !== 'undefined' && window.speechSynthesis?.speak && window.SpeechSynthesisUtterance)) &&
      h(ReadAloud, { visit, fail, nativeSpeak: speak }),
    branch && h(More, { turn, actions }),
    sentTime(time))
}
