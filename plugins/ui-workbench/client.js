import { apiRequest, importChunk, t } from '@flowx/client-modules/ui'

export const inject = ['slots']

// The DataTransfer store is readable only during the drop event.
function droppedFiles(transfer) {
  const entries = [...(transfer.items || [])].filter(item => item.kind === 'file').map(item =>
    item.webkitGetAsEntry?.() || item.getAsFile?.()).filter(Boolean)
  return entries.length ? entries : [...transfer.files]
}

export function apply(ctx) {
  const listeners = new window.AbortController()
  const { signal } = listeners
  let workbench, loading, root, current, reads
  function withEditor(run, failed) {
    if (signal.aborted) return
    if (workbench) return run(workbench)
    loading ??= importChunk(() => import('./client.modules/workbench.js')).then(({ createWorkbench }) => {
      if (!signal.aborted) workbench = createWorkbench(ctx)
    })
    void loading.then(() => {
      if (!signal.aborted) return run(workbench)
    }).catch(error => {
      loading = undefined
      if (signal.aborted) return
      console.error('[flowx workbench]', error)
      if (!workbench) failed?.(error)
    })
  }
  // Desktop notifications and file drops can arrive before the first visit.
  window.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
  }, { signal })
  window.addEventListener('drop', event => {
    if (!event.dataTransfer || event.defaultPrevented) return
    const entries = droppedFiles(event.dataTransfer)
    if (!entries.length) return
    event.preventDefault()
    withEditor(editor => editor.importFiles(entries))
  }, { signal })
  const interrupted = () => withEditor(editor => editor.openInterrupted())
  window.addEventListener('flowx-open-interrupted', interrupted, { signal })
  if (window.__flowxOpenInterrupted) queueMicrotask(interrupted)
  ctx.effect(() => () => {
    listeners.abort()
    reads?.abort()
    workbench?.dispose()
  })

  ctx.slots.register('main', props => {
    if (!root) {
      root = document.createElement('div')
      root.className = 'fx-editor'
    }
    // The shell can navigate again or unload the plugin while the chunk loads.
    const view = current = { ...props }
    let mounted = false
    function mount() {
      if (current !== view || signal.aborted) return
      root.querySelector(':scope > .flowx-error')?.remove()
      // Start independent reads while the chunk links. A superseded visit
      // must neither mount old data nor leak a rejected fetch.
      let initial
      if (!workbench) {
        reads?.abort()
        reads = new AbortController()
        initial = {
          workflows: apiRequest('/workflows', { signal: reads.signal }),
          catalog: apiRequest('/nodes', { signal: reads.signal }),
          drafts: ctx.storage.entries(),
        }
        for (const read of Object.values(initial)) read.catch(() => {})
      }
      withEditor(editor => {
        if (current !== view) return
        editor.mount(view, root, initial)
        mounted = true
      }, error => {
        if (current !== view) return
        const alert = document.createElement('div')
        alert.className = 'flowx-error'
        alert.setAttribute('role', 'alert')
        const retry = document.createElement('button')
        retry.className = 'fx-btn'
        retry.textContent = t('重试')
        retry.addEventListener('click', () => {
          alert.remove()
          mount()
        }, { once: true })
        alert.append(error.message, ' ', retry)
        root.replaceChildren(alert)
      })
    }
    mount()
    return {
      node: root,
      activate({ initial, target }) {
        if (initial) return
        if (mounted) workbench.resume(target)
        else {
          view.target = target
          if (!loading) mount()
        }
      },
      dispose() {
        if (current === view) current = undefined
      },
    }
  })
}
