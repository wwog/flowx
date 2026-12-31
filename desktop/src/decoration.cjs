const { ipcRenderer } = require('electron')

if (process.isMainFrame) {
  ipcRenderer.on('flowx:decoration-hover', (_, inside) => {
    document.documentElement.dataset.hover = String(inside)
  })
  document.addEventListener('click', event => {
    if (event.isTrusted && event.target.closest('button')) ipcRenderer.invoke('flowx:command', 'dismiss', {})
  })
}
