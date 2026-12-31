const { contextBridge, ipcRenderer, webUtils } = require('electron')

function install(client) {
  if (!process.isMainFrame) return
  const config = ipcRenderer.sendSync('flowx:bootstrap')
  if (!config || location.origin !== config.origin || location.pathname !== config.path) return
  const { role, origin, version, label, plugins, commands } = config
  contextBridge.exposeInMainWorld('__FLOWX_NATIVE__', {
    invoke(command, payload) {
      if (!commands.includes(command)) return Promise.reject(Error('Desktop command unavailable'))
      return ipcRenderer.invoke('flowx:command', command, payload)
    },
  })
  if (role === 'workbench') {
    for (const type of ['drop', 'change', 'paste']) {
      window.addEventListener(type, event => {
        if (!event.isTrusted || (type === 'change' && event.target.type !== 'file')) return
        const files = (event.dataTransfer || event.clipboardData || event.target).files
        const entries = Array.from(files || [], file => [webUtils.getPathForFile(file), file.size]).filter(([path]) => path)
        if (type === 'paste' && !files?.length && event.clipboardData?.types.includes('text/uri-list')) {
          entries.push(...ipcRenderer.sendSync('flowx:paste-files'))
        }
        contextBridge.executeInMainWorld({ func: (type, entries) => window.__FLOWX_FILES__(type, entries), args: [type, entries] })
      }, true)
    }
  }
  contextBridge.executeInMainWorld({ func: client, args: role === 'workbench' ? [origin, label, plugins] : [origin, version] })
}
