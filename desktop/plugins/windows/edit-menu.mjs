import { app, Menu } from 'electron'

// Target the originating web contents, including a guest that has its own focus
// and undo history. Custom renderer context menus already prevent this event.
export function installEditMenu(win, web = win.webContents) {
  web.on('context-menu', (event, { isEditable, editFlags, selectionText, dictionarySuggestions = [] }) => {
    if (event.defaultPrevented || (!isEditable && !selectionText)) return
    const cn = app.getLocale().startsWith('zh')
    const entry = (action, zh, en, enabled) => ({
      label: cn ? zh : en, enabled, click: () => { if (!web.isDestroyed()) web[action]() },
    })
    const separator = { type: 'separator' }
    const copy = entry('copy', '复制', 'Copy', editFlags.canCopy)
    const items = []
    if (isEditable) {
      for (const word of dictionarySuggestions.slice(0, 5)) {
        items.push({ label: word, click: () => { if (!web.isDestroyed()) web.replaceMisspelling(word) } })
      }
      if (items.length) items.push(separator)
      items.push(entry('undo', '撤销', 'Undo', editFlags.canUndo), entry('redo', '重做', 'Redo', editFlags.canRedo),
        separator, entry('cut', '剪切', 'Cut', editFlags.canCut), copy, entry('paste', '粘贴', 'Paste', editFlags.canPaste),
        entry('pasteAndMatchStyle', '粘贴并匹配样式', 'Paste and Match Style', editFlags.canPaste),
        entry('delete', '删除', 'Delete', editFlags.canDelete), separator, entry('selectAll', '全选', 'Select All', editFlags.canSelectAll))
    } else items.push(copy)
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}
