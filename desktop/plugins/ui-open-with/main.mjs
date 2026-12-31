import { app, dialog, shell } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const editors = {
  'com.microsoft.VSCode': 'VS Code', 'com.microsoft.VSCodeInsiders': 'VS Code Insiders',
  'com.todesktop.230313mzl4w4u92': 'Cursor', devin: 'Devin Desktop', 'com.barebones.bbedit': 'BBEdit',
  'org.gnu.Emacs': 'Emacs', 'com.sublimetext.4': 'Sublime Text', 'com.sublimetext.3': 'Sublime Text',
  'dev.zed.Zed': 'Zed', 'dev.zed.Zed-Preview': 'Zed Preview', 'com.exafunction.windsurf': 'Windsurf',
  'com.google.antigravity': 'Antigravity',
}
const terminals = { 'com.apple.Terminal': 'Terminal', 'com.googlecode.iterm2': 'iTerm2',
  'net.kovidgoyal.kitty': 'kitty', 'com.mitchellh.ghostty': 'Ghostty', 'dev.warp.Warp-Stable': 'Warp' }
const ides = {
  'com.apple.dt.Xcode': 'Xcode', 'com.google.android.studio': 'Android Studio', 'com.jetbrains.intellij': 'IntelliJ IDEA',
  'com.jetbrains.intellij.ce': 'IntelliJ IDEA CE', 'com.jetbrains.rider': 'Rider', 'com.jetbrains.goland': 'GoLand',
  'com.jetbrains.rustrover': 'RustRover', 'com.jetbrains.pycharm': 'PyCharm', 'com.jetbrains.pycharm.ce': 'PyCharm CE',
  'com.jetbrains.WebStorm': 'WebStorm', 'com.jetbrains.PhpStorm': 'PhpStorm', 'com.macromates.TextMate': 'TextMate',
}
const launchers = {
  'com.microsoft.VSCode': ['bin/code', 'Visual Studio Code', 'Code'],
  'com.microsoft.VSCodeInsiders': ['bin/code-insiders', 'Visual Studio Code - Insiders', 'Code - Insiders'],
  'com.todesktop.230313mzl4w4u92': ['out/cli.js', 'Cursor', 'Cursor Preview', 'Cursor Nightly'],
  devin: ['bin/devin-desktop', 'Devin'], 'com.exafunction.windsurf': ['bin/windsurf', 'Windsurf'],
  'com.google.antigravity': ['bin/antigravity', 'Antigravity'],
}
const types = [
  ['htm html'], ['pdf png jpg jpeg gif bmp tiff ico webp', 'com.apple.Preview'],
  ['mov mp4 m4v avi mkv webm mpg mpeg mp3 wav m4a aac aiff aif flac caf', 'com.apple.QuickTimePlayerX'],
  ['zip tar gz tgz bz2 tbz xz txz 7z rar', 'com.apple.archiveutility'],
  ['doc docx', 'com.microsoft.Word', 'com.apple.iWork.Pages'], ['ppt pptx', 'com.microsoft.Powerpoint', 'com.apple.iWork.Keynote'],
  ['xls xlsm xlsx csv', 'com.microsoft.Excel', 'com.apple.iWork.Numbers', 'com.apple.Numbers'],
  ['key', 'com.apple.iWork.Keynote'], ['pages', 'com.apple.iWork.Pages'], ['numbers', 'com.apple.iWork.Numbers', 'com.apple.Numbers'],
  ['sketch', 'com.bohemiancoding.sketch3'], ['fig', 'com.figma.Desktop'], ['psd', 'com.adobe.Photoshop'],
  ['ai', 'com.adobe.illustrator'], ['indd', 'com.adobe.InDesign'], ['xd', 'com.adobe.xd'],
]
const skip = new Set(['app.flowx.desktop', 'com.apple.finder', 'com.apple.finder.Open-Computer', 'com.figma.agent',
  'com.openai.sky.CUAService', 'com.spotify.installer'])
const system = { id: 'systemDefault', label: 'Default app', editor: false }

