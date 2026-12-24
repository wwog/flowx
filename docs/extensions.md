# 插件开发与安装

[系统架构](architecture.md) · [内核与生命周期](kernel.md) · [HTTP API](api.md) · [运行时](runtime.md)

一个插件是一个带 `plugin.json` 的文件夹。主机入口 `entry` 在 Node.js 中运行，浏览器入口 `client` 在工作台中运行。两者至少提供一个。插件可以同时提供接口和页面，两个入口各自声明依赖，通过 HTTP 交换数据。

## 选择扩展入口

| 目标 | 依赖与注册方式 | 参考实现 |
| --- | --- | --- |
| 新增画布步骤 | 注入 `nodes`，在同步 `apply` 中调用 `ctx.nodes.register` | [人工确认](../packages/node-human/src/index.ts) |
| 接收外部事件 | 注入 `server` 和 `workflows`，注册路由并调用 `start` 或 `resume` | [Webhook](../plugins/trigger-webhook/src/index.ts) |
| 复用一个服务 | 提供方调用 `ctx.provide`，消费方用 `inject` 声明服务名 | [节点注册表](../plugins/flowx-nodes/src/index.ts) |
| 添加导航页 | 客户端注入 `slots` 和 `shell`，用 `ctx.shell.registerPage` 挂载 | [外部天气插件](../examples/external-plugins/flowx-city-weather) |
| 接入应用或 Agent | 应用插件注入 `apps`，注册连接器和分类视图。Agent 插件注入 `agents` 并注册聊天提供者 | [应用连接](apps.md#连接插件的架构)和 [Agent 提供者](agent.md) |

首方主机插件一般把实现放在 `packages/`，再从 `plugins/flowx-*/` 的入口导出。外部插件只需交付自己的完整目录。安装器不安装依赖，也不运行构建脚本。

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
- 可选的 `checkConfig(config, dynamic)` 用于检查当前主机上的依赖。它接收原始配置的副本和含模板的顶层字段名集合。请跳过依赖动态值的判断，发现问题时返回可直接显示的简短原因，通过时返回 `undefined`。导入、读取与保存都会调用此函数，请保持同步、只读，不请求远端服务。执行时仍需校验实际输入和资源状态。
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

纯前端插件只需要下面两个文件。把它们放在同一文件夹中即可安装。

**plugin.json**

```json
{ "name": "my-page", "version": "0.1.0", "client": "./client.js" }
```

**client.js**

```js
export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'my-page', label: '示例', icon: '✦', order: 20 }, () => {
    const page = document.createElement('section')
    page.textContent = '这是一个独立的视图插件。'
    return page
  })
}
```

视图可返回 DOM、字符串、数组或 `{ node, dispose }`。有定时器、事件订阅或 React 根节点时，在 `dispose` 中清理。浏览器可以直接导入 `react`、`react-dom/client` 和 JSX runtime，主机提供共享模块。参见[React 页面示例](../tests/fixtures/flowx-nav-test/client.js)。升级共享 React 依赖后可用 `pnpm build:react-vendor` 更新产物。

单文件与多文件入口均使用已经发布的模块快照。磁盘改动经刷新发布后才对客户端可见。多文件入口 `client.js` 可以相对导入 `./client.modules/` 下的普通 `.js` 文件。宿主将文件路径和内容一起计算版本，忽略隐藏项、符号链接和 `node_modules`。其他依赖应打包进插件。客户端清单通过 `/flowx/client-events` 推送，刷新和回退规则见[浏览器内核](kernel.md#浏览器内核与热更新)。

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
- `open` 的 `width` 和 `height` 用于首次打开。再次打开同名窗口时，桌面版优先恢复上次保存的尺寸和位置。需要主动调整已打开的窗口时，调用 `resize`。
- `close('main')` 与主窗口关闭按钮均将主窗口最小化。`focus('main')` 可恢复窗口。其他工作台窗口的 `close` 会关闭对应窗口。
- `restart()` 重启整个桌面应用及其托管的主机，影响所有窗口。只在用户明确点击重启后调用。
- 页面可直接使用 `<a href="…">`。点击跨源 HTTP 或 HTTPS 链接时，桌面版会调用系统默认浏览器。`mailto:` 和 `tel:` 交给系统对应的应用处理。同源链接、带 `download` 的链接和已调用 `preventDefault()` 的点击沿用页面原有行为。
- `resize(width, height, label?)` 使用逻辑像素，范围为 360×300 至 8192×8192。`focus(label?)`、`minimize(label?)`、`toggleMaximize(label?)`、`close(label?)` 和调整大小在省略标识时操作当前窗口。`startDragging()` 可在鼠标按下时拖动当前窗口。
- 页面标题栏可使用包含 `h1` 的 `header`，自定义标题栏可加 `fx-titlebar` 类。网页版和桌面版的标题栏与侧栏导航文字均不可选中。输入框和可编辑区域可以正常选字。
- 桌面版标题栏的文字和空白处、窗口顶部 50 个 CSS 像素内的空白区均响应鼠标左键拖动和双击最大化。按钮、链接、可编辑区域、分隔条、带交互角色的控件及其子元素保留自身操作。插件可在容器上标记 `data-no-drag` 或在处理 `mousedown` 时调用 `event.preventDefault()`，避免触发窗口拖动。
- 操作均返回 Promise。窗口服务只向本次启动的本机工作台开放，所有已加载的客户端插件都可使用。请只安装可信插件。

## 插件市场与仓库格式

点击 **插件** 默认进入市场。选择仓库，按类型筛选或搜索名称、简介和类型。插件可以属于多个类型，没填类型或类型列表为空时归入 **其他**。图标右下角的绿色勾表示本机已有该插件，名称前的蓝点表示有可用更新。将指针停在图标上或用 Tab 键选中插件即可查看简介、安装状态和版本变化。按 Esc 可收起详情。

浏览全部插件时，列表上方按索引顺序展示最多三个推荐插件。点击横幅会把显示名称填入搜索框，按唯一插件名精确筛选。编辑搜索词后恢复普通搜索。点击搜索框右侧的 **×** 可清除搜索词和类型筛选，恢复当前仓库的全部插件和横幅。在「可更新」页清空搜索时仍只显示可更新的插件。每条推荐停留 3 秒，白色指示条从左向右增长。填满后，下一条从右侧推入，也可点击圆点切换。启用系统的减少动态效果时只手动切换。搜索、按类型筛选或查看更新时隐藏推荐。

点击未安装的插件图标开始下载。图标中央显示进度环，下方标明当前步骤。可以继续点击其他图标并发下载。失败时悬停或聚焦可查看原因。多个审批窗叠放时，从最上面的窗口开始，逐个核对来源与注册信息，再点击 **批准安装** 或取消。安装成功后保留当前列表、搜索词和滚动位置，点击有蓝点的图标开始更新，点击没有蓝点的已安装插件打开详情。也可以随时从侧栏查看已安装插件的详情。移除自定义仓库会保留已安装的副本。

每个市场的插件列表和仓库内的缩略图都保存在本机数据库中。打开市场时先显示已保存的列表，只有首次没有缓存时需要等待。主机启动后在后台刷新所有仓库，切换页面、标签或仓库不会重新拉取。刷新失败时页面会显示提示，并保留上次成功的列表。点击仓库选择框内的刷新图标可重试当前仓库。悬停在仓库名称上可查看地址、分支、目录和提交版本。

**插件** 和 **插件市场** 入口同时显示可更新的插件数，多个仓库提供同名新版时只计一次。仓库选择框中的数量按各仓库分别统计。后台检测只提示版本，所有更新都需要手动批准。

市场按插件名比较列表和当前安装副本的版本，包括已停用的副本。市场按语义化版本顺序比较，支持可选的 `v` 前缀和简写（`1`、`1.2`），忽略构建信息。例如 `1.10.0` 高于 `1.9.0` 和 `1.10.0-rc.1`。未填版本、版本不可比较、相等或更低时不提示更新。

在 **可更新** 列表中，同名插件只显示所有成功读取的市场中版本最高的一项。最高版本相同时，优先选择默认市场，其余按仓库添加顺序选择。点击 **重新检测** 可刷新全部市场。检测结束后，点击 **一键更新全部** 可跨市场更新。若要指定来源，切换到 **浏览市场** 并选择仓库，批量更新只处理该仓库。两个列表都支持点击图标单独更新，搜索和类型筛选只影响显示范围，不限制批量更新的范围。

批量操作只需审批一次。弹窗会列出每个插件的旧版、新版、来源和注册内容。预览失败的插件会在审批时标明并跳过。按名称匹配的安装副本可能来自其他来源，请仔细核对所选仓库。点击 **批准更新** 后按顺序逐个替换，失败项会显示原因。停用的插件仍保持停用。系统和外部目录不会被覆盖。

点击 **添加仓库**，填写 HTTPS Git 地址或主机可访问的本地 Git 地址（如 `file:///Users/me/my-market`）。可以指定分支或标签，留空时使用仓库默认分支。市场目录也可留空，默认使用仓库根目录。点击 **验证并添加** 后，主机调用 Git 读取并验证索引，成功后保存仓库设置。

市场根目录放一个 UTF-8 编码的 `index.jsonl`，每个插件独占一行。文件上限 1 MiB，忽略空行。例如本项目的[默认索引](../examples/external-plugins/index.jsonl)中有以下条目。

```jsonl
{"name":"flowx-city-weather","title":"城市天气","version":"0.2.0","description":"按城市查询实时天气与七天预报。页面与工作流共享一小时缓存。","dir":"flowx-city-weather","image":"flowx-city-weather/icon.svg","types":["功能增强","工作流节点"],"banner":"查看未来七天的天气，让工作流在下雨前提醒你带伞。"}
```

| 字段 | 含义 |
| --- | --- |
| `name` | 必填。与 `plugin.json` 一致，在本索引中唯一 |
| `dir` | 必填。相对市场根目录的插件文件夹，须直接包含 `plugin.json`。目录和插件文件不能使用符号链接 |
| `title`、`description` | 可选。显示名称和简介，省略标题时显示插件名 |
| `types` | 可选。字符串数组，类型名称由仓库定义。去掉首尾空白，忽略空项和重复项 |
| `banner` | 可选。非空的纯文本推荐语。横幅使用插件标题和图标，建议用一句话介绍用途。超过三条时只展示前三条 |
| `version` | 可选。填写时必须与 `plugin.json` 一致 |
| `image` | 可选。HTTPS 图片地址或相对市场根目录的 PNG、JPEG、WebP、GIF、SVG 文件。本地缩略图每张上限 256 KiB，每次合计上限 4 MiB |

默认市场读取 `https://github.com/wwog/flowx.git` 的 `main` 分支，市场目录为 `examples/external-plugins`。远端索引暂不可读且远端插件目录齐全时，页面会标明使用随附索引，插件仍从远端下载。远端缺少索引和插件目录，或无法连接仓库且没有远端缓存时，源码版可在本地副本齐全时从本地示例安装，页面会显示来源提示。

下载时发现仓库有新提交，市场会自动同步列表，按插件名继续预览。审批窗显示本次下载的版本。若审批期间仓库再次变化，市场会同步列表并停止这次安装，重新点击插件图标即可核对新版，无需手动刷新。

## 画布插件触发器

主机插件可通过 `ctx.nodes.register` 声明 `trigger.<类型>`，保留名为 `manual`、`schedule` 和 `workflow`。目录将节点的输入 schema 作为触发配置，固定值按普通节点检查，配置在运行前读取，不能引用运行变量。触发器只作入口，图执行跳过其 `execute`。由插件监听事件、去重并调用 `ctx.workflows.start(id, input, { trigger: { type, triggerId } })`，其中 `type` 去掉 `trigger.`，`triggerId` 是已连线的入口 ID。自动触发开关和应用依赖由工作台统一检查。示例见 [Telegram 触发器](../examples/external-plugins/flowx-telegram/src/updates.mjs)。

## 市场插件的节点和页面

[Telegram](apps.md#telegram) 支持热加载，安装后直接在 Apps 连接。城市天气、RSS、GitHub 和 [Astra 开屏动画](#开屏动画)支持热加载。前三者在导航栏中打开，Astra 在设置中使用。下表的列表查询默认取 10 条，`limit` 可设为 1 至 50，结果含 `items` 和 `count`。

| 节点 | 输入和结果 |
| --- | --- |
| `rss.read` | 必填公开 RSS 或 Atom 地址 `url`。返回频道标题与文章，不添加订阅 |
| `rss.latest` | 刷新 RSS 页的订阅，按链接去重并按发布时间倒序汇总。可传 `unreadOnly`。失败来源列入 `failed`，该来源的旧文章只在页面保留 |
| `github.repository` | 必填 `repo`。返回仓库简介、默认分支、星标、Fork 数和最后推送时间等 |
| `github.issues` | 必填 `repo`。按更新时间倒序查询 Issue，排除 PR，最多检查最近 150 条记录 |
| `github.pulls` | 必填 `repo`。按更新时间倒序查询 PR，包含来源和目标分支、草稿及合并状态 |
| `github.releases` | 必填 `repo`。排除草稿，可传 `stableOnly: true` 排除预发布版，最多查询三页 |
| `weather.query` | 必填 `city`，同名城市可同时指定 `latitude`、`longitude`。返回 `current`、`daily`、`timezone` 和毫秒时间戳 `fetchedAt` |

**RSS 订阅器**支持添加最多 30 个公开来源，每个来源保留最多 100 篇文章。打开页面时及此后每 15 分钟检查一次，若有来源至少 15 分钟未更新则自动刷新。可搜索文章、筛选未读和批量标记。两个节点都支持 `keyword` 搜索标题和摘要、`hours` 限定最近几小时，查询不会标记已读。例如定时运行 `rss.latest`，输入 `{"hours":24,"unreadOnly":true}` 即可汇总一天内未读的文章。

**GitHub 助手**接受 `owner/repo` 或 GitHub 仓库链接。关注列表保存在本机，查询节点也可访问未关注的仓库。Issue 和 PR 可用 `state` 选择 `open`（默认）、`closed` 或 `all`。插件只读取 GitHub 数据。默认访问公开仓库。需要访问私有仓库时，可给主机进程设置只读的 `FLOWX_GITHUB_TOKEN`。同一主机的所有工作台用户和工作流都可查询令牌授权范围内的内容，节点结果会进入运行历史，请按需限制授权范围。

**城市天气**把所选城市保存在运行时，打开其他窗口也会同步。按城市名查询常用城市或搜索首项。当前气温见 `current.temperature`（°C），风速见 `current.windSpeed`（km/h），`daily` 按当地日期排列。页面和节点对同一坐标的并发查询共用一次预报请求。从成功获取起缓存 60 分钟，刷新、切换城市和重启主机均保留有效结果。满 60 分钟后，打开的天气页自动更新。失败后可立即重试。

### 开屏动画

安装 [Astra 开屏动画](../examples/external-plugins/flowx-astra) 后，打开 **设置 → 开屏动画**，选择「开箱 · 万象归位」（默认）、「世界 · 晨昏航线」或「宇宙 · 引力之环」。选择后自动保存，连接同一主机的窗口共用偏好。点击 **全屏预览** 立即观看，下次打开或刷新页面时自动播放。点击画面或按 Esc 可跳过。

开箱时，图标和卡片从箱中飞出，沿弧线拖着光尾落到工作台上。插件只读取已布局控件的位置和尺寸，在独立画布中绘制示意图形，不复制工作流内容，也不移动实际控件。预览和布局尚未就绪时使用示例落点。三款动画都在本地绘制，支持 WebGL 2 的设备使用三维场景，其他设备使用简化画面。开启系统的减少动态效果选项后只短暂显示静帧。

开发开屏插件时，在 `client.js` 旁提供 [`client.modules/splash.js`](../examples/external-plugins/flowx-astra/client.modules/splash.js)。这个约定文件会作为独立入口预载。多个已启用插件提供开屏时，按插件名升序取第一个。入口导出 `play({ container, value, signal })`，在 `container` 中绘制，返回播放结束时完成的 Promise。撤下画面时内核中止 `signal`，插件应停止绘制并释放资源。导入和播放共用 7 秒上限。开屏不依赖 `shell`，普通客户端入口仍通过 `apply(ctx)` 注册设置页，用 `await ctx.storage.set('splash', value)` 保存下次播放传入的值。

## 安装、停用与移除

从插件市场、浏览器文件夹、本机路径或 Git 安装时，页面会先展示审批窗。点击 **取消** 或按 Esc 可放弃。主机只读取清单并静态分析不超过 1 MiB 的主机和浏览器入口文件。预览不执行插件，可能遗漏动态注册或包含未执行的代码。Git 仓库中的插件目录只能包含普通文件和目录，不能使用符号链接。插件作者可在 `plugin.json` 的可选 `registrations` 对象中列出字符串数组，补充动态生成的内容。支持 `nodes`、`triggers`、`routes`、`services`、`pages`、`views`、`slots`、`clientServices`、`requires` 和 `clientRequires`。参见 [GitHub 助手清单](../examples/external-plugins/flowx-github/plugin.json)。这些信息用于核对，插件实际权限仍取决于运行环境。

| 来源 | 配置或位置 | 行为 |
| --- | --- | --- |
| 系统 `system` | 配置文件旁的 `plugins/` | 管理页面只读，可用 `enabledPlugins` 限定启用名单 |
| 外部 `external` | `externalPluginDirs` | 原地开发。移除后保留源码，名称记录在 `plugin-state.json` 的 `removed` 中 |
| 已安装 `installed` | `<dataDir>/plugins/<name>` | 从插件市场、本机路径、浏览器选择的文件夹或 Git 仓库复制。删除会移除安装副本 |

使用[天气示例](../examples/external-plugins/flowx-city-weather)时，可以从市场安装，也可从路径安装 `examples/external-plugins/flowx-city-weather`。若要直接修改示例源码并观察更新，可先删除安装副本，在配置顶层加入 `"externalPluginDirs": ["examples/external-plugins"]` 后重启。主机在筛选启用名单之前就会拒绝同名插件。

`plugin.json` 必须有非空的 `name` 和 `version`。安装时名称以英文字母或数字开头，其余可用字母、数字、点、下划线和连字符。入口须位于插件目录内。按需在主机配置文件的 `plugins.<插件名>` 对象中传递参数，例如 Webhook 路由。没有参数时可省略整个 `plugins` 字段。普通主机插件可导出 `Config.safeParse` 校验配置。

`enabledPlugins` 省略时默认选中所有发现的插件，再排除外部和安装来源中已停用或移除的项。插件详情中的 `allowed` 表示配置允许，`enabled` 表示下次启动时启用，`active` 表示当前加载状态。普通主机插件需要重启。纯客户端插件可即时更新。最终以安装接口的 `restartRequired` 和 `hotReloaded` 为准。

## 主机热加载

`plugin.json` 的可选布尔字段 `hotReload` 仅对 `external`、`installed` 的主机入口生效。系统插件不允许通过管理器替换。热加载插件的[生命周期接口](../packages/host/src/hot-contract.ts)开放 `config`、同步 `effect`、`provide` 和 `storage`。声明注入 `nodes` 后可用 `ctx.nodes.z` 定义 Zod schema 并用 `ctx.nodes.register` 注册节点。声明注入 `server` 后可用 `ctx.server.route` 注册接口、用 `new ctx.server.HttpError(status, code, message)` 返回错误。资源归当前 Fiber。节点不能声明内置标记，服务不能覆盖核心服务，不能通过热切换触发其他插件的依赖装配。普通插件仍沿用完整 Context。

热加载连接器声明注入 `apps` 后，可同步注册自己的应用，检查本地请求和当前授权。可用时还提供 `agents` 的通讯项目、创建和挂接会话方法及 `blobs` 的读写方法。声明 `nodes` 后可查询自己的节点并登记触发器说明。注入 `definitions` 可枚举工作流 ID、版本、触发器开关、本插件触发器及连线起点。注入 `workflows` 可查询和恢复本插件等待、启动本插件触发器。参见 [Telegram](../examples/external-plugins/flowx-telegram/index.mjs)。

监听 `flowx/host-ready` 后再启动轮询，预检不发送此事件。另可监听 `flowx/bindings-changed` 与 `flowx/nodes-changed`，节点可用性变化时发出后者。用同步 `ctx.effect` 清理函数中止请求并释放会话。

业务数据和页面偏好的保存方法见[插件存储](#插件存储)。

1. [插件管理器](../packages/plugin-manager/src/index.ts) 串行处理安装、启停、移除、`POST /api/plugins/reload`。并发操作返回 409。新装、覆盖使用暂存文件，重新加载读取现有安装目录或外部目录。启用名单和停用记录仍有效。
2. [版本控制器](../packages/host/src/hot-plugins.ts) 为每次加载创建独立的 `<dataDir>/.plugin-revision-*` 目录，入口和相对导入的子模块都获得新路径。先运行独立测试，再导入。等待期间旧版本继续服务。在最后一次异步操作之后重新检查取消、在途请求、服务依赖和运行状态。加载新代码前要求全部运行进入终态且驱动器已退出。停用或移除节点插件时，[预览并确认](api.md#插件管理)要关闭的自动触发和要取消的任务。卸载前仅检查固定版本引用这些节点的运行和驱动器。等待、等待重试和中断均非终态。无法核对运行版本时拒绝卸载。
3. 在同一次同步调用中，预读客户端快照，卸载原 Fiber，注册新版本并提交文件或启停状态。完成后才发布客户端清单。通过同一个路由组保留原插件的首次注册顺序，组内按当前版本的注册顺序匹配。新版本注册或提交失败且资源已清理时，尝试用原模块和配置重新注册。如果任一版本清理失败，报告 `PLUGIN_CLEANUP_FAILED`，撤下节点和客户端模块，避免重复初始化。恢复失败报告 `PLUGIN_ROLLBACK_FAILED`。两种情况都会记录 `loadError`，重启前阻止该插件继续热切换。安装替换中如进程在两次目录改名间退出，下次发现插件前从 `.plugin-replacing` 恢复缺失的旧目录。已发布新目录时保留新目录，旧目录移入 `.plugin-recovered-*`。
4. 启动时先装配普通插件，再验证热加载插件。就绪前 `hostLifecycle.ready` 为假，HTTP 返回 503，runtime 拒绝启动、恢复等待和重试请求。待插件注册和 HTTP 监听成功后，宿主在同一同步调用中切换就绪状态、调用 `recover()`，再发送 `flowx/host-ready` 开启定时调度，无需等待全部运行完成。热加载插件的预检或加载失败时，若没有未结束的运行，跳过该插件，目录接口返回 `loadError`，允许修复后重新加载。若有未结束的运行或正式进程清理失败，停止启动。成功替换或停止后删除临时版本目录。Node 的 ESM 模块缓存仍在进程内，频繁重载会增加内存占用。

## 测试与交付

外部插件的专属测试随插件源码存放和运行，Agent 创建或更新插件时也遵守这个目录约定。仓库根目录的 `tests/` 使用测试夹具验证安装、加载和热更新等通用行为，不收录外部插件的业务测试。

[独立测试](../packages/host/src/plugin-check.ts) 不启动第二个 host。`pnpm flowx plugin check <目录>` 校验清单和主机入口语法。安装和更新会检查待发布副本的客户端模块树。[客户端检查器](../packages/client-modules/src/check.ts) 在一次性子进程中使用 Node 的 `SourceTextModule` 解析和链接已发布的 JS 文件，与浏览器共用模块清单和共享库映射，确认入口导出 `apply`，不求值。动态导入及浏览器行为仍需在页面验证。`pnpm flowx plugin test <目录>` 还会在临时目录启动一次性 [测试内核](../packages/host/src/probe-child.ts)，提供真实节点注册表和模拟路由，检查导入、同步注册和清理。指定 `--node` 时使用 `--input` 的 JSON 执行一次，与 runtime 共用 `validateNodeValue` 和 `prepareSuspension`，校验转换后的输入和输出、挂起数据及响应 schema。子进程默认限时 10 秒，结果通过独立管道传递，最大 64 KiB。超时、取消、异常退出或缺少结果都视为失败。测试和预检不提供沙箱，不执行浏览器视图，不保证插件没有任意副作用。只有可信代码可以进入正式进程，文件、网络和其他外部副作用无法由 Fiber 回滚。

独立测试进程提供节点注册表、模拟路由和热加载插件的临时存储。依赖 `apps`、`agents` 等服务的普通主机插件还需要在具备这些服务的测试环境里验证。在仓库根目录运行 `node --test examples/external-plugins/flowx-*/tests/*.test.ts` 可单独测试市场插件。框架及首方插件运行 `pnpm test` 和 `pnpm typecheck`。

## 插件存储

业务数据、配置、偏好、草稿和持久缓存统一走运行时。禁止使用 localStorage、sessionStorage、IndexedDB、Cookie、Cache API 等浏览器存储。以下接口使用非空字符串键和 JSON 值。不存在的键返回 `undefined`，显式保存的 `null` 会原样读回。

- **主机插件**通过 `ctx.storage.get(key)`、`set(key, value)`、`delete(key)`、`entries(prefix?)` 同步读写。普通插件和热加载插件都可用，无需声明注入。注册期间只读，激活后可写，卸载后旧实例失效。独立预检使用临时内存库。
- **页面插件**用 `await ctx.storage.get(key)`、`await ctx.storage.set(key, value)`、`await ctx.storage.delete(key)` 和 `await ctx.storage.entries()`。列表由 `[key, value]` 对组成。`ctx.storage.onChange(listener)` 返回取消订阅函数。写入或删除后，所有窗口收到变更的键，重连后收到 `undefined`，此时应重新查询。视图销毁时取消订阅。
- **数据范围**取决于主机数据目录和插件名。停用、重载或删除安装副本后，同名插件仍可读取。主机和页面各有独立分区。页面数据对能访问工作台的客户端可见，分区只防止命名冲突。凭据和私有数据只留在主机，页面和节点共用的业务逻辑通过插件的主机接口提供。
