# 插件开发与安装

[系统架构](architecture.md) · [内核与生命周期](kernel.md) · [HTTP API](api.md) · [运行时](runtime.md)

一个插件是一个带 `plugin.json` 的文件夹。主机入口 `entry` 在 Node.js 中运行，浏览器入口 `client` 在工作台中运行。两者至少提供一个。插件可以同时提供接口和页面，两个入口各自声明依赖，通过 HTTP 交换数据。

## 选择扩展入口

| 目标 | 依赖与注册方式 | 参考实现 |
| --- | --- | --- |
| 新增画布步骤 | 注入 `nodes`，在同步 `apply` 中调用 `ctx.nodes.register` | [人工确认](../packages/node-human/src/index.ts) |
| 接收外部事件 | 注入 `server` 和 `workflows`，注册路由并调用 `start` 或 `resume` | [Webhook](../plugins/trigger-webhook/src/index.ts) |
| 复用一个服务 | 提供方调用 `ctx.provide`，消费方用 `inject` 声明服务名 | [节点注册表](../plugins/flowx-nodes/src/index.ts) |
| 添加导航页 | 客户端注入 `slots` 和 `shell`，用 `ctx.shell.registerPage` 挂载 | [外部天气插件](https://github.com/wwog/flowx-marketplace/tree/main/flowx-city-weather) |
| 接入应用或 Agent | 应用插件注入 `apps`，注册连接器和分类视图。Agent 插件注入 `agents` 并注册聊天提供者 | [应用连接](apps.md#连接插件的架构)和 [Agent 提供者](agent.md) |

首方主机插件一般把实现放在 `packages/`，再从 `plugins/flowx-*/` 的入口导出。外部插件只需交付自己的完整目录。安装器不安装依赖，也不运行构建脚本。

## 主机平台

`plugin.json` 可用 `platforms` 声明运行主机。省略时支持所有平台。声明时必须是非空且无重复项的数组。系统可选 `macos`、`windows`、`linux`，可附加 `-arm64` 或 `-x64` 指定架构。每一项单独匹配，满足任意一项即可安装。

```json
{
  "name": "native-example",
  "version": "1.0.0",
  "platforms": ["macos-arm64", "windows-x64", "linux"],
  "entry": "./index.mjs"
}
```

上述配置支持 Apple 芯片的 Mac、x64 Windows 和任意架构的 Linux。按运行 Flowx 的 Node 进程判断，连接工作台的浏览器系统不会影响结果。只声明实际可运行的目标。跨平台插件可省略此字段，原生插件应核对随包的二进制文件。

工作台显示不兼容原因并禁用安装，更新提示和批量更新仅包含适用版本。主机也会校验下载的清单、本地目录和 Git 来源。在其他主机上打开数据目录时，不兼容的插件保留在列表中，可查看、导出或移除。静态检查与投稿可以跨平台进行。

## 实作一个文本转大写节点

以下示例借用仓库里的 SDK 和 esbuild 生成一个独立的插件目录。请先在仓库根目录执行 `pnpm install`。把下面两个文件保存在 `data/plugin-dev/my-upper/` 中。

**plugin.json**

```json
{
  "name": "my-upper",
  "version": "0.1.0",
  "description": "把输入文本转换成大写",
  "entry": "./index.mjs",
  "hotReload": true
}
```

**source.ts**

```ts
import type { Context } from '@flowx/kernel'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes']

export function apply(ctx: Context) {
  ctx.nodes.register(defineNode({
    name: 'my.upper',
    title: '转成大写',
    description: '将文本中的字母转成大写。',
    effect: 'pure',
    input: z.object({ text: z.string().describe('原文') }),
    output: z.object({ text: z.string().describe('大写文本') }),
    execute({ text }) {
      return { text: text.toUpperCase() }
    },
  }))
}
```

在仓库根目录打包并执行下面的验证。打包让复制到其他目录的插件仍能找到依赖。框架本身直接运行 TypeScript。

```bash
dir=data/plugin-dev/my-upper
pnpm exec esbuild "$dir/source.ts" --bundle --platform=node --format=esm --outfile="$dir/index.mjs"
pnpm flowx plugin check "$dir"
pnpm flowx plugin test "$dir" --node my.upper --input '{"text":"hello"}'
```

成功时最后一条命令的 JSON 包含 `"ok":true` 和 `"output":{"text":"HELLO"}`。在「插件 → 安装插件」中从本机路径安装 `data/plugin-dev/my-upper`。安装生效后，在画布中搜索「转成大写」。假设该步骤的 ID 是 `upper`，下游用 `{{upper.text}}` 读取输出。

### 节点契约

- 工作流检查会读取 `input` 的 Zod schema、字段标题和默认值。固定输入无效时，卡片和属性面板会显示原因。工作流错误会阻止开启定时触发。网络失败和依赖运行数据的异常由 `execute` 抛出，工作台在顶部提示和执行历史中显示原因。
- 条件字段在 `input` 中设为可选，在节点的 `fieldRules` 中声明联动。例如 `fieldRules: { text: { selector: 'messageType', cases: { text: 'required', at: 'optional' } } }` 表示文字消息必须有正文，@ 消息可省略正文，其他类型隐藏正文。选择器未填写时采用 schema 默认值。可用 `resetOn: ['chatId']` 声明切换会话时清除原选择。运行时仍须校验模板解析后的输入。
- 需要在 Apps 绑定账号的节点声明 `requiresApp: 'jira'`，值为连接器 ID。框架统一检查本机绑定、连接状态和连接器的 `checkConfig`，解绑时关闭直接使用该节点的画布自动触发。重新绑定后须手动开启。节点无需自行订阅绑定事件或操作工作流开关。依赖由配置决定时，可用同步只读函数 `requiresApp(config, dynamic)` 返回连接器 ID。无需绑定或只有运行时才能确定时返回 `undefined`。
- 可选的同步只读函数 `unavailable()` 在节点不可用时返回 `{ message, disableSchedule? }`，可用时返回 `undefined`。`message` 简述原因和修复方法。临时断线时省略 `disableSchedule`，其他需要持久关闭定时触发的不可用状态可设为 `true`。这类节点从可添加列表和可执行注册表中隐藏，已有卡片保留标题、提供者、配置和警告。状态变化后通过 `flowx/nodes-changed` 通知工作台和调度器重新检查。
- 可选的 `checkConfig(config, dynamic, location)` 用于检查当前主机上的依赖。前两个参数是原始配置的副本和含模板的顶层字段名集合。请跳过依赖动态值的判断，发现问题时返回可直接显示的简短原因，通过时返回 `undefined`。导入、读取与保存都会调用此函数，请保持同步、只读，不请求远端服务。执行时仍需校验实际输入和资源状态。
- 对相邻节点有约束时，检查阶段用 `location.nextStep?.()`、执行阶段用 `exec.nextStep?.()` 读取普通出口直连节点的 `id`、`type` 和配置副本。执行时以本次运行固定的工作流版本为准。`exec.previousOutput?.(type)` 仅在刚完成的指定类型节点通过普通出口进入本节点时返回其输出副本。合流时只看本次实际路径。单独执行本节点且存在该类型的直连上游时，读取会报错，须改用「运行到此节点」。
- `name` 是全局唯一的节点类型。`title` 和 `description` 保持简短，详细用法放在 `help`，工作台用「?」展示。外部节点省略 `builtin`，界面显示 `[plugin]` 和注册插件名。随系统提供的节点使用 `builtin: true`，显示 `[built-in]`。
- [SDK](../packages/sdk/src/index.ts) 的 `defineNode` 用 Zod 推导输入输出类型。独立插件也可自带 Zod 4 直接注册定义对象。运行时校验输入和输出，工作台从 JSON Schema 生成表单。输入、输出和挂起数据都必须能表示为 JSON。
- `execute(input, exec)` 可以异步执行。`exec` 提供 `runId`、`callIndex`、`attempt`、`signal` 和 `idempotencyKey`。同一次调用的重试共享幂等键。将 `signal` 传给可取消的操作。
- 等待回答时调用 `exec.suspend(payload)`，它不会返回。不要捕获该控制流信号。运行时保存输出 schema 快照，恢复时将应答作为这一次的输出，后续操作应放在下一个节点。
- 调用失败时，用 `FlowxError` 的 `kind` 表达错误类型。例如服务限流可以抛出 `new FlowxError('RATE_LIMIT', '服务限流', { kind: 'transient', retryAfterMs: 5000 })`。结果未知时使用 `uncertain`。详见[重试与人工核实](runtime.md#错误分类退避与人工核实)。

| `effect` | 如何选择 | 进程中断时有开始记录但无结果 |
| --- | --- | --- |
| `pure` | 纯计算，如文本转换 | 在次数上限内可自动重做 |
| `idempotent` | 相同请求重复执行安全，如使用幂等键去重 | 在次数上限内可自动重做 |
| `external` | 可能重复产生外部影响，如发布消息 | 转为中断，先人工核实 |

自动恢复会同时检查历史记录和当前实现的 `effect`。缺少节点或任一方为 `external` 时暂停核实。不要仅为了开启重试就把写操作标为幂等。

## 添加一个浏览器页面

需要同时支持中文和英文时，按[插件国际化规范](i18n.md)使用 `@flowx/client-modules/i18n`。导航和设置标签支持语言对象。客户端入口可导出 `translate` 提供节点、触发器和应用的展示词条。

纯前端插件只需要下面两个文件。把它们放在同一文件夹中即可安装。

**plugin.json**

```json
{ "name": "my-page", "version": "0.1.0", "client": "./client.js" }
```

**client.js**

```js
export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'my-page', label: '示例', icon: '✦', order: 20, cache: 'default' }, () => {
    const page = document.createElement('section')
    page.textContent = '这是一个独立的视图插件。'
    return page
  })
}
```

视图可返回 DOM、字符串、数组或 `{ node, activate, deactivate, dispose }`。三个生命周期方法均可省略。有定时器、事件订阅或 React 根节点时，在 `dispose` 中清理。浏览器可以直接导入 `react`、`react-dom/client` 和 JSX runtime，主机提供共享模块。参见[React 页面示例](../tests/fixtures/flowx-nav-test/client.js)。升级共享 React 依赖后可用 `pnpm build:react-vendor` 更新产物。

页面配色可复用 `var(--fx-bg)`、`var(--fx-ink)`、`var(--fx-border)` 等主题变量。需要专用颜色时，从 `@flowx/client-modules/ui` 导入 `themePalette`，将 `themePalette({ 'rss-highlight': ['#b64a12', '#ffa673'] })` 返回的 CSS 放入样式表，使用 `var(--fx-rss-highlight)`。键名加插件前缀以避免重名，颜色依次为浅色和深色。此写法支持 macOS 14.0 的 WebKit，参见 [RSS 示例](https://github.com/wwog/flowx-marketplace/blob/main/flowx-rss/client.js)。

焦点提示复用工作台样式。点击、触摸和弹窗自动聚焦时不要用 `:focus` 或 `:focus-within` 添加描边、高亮边框或阴影。复合控件需要自定义键盘提示时，结合 `:root[data-fx-keyboard]` 和 `:focus-visible`，保留键盘访问和原有焦点。

给纵向滚动容器加 `fx-scroll` 类，再按需设置高度或最大高度。已有独立选择器的组件也可从 `@flowx/client-modules/ui` 导入 `scrollPane`，把它插入 CSS 声明块。两者都处理溢出和滚动条留位，无需再写 `overflow`。纯横向列表只设置自己的横向滚动规则。

单文件与多文件入口均使用已经发布的模块快照。磁盘改动经刷新发布后才对客户端可见。多文件入口 `client.js` 可以相对导入 `./client.modules/` 下的普通 `.js` 文件。宿主将文件路径和内容一起计算版本，忽略隐藏项、符号链接和 `node_modules`。其他依赖应打包进插件。客户端清单通过 `/flowx/client-events` 推送，刷新和回退规则见[浏览器内核](kernel.md#浏览器内核与热更新)。

### 一级页面的缓存与生命周期

`ctx.shell.registerPage(meta, view)` 返回 `{ id, slot, setLabel }`。调用 `setLabel(value)` 可用与 `meta.label` 相同的字符串或多语言标签更新导航、隐藏视图列表和当前页面标题。更新不重新激活页面，注销后旧句柄失效。

在 `ctx.shell.registerPage(meta, view)` 的第一个参数中声明 `cache`。只需注册一次。未声明策略或策略值无法识别时，页面按普通缓存规则处理。已有插件无需实现生命周期方法即可使用默认缓存。页面内部标签由插件自己管理。

| `cache` | 离开页面时的处理 |
| --- | --- |
| `default` | 保留实例，容量不足时按最久未访问优先淘汰 |
| `disposable` | 立即释放，下次打开重新创建 |
| `pinned` | 申请常驻，获得名额后免于 LRU 淘汰，仍会在插件热更新或卸载时释放 |

每个窗口有 8 个页面实例名额，含当前页面。最多 7 页永久常驻。工作流、Apps、Agent 和插件页各预留 1 个，其他插件的视图按申请顺序共享 3 个名额。同一插件的多个页面分别计数。注册时即申请名额，首次访问时才创建实例。名额已满时，新的常驻申请按 `default` 处理并在控制台提示，有空位后按申请顺序递补。`page.setCache('pinned')` 遵守同一规则。

可在插件面板的搜索框中筛选策略，或查看详情中的「注册视图」。筛选依据实际基础策略。临时任务锁不占用常驻名额，不改变筛选分类。若任务锁使所有后台页面都无法淘汰，允许暂时超出实例预算，释放锁后重新检查。缓存只存在于内存，重要草稿仍用异步 `ctx.storage` 保存。

视图工厂参数中的 `page.active` 表示页面是否在前台。`page.cache` 返回实际策略，`page.setCache('default')` 等调用可以修改基础策略。重要操作可以临时锁定页面，多次锁定需要分别释放。每个释放函数重复调用只生效一次。

```js
async function save(page, storage, draft) {
  const release = page.pin()
  try {
    await storage.set('draft', draft)
  } finally {
    release()
  }
}
```

- `activate({ initial, target, signal })` 在首次挂载、从缓存返回或明确指定跳转目标时调用。首次挂载时 `initial` 为真。用 `target` 处理本次定位，普通返回不会重放旧目标。重复点击当前导航项不会触发激活。
- `deactivate()` 在离开页面时调用。此时 `page.active` 为假。离开或收到新的定位目标时，上一轮激活的 `signal` 会中止。只将前台轮询、订阅等绑定到它。需要跨页面继续的保存、提交等操作应独立管理。
- `dispose()` 在淘汰、主动释放或插件卸载时执行一次，用于清理 React 根、事件监听和剩余任务。缓存期间主体与侧栏会暂时移出文档，`node.isConnected` 为假时实例仍可能被复用。

## 媒体预览

[flowx-media-preview](../plugins/flowx-media-preview/client.js) 是独立页面插件。通过 `ctx.get('mediaPreview')` 获取共享 React 组件。传入稳定的 `images` 数组，每项有图片说明 `alt`，以及已获准展示的 `src` 或异步 `load(signal)`。后者返回图片 Blob，由调用方控制来源和读取权限。

```js
const Preview = ctx.get('mediaPreview')
const images = [{ src: imageUrl, alt: '操作截图' }]
return Preview ? createElement(Preview, { images }) : '请启用媒体预览插件'
```

可传入 `renderThumbnail(button, index)`，用容器包住原缩略图按钮，添加并列的移除按钮等控件。所有异步图片都加载失败时可用 `onUnavailable()` 收起空组。组件挂载时加载图片，缩略图和预览窗口共用原图。

在原位置保留同一图片对象，或给异步图片指定稳定的 `key`，即可在追加图片时复用已加载的预览。来源改变时需更换 `key`。移除、更换图片或卸载组件时中止相应读取并释放组件创建的临时地址。调用方传入的 `src` 由调用方管理。缓存页面离开前可卸载预览，另挂一组只含 `alt` 的等高占位，便于返回时恢复滚动位置。可选依赖可监听 `modules-changed` 重新获取组件，参见 [Agent 页面](../plugins/flowx-agent/client.js)。

## 主机文件选择器

启用 `flowx-file-picker` 后，页面插件可以通过 `ctx.get('filePicker')` 获取共享 React 组件。需要强依赖时将 `filePicker` 加入页面的 `inject`。组件挂载时打开，关闭时由调用方卸载。

- `mode` 取 `directory` 选择文件夹，取 `file` 选择普通文件。
- `initial` 可传主机上的绝对目录，省略时从主目录开始。
- `onClose(path)` 在确认时收到绝对路径，取消时收到 `null`。

组件使用[主机目录接口](api.md#主机文件选择器)。选择文件只会返回路径，读取或修改文件仍由使用方决定。参见 [Agent 添加项目](../plugins/flowx-agent/client.modules/projects.js)。

## 桌面窗口

桌面工作台启动时在客户端上下文提供 `desktop`。普通浏览器和主机插件没有这个服务。跨环境的页面用 `ctx.get('desktop')` 检测，在浏览器里仍可使用 `ctx.shell.navigate`。仅在桌面加载的客户端入口也可以声明 `inject = ['desktop']`。

```js
async function openSettings(ctx) {
  const desktop = ctx.get('desktop')
  if (!desktop) return ctx.shell.navigate('settings')
  await desktop.open({ label: 'preferences', page: 'settings', width: 960, height: 720 })
  await desktop.resize(1040, 760, 'preferences')
}
```

- `desktop.label` 是当前窗口标识，主窗口为 `main`。`open` 要求提供唯一的 `label`，同名窗口已存在时将其聚焦。`page` 是可选的已注册页面 ID，只能打开当前工作台内的页面。窗口标识和页面 ID 均以字母或数字开头，允许英文字母、数字、下划线和连字符，最长 80 个字符。页面 ID 还可包含点。
- `desktop.filesForEvent(event)` 接收原生 `change`、`drop` 或 `paste` 事件，返回本次选择、拖入或粘贴的文件数组。每项包含 `name`、`size`，有本地路径时提供 `path`，有浏览器文件对象时提供 `file`。未收到原生文件信息时返回 `undefined`，页面可沿用 DOM 的文件列表。React 组件传入 `event.nativeEvent`。
- `open` 的 `width` 和 `height` 用于首次打开。再次打开同名窗口时，桌面版优先恢复上次保存的尺寸和位置。需要主动调整已打开的窗口时，调用 `resize`。
- `close('main')` 与主窗口关闭按钮均将主窗口最小化。`focus('main')` 可恢复窗口。其他工作台窗口的 `close` 会关闭对应窗口。
- `restart()` 重启整个桌面应用及其托管的主机，影响所有窗口。只在用户明确点击重启后调用。
- 页面可直接使用 `<a href="…">`。点击跨源 HTTP 或 HTTPS 链接时，桌面版会调用系统默认浏览器。`mailto:` 和 `tel:` 交给系统对应的应用处理。同源链接、带 `download` 的链接和已调用 `preventDefault()` 的点击沿用页面原有行为。
- `resize(width, height, label?)` 使用逻辑像素，范围为 360×300 至 8192×8192。`focus(label?)`、`minimize(label?)`、`toggleMaximize(label?)`、`close(label?)` 和调整大小在省略标识时操作当前窗口。`startDragging()` 可在鼠标按下时拖动当前窗口。
- 页面标题栏可使用包含 `h1` 的 `header`，自定义标题栏可加 `fx-titlebar` 类。网页版和桌面版的标题栏与侧栏导航文字均不可选中。输入框和可编辑区域可以正常选字。
- 桌面版标题栏的文字和空白处、窗口顶部 50 个 CSS 像素内的空白区均响应鼠标左键拖动和双击最大化。按钮、链接、可编辑区域、分隔条、带交互角色的控件及其子元素保留自身操作。插件可在容器上标记 `data-no-drag` 或在处理 `mousedown` 时调用 `event.preventDefault()`，避免触发窗口拖动。
- 操作均返回 Promise。窗口服务只向本次启动的本机工作台开放，所有已加载的客户端插件都可使用。请只安装可信插件。

## 插件市场与仓库格式

点击 **插件** 默认进入市场。选择仓库，按类型筛选或搜索名称、简介和类型。插件可以属于多个类型，没填类型或类型列表为空时归入 **其他**。图标右下角的绿色勾表示本机已有该插件，名称前的蓝点表示有可用更新，名称后的蓝色认证图标表示官方插件。将指针停在图标上或用 Tab 键选中插件即可查看简介、安装状态和版本变化。点击「官方」标识可查看该插件在默认市场仓库中的源码。其他作者的用户名链接到 GitHub 主页。也可继续按 Tab 移到链接，按 Enter 打开。按 Esc 收起详情并回到插件图标。

浏览全部插件时，列表上方按索引顺序展示最多三个推荐插件。点击横幅会把显示名称填入搜索框，按唯一插件名精确筛选。编辑搜索词后恢复普通搜索。点击搜索框右侧的 **×** 可清除搜索词和类型筛选，恢复当前仓库的全部插件和横幅。在「可更新」页清空搜索时仍只显示可更新的插件。每条推荐停留 3 秒，白色指示条从左向右增长。填满后，下一条从右侧推入，也可点击圆点切换。启用系统的减少动态效果时只手动切换。搜索、按类型筛选或查看更新时隐藏推荐。

点击未安装的插件图标开始下载。图标中央显示进度环，下方标明当前步骤。可以继续点击其他图标并发下载。失败时悬停或聚焦可查看原因。多个审批窗叠放时，从最上面的窗口开始，逐个核对来源与注册信息，再点击 **批准安装** 或取消。安装成功后保留当前列表、搜索词和滚动位置，点击有蓝点的图标开始更新，点击没有蓝点的已安装插件打开详情。也可以随时从侧栏查看已安装插件的详情。移除自定义仓库会保留已安装的副本。

每个市场的插件列表和仓库内的缩略图都保存在本机数据库中。打开市场时先显示已保存的列表，只有首次没有缓存时需要等待。主机启动后在后台刷新所有仓库，切换页面、标签或仓库不会重新拉取。刷新失败时页面会显示提示，并保留上次成功的列表。点击仓库选择框内的刷新图标可重试当前仓库。悬停在仓库名称上可查看地址、分支、目录和提交版本。

**插件** 和 **插件市场** 入口同时显示可更新的插件数，多个仓库提供同名新版时只计一次。仓库选择框中的数量按各仓库分别统计。后台检测只提示版本，所有更新都需要手动批准。

市场按插件名比较列表和当前安装副本的版本，包括已停用的副本。市场按语义化版本顺序比较，支持可选的 `v` 前缀和简写（`1`、`1.2`），忽略构建信息。例如 `1.10.0` 高于 `1.9.0` 和 `1.10.0-rc.1`。未填版本、版本不可比较、相等或更低时不提示更新。

在 **可更新** 列表中，同名插件只显示所有成功读取的市场中与主机兼容且版本最高的一项。最高版本相同时，优先选择默认市场，其余按仓库添加顺序选择。点击 **重新检测** 可刷新全部市场。检测结束后，点击 **一键更新全部** 可跨市场更新。若要指定来源，切换到 **浏览市场** 并选择仓库，批量更新只处理该仓库。两个列表都支持点击图标单独更新，搜索和类型筛选只影响显示范围，不限制批量更新的范围。

批量操作只需审批一次。弹窗会列出每个插件的旧版、新版、来源和注册内容。预览失败的插件会在审批时标明并跳过。按名称匹配的安装副本可能来自其他来源，请仔细核对所选仓库。点击 **批准更新** 后按顺序逐个替换，失败项会显示原因。停用的插件仍保持停用。系统和外部目录不会被覆盖。

点击 **添加仓库**，填写 HTTPS Git 地址或主机可访问的本地 Git 地址（如 `file:///Users/me/my-market`）。可以指定分支或标签，留空时使用仓库默认分支。市场目录也可留空，默认使用仓库根目录。点击 **验证并添加** 后，主机调用 Git 读取并验证索引，成功后保存仓库设置。

市场根目录放一个 UTF-8 编码的 `index.jsonl`，每个插件独占一行。文件上限 1 MiB，忽略空行。例如独立市场的[默认索引](https://github.com/wwog/flowx-marketplace/blob/main/index.jsonl)中有以下条目。

```jsonl
{"name":"flowx-city-weather","title":"城市天气","version":"0.2.0","description":"按城市查询实时天气与七天预报。页面与工作流共享一小时缓存。","dir":"flowx-city-weather","image":"flowx-city-weather/icon.svg","types":["功能增强","工作流节点"],"banner":"查看未来七天的天气，让工作流在下雨前提醒你带伞。","maintainers":[52596552],"owner":"wwog"}
```

| 字段 | 含义 |
| --- | --- |
| `name` | 必填。与 `plugin.json` 一致，在本索引中唯一 |
| `dir` | 必填。相对市场根目录的插件文件夹，须直接包含 `plugin.json`。目录和插件文件不能使用符号链接 |
| `title`、`description` | 可选。显示名称和简介，省略标题时显示插件名 |
| `platforms` | 可选。与 `plugin.json` 的[主机平台](#主机平台)声明一致。默认市场由 CI 从清单生成 |
| `types` | 可选。字符串数组，类型名称由仓库定义。去掉首尾空白，忽略空项和重复项 |
| `owner` | 默认市场投稿必填。由投稿服务写入当前 GitHub 用户名，不含 `@`。默认市场的 `wwog` 显示为「官方」。自定义市场可省略此字段，填写 `wwog` 会按未署名处理 |
| `maintainers` | 默认市场投稿必填，数组只含首次投稿人的 GitHub 数字 ID。由投稿服务填写 |
| `banner` | 可选。非空的纯文本推荐语。横幅使用插件标题和图标，建议用一句话介绍用途。超过三条时只展示前三条 |
| `version` | 可选。填写时必须与 `plugin.json` 一致 |
| `image` | 可选。HTTPS 图片地址或相对市场根目录的 PNG、JPEG、WebP、GIF、SVG 文件。本地缩略图每张上限 256 KiB，每次合计上限 4 MiB |

默认市场读取独立仓库 [wwog/flowx-marketplace](https://github.com/wwog/flowx-marketplace) 的 `main` 分支根目录。获取失败时可浏览上次成功缓存的索引。预览、安装和更新需要连接仓库。

下载时发现仓库有新提交，市场会自动同步列表，按插件名继续预览。审批窗显示本次下载的版本。若审批期间仓库再次变化，市场会同步列表并停止这次安装，重新点击插件图标即可核对新版，无需手动刷新。

## 向默认市场投稿

1. 在 **插件 → 插件市场 → 上架插件** 选择开发目录、外部目录、安装副本或本机文件夹。投稿入口仅在插件市场显示。使用安装副本前，请核实再发布权限和本机数据。系统插件不能投稿。
2. 展示名称、简介和分类用于市场卡片。**支持平台** 从清单预选，可同时选择多个系统和架构。勾选同一系统的「全部架构」会取消该系统的架构限定。全部留空时移除平台声明。表单只改投稿副本的 `plugin.json`，本地源文件保持不变。图标可选插件目录内不超过 256 KiB 的图片。更新说明会出现在 PR 中。**保存草稿** 保存来源、文案与平台选择，继续编辑本机文件夹的草稿时要重新选择文件。
3. [连接 GitHub](apps.md#github)，点击 **检查并预览**。主机静态检查清单、入口、文件名和常见密钥，不会执行插件。请人工复核文件变化、注册内容、索引和 PR 说明。单个插件最多 4000 个文件、32 MiB 原始内容。排除隐藏文件、依赖、缓存、日志和本地数据，拒绝凭据文件和链接。插件需要自带运行所需依赖或使用平台接口。
4. 勾选公开发布确认后，Flowx 在你的公开 Fork 上推送独立分支并向 `wwog/flowx-marketplace:main` 提交 PR。仓库所有者在界面投稿时使用同仓分支。**推送就会公开源码**，关闭 PR 不会撤回已公开的代码。推送后网络中断时，可在 **我的投稿** 重新检查并继续。
5. 投稿成功后只清除本次提交对应的草稿。在其他窗口保存的新草稿会保留。打开 **我的投稿** 查看审核状态及 PR。按意见修改源文件，点 **更新投稿**，重新核对并提交到原 PR。若同一插件已被更新，请基于最新版本重新预览。分支被外部修改时需在 GitHub 处理。合并后，刷新默认市场取得对应版本即显示 **已上架**。被关闭的投稿可重新发起。
6. 升级时用首次投稿的账号，保留原文件并提高 `plugin.json` 的版本号。即使本机没有投稿记录，也可通过 **上架插件** 选择同名插件目录，Flowx 按主分支清单识别升级。更换 GitHub 用户名后可重新连接同一账号。仅修改构建标记或缩写版本号不算升级。

**每个 PR 只能投稿一个插件。** 首次投稿只能在市场仓库根目录的 `<插件名>/` 新增文件。目录已占用时无法覆盖。升级只能在原插件目录内新增或修改文件。新增和升级禁止删除、改名、改变已有文件权限、改动其他插件、推荐横幅、投稿人和仓库其他文件。原投稿人登记缺失或包含多个账号时，升级会停止。

**手工更新只需维护插件目录。** 默认市场直接读取 `plugin.json` 顶层的 `name`、`version`、`description` 和可选的 `platforms`。其余上架信息放在同一清单的 `marketplace` 中。下方是清单片段，图标路径相对插件目录。

```json
{
  "marketplace": {
    "title": "城市天气",
    "image": "icon.svg",
    "types": ["功能增强", "工作流节点"],
    "banner": "查看未来七天的天气，让工作流在下雨前提醒你带伞。",
    "maintainers": [52596552],
    "owner": "wwog"
  }
}
```

展示名 `title` 必填，`image` 和 `types` 可省略。投稿表单从清单预填展示字段，根据 GitHub 账号写入 `maintainers` 和 `owner`。推荐语 `banner` 由仓库所有者管理。更新说明只出现在 PR 中。投稿、升级和下架都不能改 `listings/` 或 `index.jsonl`。GitHub Actions 在合并后根据主分支各插件清单生成独立条目和总索引，并清理下架条目。

仓库所有者可在 **插件市场 → 审核 PR** 打开差异，查看检查结果和审核记录。入口与「我的投稿」并列。只有待审数大于零时才显示数字。草稿、自己的 PR 和当前版本已批准或已要求修改的 PR 仍可在列表中查看。需要辅助时点击 **AI 辅助审核**，确认后发送当前可见差异和说明给 Codex。核对建议后可手动追加到审核意见。公开评论、要求修改、批准与合并均须本人确认。更新过的提交须重新审核。遇到冲突或缺失的差异，请通过页面内的 GitHub 链接核实。

仓库所有者可直接用 Git 推送到市场仓库的 `main`，保留原投稿人的数字 ID，账号改名后同步更新 `marketplace.owner`。

手工 PR 遵守相同规则。PR 作者、来源仓库所有者和推送人须为同一 GitHub 账号。维护者请在 GitHub 核对代码行为、依赖与授权来源，结合[市场检查](https://github.com/wwog/flowx-marketplace/blob/main/.github/workflows/marketplace.yml)的结果决定要求修改、关闭或合并。CI 使用基准分支的检查器读取提交对象，不执行插件。静态检查无法证明代码安全。仓库管理员可为 `main` 配置[必需的状态检查](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches#require-status-checks-before-merging)，要求市场检查通过且分支与主分支同步后才能合并。

## 申请下架

1. 在 **插件 → 插件市场 → 我的投稿** 连接首次投稿时的 GitHub 账号。点 **申请下架**，选择插件并核对当前版本。可以在新电脑上申请，无需安装插件。若同名插件有待处理的 PR，先处理原申请。若上次提交中断，Flowx 会在预览和确认时核对原分支。确认没有 PR 后可从升级改为下架，或从下架改为升级，原分支会保留。
2. 选择停止维护、功能迁移、安全风险、版权或合规、其他中的一项，说明具体事实、用户影响和可用的替代方案。至少写 10 个文字或数字，其中至少 4 个不同，全文最多 500 字。Flowx 会拦截常见密钥配置和授权头，但无法识别所有敏感信息。内容会公开，请勿包含凭据、个人隐私或未公开的漏洞细节。
3. 点 **预览下架申请**，核对账号、版本、说明和删除清单，勾选确认后提交 PR。可在 **我的投稿** 修改申请并更新同一个 PR。
4. 仓库所有者判断理由是否充分、是否需要补充迁移说明，再决定合并或关闭。合并后，默认市场移除插件目录，CI 随后删除对应条目并更新总索引。关闭未合并的 PR 不会下架插件。已安装的本地副本与数据不受影响，历史提交仍可查看。

每个下架 PR 只处理一个插件，并保留 `.delisted/<插件名>.json` 作为公开记录，包含名称、版本、原投稿人的 GitHub 数字 ID、原目录的 Git 对象 ID、类别和说明。不得修改其他文件。只有原投稿人能用原名提交更高版本重新上架。

## 画布插件触发器

主机插件可通过 `ctx.nodes.register` 声明 `trigger.<类型>`，保留名为 `manual`、`schedule` 和 `workflow`。目录将节点的输入 schema 作为触发配置，固定值按普通节点检查，配置在运行前读取，不能引用运行变量。触发器只作入口，图执行跳过其 `execute`。由插件监听事件、去重并调用 `ctx.workflows.start(id, input, { trigger: { type, triggerId } })`，其中 `type` 去掉 `trigger.`，`triggerId` 是已连线的入口 ID。自动触发开关和应用依赖由工作台统一检查。示例见 [Telegram 触发器](https://github.com/wwog/flowx-marketplace/blob/main/flowx-telegram/src/updates.mjs)。

## 市场插件的节点和页面

[TMM](apps.md#tmm-消息与回复) 在一个插件里提供 Apps 连接、账号视图、工作流节点和自定义编辑控件。工作台根据节点元数据中的 `plugin` 查找客户端服务 `workbench.nodes.<插件名>`。服务可按需实现以下成员。

- `summary(node)` 返回卡片摘要。设置 `hideFieldKeys: true` 可隐藏标题旁的字段名。
- `field({ node, key, property, value, field, changed, picker, upstream })` 返回要追加到字段容器的控件数组。省略返回值时沿用标准控件。将值放在带 `data-config-key` 的控件上，通过 `changed(control)` 通知工作台保存。调用 `upstream()` 获取依据画布变量作用域筛选的上游节点和标题。
- `optionValues({ node, key, upstream })` 返回选项请求所需的附加参数。`resetFields({ node, key, value, previous })` 返回需要同时清除值和标签的字段名数组。返回空数组只重绘表单，省略返回值则沿用默认行为。

[Telegram](apps.md#telegram) 支持热加载，安装后直接在 Apps 连接。城市天气、RSS 和 [Astra 开屏动画](#开屏动画)支持热加载。前两者在导航栏中打开，Astra 在设置中使用。下表的列表查询默认取 10 条，`limit` 可设为 1 至 50，结果含 `items` 和 `count`。

| 节点 | 输入和结果 |
| --- | --- |
| `rss.read` | 必填公开 RSS 或 Atom 地址 `url`。返回频道标题与文章，不添加订阅 |
| `rss.latest` | 只读订阅缓存，按链接去重并按发布时间倒序汇总。可传 `unreadOnly`。上次刷新失败的来源列入 `failed`，该来源的旧文章只在页面保留 |
| `weather.query` | 必填 `city`，同名城市可同时指定 `latitude`、`longitude`。返回 `current`、`daily`、`timezone` 和毫秒时间戳 `fetchedAt` |

**RSS 订阅器**支持添加最多 30 个公开来源，每个来源保留最多 100 篇文章。添加时读取新来源。导航角标显示所有来源的未读总数，超过 99 篇显示 `99+`，全部已读时隐藏。搜索和筛选不影响角标。

默认开启「每天零点自动刷新」。只要 Flowx 主机保持运行，即使没有打开 RSS 页，也会按本机时间在零点自动刷新一次。当天失败不会自动重试，主机关闭期间错过的刷新也不会在启动时补拉。打开或切回页面只读缓存。可在 RSS 侧栏关闭自动刷新，随时点击「刷新订阅」手动拉取。

两个节点都支持 `keyword` 搜索标题和摘要、`hours` 限定最近几小时，查询不会标记已读。例如定时运行 `rss.latest`，输入 `{"hours":24,"unreadOnly":true}` 即可汇总缓存中一天内未读的文章。

**城市天气**把所选城市保存在运行时，打开其他窗口也会同步。按城市名查询常用城市或搜索首项。当前气温见 `current.temperature`（°C），风速见 `current.windSpeed`（km/h），`daily` 按当地日期排列。页面和节点对同一坐标的并发查询共用一次预报请求。从成功获取起缓存 60 分钟，刷新、切换城市和重启主机均保留有效结果。满 60 分钟后，打开的天气页自动更新。失败后可立即重试。

### 软件包管理

[软件包管理](https://github.com/wwog/flowx-marketplace/tree/main/flowx-package-viewer)支持热加载。安装后打开「软件包」，按管理器查看本机的 Homebrew Formula 和 Cask、Cargo 二进制工具、npm 和 pnpm 全局包、uv 工具。点击刷新图标重新读取清单。点击「检查更新」并确认后查询各软件源，查询可能发送包名和版本。

点选一行可以查看版本、更新或卸载。「一键更新」仅处理当前筛选和搜索结果中的可更新软件包，确认框列出目标和版本。分组中「N 个包可更新」只统计软件包。确认管理器自身有新版后，分组右侧显示更新对象和「当前版本 → 新版本」，在「可用更新」中也能找到没有安装包的管理器更新。管理器更新单独确认，请核对命令。通过 rustup 更新 Cargo 会同时更新当前 Rust 工具链。

### 开屏动画

安装 [Astra 开屏动画](https://github.com/wwog/flowx-marketplace/tree/main/flowx-astra) 后，打开 **设置 → 开屏动画**，选择「开箱 · 万象归位」（默认）、「世界 · 晨昏航线」或「宇宙 · 引力之环」。选择后自动保存，连接同一主机的窗口共用偏好。点击 **全屏预览** 立即观看，下次打开或刷新页面时自动播放。点击画面或按 Esc 可跳过。

开箱时，图标和卡片从箱中飞出，沿弧线拖着光尾落到工作台上。插件只读取已布局控件的位置和尺寸，在独立画布中绘制示意图形，不复制工作流内容，也不移动实际控件。预览和布局尚未就绪时使用示例落点。三款动画都在本地绘制，支持 WebGL 2 的设备使用三维场景，其他设备使用简化画面。开启系统的减少动态效果选项后只短暂显示静帧。

开发开屏插件时，在 `client.js` 旁提供 [`client.modules/splash.js`](https://github.com/wwog/flowx-marketplace/blob/main/flowx-astra/client.modules/splash.js)。这个约定文件会作为独立入口预载。多个已启用插件提供开屏时，按插件名升序取第一个。入口导出 `play({ container, value, signal })`，在 `container` 中绘制，返回播放结束时完成的 Promise。撤下画面时内核中止 `signal`，插件应停止绘制并释放资源。导入和播放共用 7 秒上限。开屏不依赖 `shell`，普通客户端入口仍通过 `apply(ctx)` 注册设置页，用 `await ctx.storage.set('splash', value)` 保存下次播放传入的值。

## 安装、停用与移除

从插件市场、浏览器文件夹、本机路径或 Git 安装时，页面会先展示审批窗。点击 **取消** 或按 Esc 可放弃。主机只读取清单并静态分析不超过 1 MiB 的主机和浏览器入口文件。预览不执行插件，可能遗漏动态注册或包含未执行的代码。Git 仓库中的插件目录只能包含普通文件和目录，不能使用符号链接。插件作者可在 `plugin.json` 的可选 `registrations` 对象中列出字符串数组，补充动态生成的内容。支持 `nodes`、`triggers`、`routes`、`services`、`pages`、`views`、`slots`、`clientServices`、`requires` 和 `clientRequires`。这些信息用于核对，插件实际权限仍取决于运行环境。

| 来源 | 配置或位置 | 行为 |
| --- | --- | --- |
| 系统 `system` | 配置文件旁的 `plugins/` | 管理页面只读，可用 `enabledPlugins` 限定启用名单 |
| 外部 `external` | `externalPluginDirs` | 原地开发。移除后保留源码，名称记录在 `plugin-state.json` 的 `removed` 中 |
| 已安装 `installed` | `<dataDir>/plugins/<name>` | 从插件市场、本机路径、浏览器选择的文件夹或 Git 仓库复制。删除会移除安装副本 |

将 [flowx-marketplace](https://github.com/wwog/flowx-marketplace) 克隆到与 `flowx` 平级的目录后，可从路径安装 `../flowx-marketplace/flowx-city-weather`。要直接修改市场源码并观察更新，可先移除与市场同名的安装副本，在配置顶层加入 `"externalPluginDirs": ["../flowx-marketplace"]` 后重启。主机在筛选启用名单之前就会拒绝同名插件。

`plugin.json` 必须有非空的 `name` 和 `version`。安装时名称以英文字母或数字开头，其余可用字母、数字、点、下划线和连字符。入口须位于插件目录内。按需在主机配置文件的 `plugins.<插件名>` 对象中传递参数，例如 Webhook 路由。没有参数时可省略整个 `plugins` 字段。普通主机插件可导出 `Config.safeParse` 校验配置。

`enabledPlugins` 省略时默认选中所有发现的插件，再排除外部和安装来源中已停用或移除的项。插件详情中的 `allowed` 表示配置允许，`enabled` 表示下次启动时启用，`active` 表示当前加载状态。普通主机插件需要重启。纯客户端插件可即时更新。最终以安装接口的 `restartRequired` 和 `hotReloaded` 为准。

## 向 Agent 公开能力

注册工作流节点后，Agent 即可按名称、标题或描述搜索，并读取输入输出约束。在节点中声明 `requiresApp` 可将节点关联到对应的 `app:<id>`，包括由其他插件提供的应用。动态依赖在运行前按配置检查。请在描述和帮助中写明数据范围、分页、时效和写入行为。具备运行权限的 Agent 可使用 `action:run.node` 或 `action:run.temporary` 调用已有节点，无需再封装同名操作。

`flowx_read` 读取 `plugin:<插件名>` 时会汇总该插件的应用、节点、触发器和声明的能力。`flowx_search` 的 `app` 类别可以查询本机绑定状态。通过 `agents.attachChannel` 接入本人私聊的插件会出现在 `capability:channel.send` 的实时渠道列表里。发送沿用连接器的 `sendBlocked` 和 `send`，不必为每个通讯插件重复注册文字发送操作。

启用 `flowx-discovery` 后，插件的公开清单和已注册节点会自动出现在目录中。只提供节点的插件无需额外操作。要增加可搜索的说明或可调用的操作，可以声明注入 `discovery`，在同步 `apply` 内登记。建议用英文填写面向模型的 description 和 documentation。发现插件保留扩展提供的原文。以下示例借用节点服务提供的 Zod 来定义输入。

```js
export const inject = ['nodes', 'discovery']

export function apply(ctx) {
  const z = ctx.nodes.z
  ctx.discovery.register({
    name: 'upper',
    description: 'Convert text to uppercase',
    documentation: 'Pass a string in the text field.',
    operation: {
      input: z.strictObject({ text: z.string() }),
      execute({ text }, signal) {
        signal.throwIfAborted()
        return { text: text.toUpperCase() }
      },
    },
  })
}
```

若插件名为 `example`，用 `flowx_search` 搜索 `kind=capability`，再读取 `capability:example/upper`。允许管理的会话还能读取 `action:example/upper` 的输入 Schema，完全访问可直接调用，其他可写模式须用户逐次批准。省略 `operation` 只发布说明。返回值应为公开 JSON，说明、默认值、错误和结果都不得包含凭据、配置或私有状态。长操作须响应取消信号。登记随插件卸载撤销。热加载插件仅获得注册方法，无法借此开启发现会话。

## 主机热加载

`plugin.json` 的可选布尔字段 `hotReload` 仅对 `external`、`installed` 的主机入口生效。系统插件不允许通过管理器替换。热加载插件的[生命周期接口](../packages/host/src/hot-contract.ts)开放 `config`、同步 `effect`、`provide` 和 `storage`。声明注入 `nodes` 后可用 `ctx.nodes.z` 定义 Zod schema 并用 `ctx.nodes.register` 注册节点。声明注入 `server` 后可用 `ctx.server.route` 注册接口、用 `new ctx.server.HttpError(status, code, message)` 返回错误。资源归当前 Fiber。节点不能声明内置标记，服务不能覆盖核心服务，不能通过热切换触发其他插件的依赖装配。普通插件仍沿用完整 Context。

热加载连接器声明注入 `apps` 后，可同步注册自己的应用，检查本地请求和当前授权。可用时还提供 `agents` 的通讯项目、创建和挂接会话方法及 `blobs` 的读写方法。声明 `nodes` 后可查询自己的节点并登记触发器说明。注入 `definitions` 可枚举工作流 ID、版本、触发器开关、本插件触发器及连线起点。`definitions.get(id)` 还提供当前显示名称 `title`。注入 `workflows` 可查询和恢复本插件等待、启动本插件触发器。参见 [Telegram](https://github.com/wwog/flowx-marketplace/blob/main/flowx-telegram/index.mjs)。

通讯插件可在 `flowx/host-ready` 后调用 `ctx.apps.channelHealth(ctx.storage, name, reasonOf)`，使用[共用的退避、通知和诊断逻辑](../packages/apps/src/channel-health.ts)。`reasonOf` 只返回可公开的错误分类。通知发送函数只向当前已验证的本人私聊发送，禁止经由普通消息的失败处理再次触发通知。应用通过 `diagnostics` 返回诊断快照，换绑和解绑时在 `onReset` 清除状态。令牌连接器可实现 `token.probe`，使用非空且顺序稳定的 `resourceIds` 核对身份。仅在当前会话仍会自行重试时返回 `retrying`。首次绑定仍由 `token.verify` 完整验证。

通讯连接器可在本人私聊收发工作流消息后，调用 `agents.attachChannel` 返回的 `recordWorkflowMessage`。传入消息 ID、方向、运行 ID 和工作流信息，具体字段见 [ChannelWorkflowMessage](../packages/agent/src/provider.ts)。入站 ID 与 `receive` 使用同一格式，重投时可去重。只传展示内容和本机图片，避免传递令牌、下载地址或本机路径。此方法只记录已发生的收发，不调用模型或审批回调。

监听 `flowx/host-ready` 后再启动轮询，预检不发送此事件。另可监听 `flowx/bindings-changed` 与 `flowx/nodes-changed`，节点可用性变化时发出后者。用同步 `ctx.effect` 清理函数中止请求并释放会话。

业务数据和页面偏好的保存方法见[插件存储](#插件存储)。

1. [插件管理器](../packages/plugin-manager/src/index.ts) 串行处理安装、启停、移除、`POST /api/plugins/reload`。并发操作返回 409。新装、覆盖使用暂存文件，重新加载读取现有安装目录或外部目录。启用名单和停用记录仍有效。
2. [版本控制器](../packages/host/src/hot-plugins.ts) 为每次加载创建独立的 `<dataDir>/.plugin-revision-*` 目录，入口和相对导入的子模块都获得新路径。先运行独立测试，再导入。等待期间旧版本继续服务。在最后一次异步操作之后重新检查取消、在途请求、服务依赖和运行状态。加载新代码前要求全部运行进入终态且驱动器已退出。停用或移除节点插件时，[预览并确认](api.md#插件管理)要关闭的自动触发和要取消的任务。卸载前仅检查固定版本引用这些节点的运行和驱动器。等待、等待重试和中断均非终态。无法核对运行版本时拒绝卸载。
3. 在同一次同步调用中，预读客户端快照，卸载原 Fiber，注册新版本并提交文件或启停状态。完成后才发布客户端清单。通过同一个路由组保留原插件的首次注册顺序，组内按当前版本的注册顺序匹配。新版本注册或提交失败且资源已清理时，尝试用原模块和配置重新注册。如果任一版本清理失败，报告 `PLUGIN_CLEANUP_FAILED`，撤下节点和客户端模块，避免重复初始化。恢复失败报告 `PLUGIN_ROLLBACK_FAILED`。两种情况都会记录 `loadError`，重启前阻止该插件继续热切换。安装替换中如进程在两次目录改名间退出，下次发现插件前从 `.plugin-replacing` 恢复缺失的旧目录。已发布新目录时保留新目录，旧目录移入 `.plugin-recovered-*`。
4. 启动时先装配普通插件，再验证热加载插件。就绪前 `hostLifecycle.ready` 为假，HTTP 返回 503，runtime 拒绝启动、恢复等待和重试请求。待插件注册和 HTTP 监听成功后，宿主在同一同步调用中切换就绪状态、调用 `recover()`，再发送 `flowx/host-ready` 开启定时调度，无需等待全部运行完成。热加载插件的预检或加载失败时，若没有未结束的运行，跳过该插件，目录接口返回 `loadError`，允许修复后重新加载。若有未结束的运行或正式进程清理失败，停止启动。成功替换或停止后删除临时版本目录。Node 的 ESM 模块缓存仍在进程内，频繁重载会增加内存占用。

## 测试与交付

外部插件的专属测试随插件源码存放和运行，Agent 创建或更新插件时也遵守这个目录约定。仓库根目录的 `tests/` 使用测试夹具验证安装、加载和热更新等通用行为，不收录外部插件的业务测试。

[独立测试](../packages/host/src/plugin-check.ts) 不启动第二个 host。`pnpm flowx plugin check <目录>` 校验清单和主机入口语法。安装和更新会检查待发布副本的客户端模块树。[客户端检查器](../packages/client-modules/src/check.ts) 在一次性子进程中使用 Node 的 `SourceTextModule` 解析和链接已发布的 JS 文件，与浏览器共用模块清单和共享库映射，确认入口导出 `apply`，不求值。动态导入及浏览器行为仍需在页面验证。`pnpm flowx plugin test <目录>` 还会在临时目录启动一次性 [测试内核](../packages/host/src/probe-child.ts)，提供真实节点注册表和模拟路由，检查导入、同步注册和清理。指定 `--node` 时使用 `--input` 的 JSON 执行一次，与 runtime 共用 `validateNodeValue` 和 `prepareSuspension`，校验转换后的输入和输出、挂起数据及响应 schema。子进程默认限时 10 秒，结果通过独立管道传递，最大 64 KiB。超时、取消、异常退出或缺少结果都视为失败。测试和预检不提供沙箱，不执行浏览器视图，不保证插件没有任意副作用。只有可信代码可以进入正式进程，文件、网络和其他外部副作用无法由 Fiber 回滚。

独立测试进程提供节点注册表、模拟路由和热加载插件的临时存储。依赖 `apps`、`agents` 等服务的普通主机插件还需要在具备这些服务的测试环境里验证。两个仓库平级并分别安装依赖后，在 Flowx 根目录运行 `pnpm --dir ../flowx-marketplace test` 可单独测试市场插件。框架及首方插件运行 `pnpm test` 和 `pnpm typecheck`。

## 互联协议

为桌面端开发 HTTPS 隧道时，使用普通主机插件，在 `inject` 中声明 `deviceLink`。插件独立测试提供该服务的注册替身，不能在预检中开启真实隧道。用户在桌面端启用后，按以下步骤接入。

1. 创建仅监听 `127.0.0.1` 的独立 HTTP 服务。隧道目标必须是这个服务。未取得配对入口前拒绝所有请求。不要转发到「设置 → 调试信息」中的本机 URL，它不受互联协议保护。
2. 拿到公网 HTTPS 来源后调用 `const endpoint = ctx.deviceLink.openTunnel(ctx, origin)`。来源只含协议、域名和必要的端口。保留 Host 与 Origin，交给 `endpoint.handle(req, res)` 统一认证并分发。
3. 用 `endpoint.link` 获取当前一次性邀请的 `url` 和二维码 `image`。只通过受保护的桌面操作交付。收到 `flowx/client-invalidate` 的 `device-link` 通知后重新读取。不要记录凭据，也不要将链接暴露给模型或普通网页。
4. 用户关闭、隧道失败和插件卸载时调用 `endpoint.close()`，并释放监听与进程。协议按插件名和来源隔离身份，统一管理[签发时长、会话和撤销](architecture.md#互联协议)。配对不提供原生特权通道。

## 插件存储

业务数据、配置、偏好、草稿和持久缓存统一走运行时。禁止使用 localStorage、sessionStorage、IndexedDB、Cookie、Cache API 等浏览器存储。仅互联协议的认证层可签发设备凭据 Cookie，接入插件不自行保存凭据。以下接口使用非空字符串键和 JSON 值。不存在的键返回 `undefined`，显式保存的 `null` 会原样读回。

- **主机插件**通过 `ctx.storage.get(key)`、`set(key, value)`、`delete(key)`、`entries(prefix?)` 同步读写。普通插件和热加载插件都可用，无需声明注入。注册期间只读，激活后可写，卸载后旧实例失效。独立预检使用临时内存库。
- **页面插件**用 `await ctx.storage.get(key)`、`await ctx.storage.set(key, value)`、`await ctx.storage.delete(key)` 和 `await ctx.storage.entries()`。列表由 `[key, value]` 对组成。`ctx.storage.onChange(listener)` 返回取消订阅函数。写入或删除后，所有窗口收到变更的键，重连后收到 `undefined`，此时应重新查询。视图销毁时取消订阅。
- **读取页面偏好**。使用完整 Context 的主机插件可以通过 `ctx.clientModules?.readPreference?.(ctx, key)` 同步读取同名页面插件的偏好。页面未注册或键不存在时返回 `undefined`。该接口只读，使用前应校验页面提供的值。
- **数据范围**取决于主机数据目录和插件名。停用、重载或删除安装副本后，同名插件仍可读取。主机和页面各有独立分区。页面数据对能访问工作台的客户端可见，分区只防止命名冲突。凭据和私有数据只留在主机，页面和节点共用的业务逻辑通过插件的主机接口提供。