function targets(mac, file) {
  const query = args => JSON.parse(mac.applications(JSON.stringify(args)))
  const ext = extname(file).slice(1).toLowerCase()
  const preferred = types.find(([list]) => list.split(' ').includes(ext))
  if (preferred) {
    const html = /^html?$/.test(ext)
    const office = /^(docx?|pptx?|xls[xm]?)$/.test(ext)
    const apps = query({ file: html ? 'https' : file })
    const rank = ({ id }) => office && apps[0]?.id === id ? 0 : preferred.indexOf(id) + 1 || 100
    const known = new Set(skip)
    const choices = apps.filter(({ id }) => {
      if (known.has(id) || ((office || html) && id.startsWith('com.openai.codex'))) return false
      known.add(id)
      return true
    }).sort((a, b) => rank(a) - rank(b)).slice(0, 5)
    return choices.length ? choices : [system]
  }
  const installed = new Map(query({ ids: Object.keys({ ...editors, ...terminals, ...ides }) }).map(row => [row.id, row.app]))
  function resolve(entries) {
    return Object.entries(entries).flatMap(([id, label]) => {
      let path = installed.get(id)
      if (launchers[id]) {
        const [tool, ...names] = launchers[id]
        path = names.flatMap(name => ['/Applications', join(homedir(), 'Applications')].map(root => join(root, name + '.app')))
          .find(root => existsSync(join(root, 'Contents/Resources/app', tool)) &&
            (label !== 'Cursor' || existsSync(join(root, 'Contents/MacOS/Cursor'))))
      }
      return path ? [{ id, label, app: path, editor: entries !== terminals }] : []
    })
  }
  return [...resolve(editors), system, ...resolve(terminals), ...resolve(ides)]
}

async function launch(target, file) {
  if (terminals[target.id]) {
    const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
    const editor = process.env.VISUAL || process.env.EDITOR || 'vim'
    const command = 'cd ' + quote(dirname(file)) + ' && ' +
      [...editor.trim().split(/\s+/), file].map(quote).join(' ')
    if (!/\p{Cc}/u.test(command)) {
      const script = target.label === 'Terminal' ? 'tell application "Terminal"\nactivate\ndo script (item 1 of argv)\nend tell'
        : target.label === 'iTerm2' ? 'tell application "iTerm"\nactivate\nset win to (create window with default profile)\ntell current session of win to write text (item 1 of argv)\nend tell' : null
      try {
        if (script) return await run('/usr/bin/osascript', ['-e', 'on run argv\n' + script + '\nend run', command])
        if (['kitty', 'Ghostty'].includes(target.label)) return await run('/usr/bin/open', ['-na', target.app, '--args',
          ...(target.label === 'Ghostty' ? ['-e'] : []), '/bin/zsh', '-lc', command])
      } catch {}
    }
    file = dirname(file)
  }
  await run('/usr/bin/open', target.app ? ['-a', target.app, file] : [file])
}

export function openWith(ctx) {
  ctx.client('ui-open-with')
  ctx.command('file_action', 'workbench', async ({ win }, { path, action }) => {
    if (ctx.blocked() || !isAbsolute(path) || !(await stat(path)).isFile()) throw Error('找不到文件或不是普通文件')
    if (action.type === 'targets') {
      return Promise.all(targets(ctx.mac, path).map(async target => {
        const via = target.app || '/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericApplicationIcon.icns'
        const icon = await app.getFileIcon(via).then(image => image.toDataURL(), () => null)
        return { id: target.id, label: target.label, editor: !!target.editor, icon }
      }))
    }
    if (action.type === 'open') {
      const target = targets(ctx.mac, path).find(item => item.id === action.target)
      if (!target) throw Error('该应用已不可用')
      await launch(target, path)
    } else if (action.type === 'reveal') shell.showItemInFolder(path)
    else if (action.type === 'saveAs') {
      const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path, properties: ['createDirectory'] })
      if (canceled) return []
      const original = await stat(path)
      const dest = await stat(filePath).catch(() => null)
      if (!original.isFile() || (dest?.dev === original.dev && dest.ino === original.ino)) throw Error('请为副本选择不同的文件名或位置')
      const temp = join(dirname(filePath), '.flowx-' + randomUUID())
      try {
        if (action.content == null) await copyFile(path, temp, 1)
        else await writeFile(temp, action.content, { flag: 'wx', mode: 0o600 })
        await rename(temp, filePath)
      } finally { await unlink(temp).catch(() => {}) }
    } else throw Error('Unknown file command')
    return []
  })
}
