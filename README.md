# flowx

flowx 是一个可插拔的画布工作流平台。用户在画布上连接节点，编排分支、循环和子工作流。插件提供节点和界面，host 通过追加式日志执行、等待、恢复和重放。

架构见 [docs/architecture.md](docs/architecture.md)。本文件记录**已经落地的是什么、怎么运行、还差什么**。

前端是视图插件架构：视图插件可以往左侧导航注册页面，并使用宿主共享的 React 运行时；仅含 `client` 入口的视图插件支持热重载和热安装，外部主机插件声明 `hotReload: true` 并通过预检后，也可以在同一次 Agent 对话中更新。

![flowx 深色节点画布工作台：成都天气播报工作流，节点面板默认收起](docs/screenshots/flow-editor.png)

执行历史面板（输出、步骤日志和定时/手动触发器来源）：[flow-editor-run.png](docs/screenshots/flow-editor-run.png)。

节点属性面板的说明统一收在标题旁的 `?` 弹出层：[flow-editor-help.png](docs/screenshots/flow-editor-help.png)。

点击左侧 **添加工作流** 直接创建并打开一个可运行的画布工作流，默认选中顶栏名称。点击任意工作流的顶栏名称也能改名。回车或移开焦点保存，Esc 取消。改名保留工作流 ID 和历史记录。

点击 Flowx 标题旁的图标，依次切换 **跟随系统 → 浅色 → 深色 → 跟随系统**。显示器、太阳和月亮分别表示当前模式。切换时涟漪从图标向整个页面扩散，系统开启“减少动态效果”时直接切换。默认跟随系统，选择保存在当前浏览器，同一站点的标签页同步切换。切换外观会保留正在编辑的内容。

**工作流、Agent、Apps、插件** 等导航项在宽屏下位于左栏顶部，下方显示当前页面的列表。拖动左栏右边缘可调整宽度，当前浏览器会记住上次设置，刷新后仍然保留。双击右边缘恢复默认宽度。每个标签固定为 50 × 50px。左栏默认可显示 5 个半标签，最窄可显示 5 个，多出的标签可横向滚动查看。

切换页面时，选中背景滑到新选项，主内容和侧栏淡入淡出。系统开启“减少动态效果”时直接切换。窗口宽度不超过 760px 时，导航移到屏幕底部，点右上角的侧栏按钮打开列表。工作流列表独立滚动。Agent 或其他页面新建的工作流会自动出现在列表顶部。切回「工作流」时会立即检查新增项，保留当前选择和编辑中的画布。

每一项显示手动、已启用或已停用，以及当前的运行中或等待中状态。已启用的定时任务显示下一次预计运行时间，按浏览器本地时间展示。

点击 **添加工作流** 旁的 **导入**，选择一个 `*.flowx.json` 文件。工作台会校验画布，用新 ID 创建并打开工作流。重名时依次添加「（导入）」「（导入 2）」等后缀。导入不会覆盖已有工作流，含自动触发节点时默认关闭自动触发。

点击工作流名称右侧的 **…** 可以直接操作这一项。

- **复制工作流 ID** 将稳定 ID 写入剪贴板，方便填写 `workflow.call` 的 `definitionId`。浏览器无法写入剪贴板时，可在弹窗中手动复制。
- **克隆工作流** 等待该工作流保存成功，复制说明、节点配置、位置和连线，用新 ID 创建并打开副本。副本可以立即改名，执行历史独立。含自动触发节点的副本默认关闭自动触发，确认配置后可在右上角开启。
- **导出工作流** 等待保存完成，下载该工作流的 `.flowx.json` 文件，包含 ID、当前名称、说明、节点配置、位置和连线。未完成的画布也能导出。分享前请检查节点配置中是否写入了密钥等敏感信息。
- **删除工作流** 经确认后删除画布文件并清除未提交的改动，停止后续定时触发。已启动的运行仍按原版本执行，历史可通过运行 API 查询。引用该 ID 的其他工作流和 Webhook 配置需要另行调整。

文件仅包含单个工作流，执行历史、触发开关、插件、应用凭据和被调用的子工作流不会随文件迁移。运行或启用自动触发前，请检查脚本和应用配置，并核对 `workflow.call` 引用的子工作流 ID。

拖动画布空白处可平移画布，拖动卡片可移动节点。底部工具栏提供缩放、适应画布和添加节点。选中节点后，「添加节点」右侧会出现「删除节点」。也可以直接右键点击节点，选择「删除节点」。两种操作都会一并删除相连的线并自动保存。

画布会**实时保存到工作流文件**。增删节点、拖动节点松手、连接、改接或删除连线后立即保存，输入停顿 400 毫秒后合并保存，持续输入时每 2 秒提交一次最新草稿，结束编辑时立即保存。节点面板可直接关闭。空画布、独立节点和还没接上循环体的循环也能保存，换标签页打开或重启后都能继续编辑。

手动运行会等待保存完成。画布缺少步骤、无法确定入口、有不可达步骤或缺少循环体时，不能启动新运行，定时触发暂停。补齐后仅在自动触发仍开启时恢复定时任务。

有非手动触发器的工作流在右上角显示自动触发开关。克隆或导入时默认关闭，其他情况默认开启。关闭后，定时任务和 Webhook 等自动入口不再启动新运行。手动运行、子流程调用和已启动的任务不受影响。开关即时生效，重启后保留。

**编辑已开启或正在运行的工作流**时，添加节点或修改节点配置（含触发器配置）会先弹出确认。确认后，工作台会保存修改、关闭自动触发，并停止该工作流所有运行中和等待应答的任务。取消则保留原图和运行状态。**编辑完成后，请在右上角手动重新开启自动触发**。已停止的任务不会恢复，需要时可重新运行。移动节点、缩放、平移和改名不受影响。

点击 **手动运行** 会直接打开本次运行的画布。选择正在运行或等待应答的工作流，或当前工作流被自动触发时，也会进入 **实时运行**。实时画布以 **100%** 缩放打开，支持手动缩放和适应画布。画布会高亮当前步骤，右侧时间线随执行更新。新步骤的节点超出视野或被缩放工具栏挡住时，画布会自动平移到该节点，保持当前缩放比例。顶栏的 **取消运行** 只停止当前查看的这次执行。等待人工确认时，可在运行概览里直接提交应答。

运行完成、失败或取消后，工作台会自动返回编辑画布，恢复原来的缩放和位置，并短暂提示结果。要查看输出或回放步骤，可打开 **执行历史**。运行期间也可以点 **返回编辑**，仅返回编辑页不会停止任务。编辑页顶栏可再次 **查看运行** 或 **取消运行**。

右上角的 **执行历史** 列出当前工作流最近更新的 5 条记录，并显示最新一次的输出、日志和可用操作。点击 **查看全部**，或在实时运行和回放页点击 **切换运行**，可打开历史查询弹窗。每页显示 10 条，支持翻页和输入页码跳转。可以组合筛选运行状态、触发方式，也可以输入运行 ID 的一部分搜索。点击一条记录即可查看，按 Esc 关闭弹窗会保留当前运行。

点击已结束的记录进入只读画布，默认适应画布并显示全览。节点上标出状态、执行次数、实际输入/输出和循环轮次，右侧是这次运行的步骤时间线。选中节点或步骤可以查看模板解析后的输入、输出 / 错误 / 等待 payload、尝试记录和上一步上下文。底部播放条支持从第 1 步开始按 journal 顺序播放、暂停、上一步 / 下一步、调速和回到全览。回放或选中步骤时，会沿该步骤实际经过的边（包括循环体回到循环节点的回边）播放数据流动画。画布显示该次运行固定版本的图快照。

运行历史全览：[flow-editor-history.png](docs/screenshots/flow-editor-history.png)；选中步骤后的上下文详情：[flow-editor-history-step.png](docs/screenshots/flow-editor-history-step.png)。

左侧导航与插件页面：[flow-editor-plugins.png](docs/screenshots/flow-editor-plugins.png)；循环回放的数据流动画：[flow-editor-history-flow.png](docs/screenshots/flow-editor-history-flow.png)。

## 快速开始

要求 Node.js 26+ 和 pnpm。

```bash
pnpm install
pnpm flowx
```

`pnpm flowx` 读取仓库根目录的 [flowx.config.json](flowx.config.json)。系统节点来自 `plugins/`，示例工作流来自 `examples/basic/workflows`。启动后终端会打印工作台地址。

```
http://127.0.0.1:8787
```

直接打开这个地址即可进入**节点画布工作台**。默认只监听本机，页面和 API 无需登录。能连接该端口的程序可以修改和运行工作流，包括执行本机命令。请勿将端口直接暴露到不可信网络。

### 怎么测试

1. 执行 `pnpm install && pnpm flowx`，打开终端打印的地址，默认为 [http://127.0.0.1:8787](http://127.0.0.1:8787)。
2. 在左侧工作流列表选择 **成都天气播报**。定时触发后先等待 10 秒，再获取成都天气。右侧面板默认收起。点击「添加节点」打开列表，点击节点打开设置，点画板空白处或按 Esc 收起。空闲出口旁的 **＋** 用于追加步骤。悬停连线或对应出口时，**＋** 显示在连线中点，点击可在两节点间插入一步并自动接回原下游。从出口拖到空白处松手也可追加或插入。即使节点尚未接入流程，也可以从右侧出口拖线。可用入口圆点会亮起，靠近后吸附，松手完成连接。拖动已连接的出口可改接，双击线段删除连线。空闲端口为黄色，连接后两端圆点缩小，悬停时放大。未填的必填项会在节点卡片上标红。详见[画板连线规则](docs/canvas-connections.md)。落在卡片主体或其他出口上不会连线。普通节点最多一条出边；条件判断有「是/否」两个输出端口，迭代和循环有「循环体/完成」两个输出端口；多条线可以汇合到同一个节点。所有步骤都必须能从入口到达，否则保存返回 `INVALID_GRAPH`。节点面板、画布节点卡片和属性面板都会标出 `[built-in]`（或第三方节点的 `[plugin]`）以及提供节点的插件名，例如天气工作流里的 `bash` 节点来自 `flowx-node-bash`。节点说明不堆在属性面板里，点标题旁的 `?` 查看。
3. 点 **手动运行**：系统节点 `bash` 会执行 `curl` 请求 `wttr.in`；运行结束后，从 **执行历史** 查看 bash 结果 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`，`stdout` 是一行天气文本（例如 `Chengdu: 🌦️  +5°C`）。手动运行记录的 `trigger.type` 是 `manual`，**跳过 `trigger.schedule` 节点**。
4. 点击 **定时触发**，默认打开「面板选择」。成都天气按 Asia/Shanghai 时区每 30 分钟执行一次。可以改为固定间隔、每天、工作日（周一至周五）、每周多选或每月指定日期（含最后一天）。选择每月 29 至 31 日时，没有该日期的月份会跳过。切换到「Cron 表达式」可直接编辑 5 段或 6 段规则，例如 `* * * * * *` 表示每秒触发。改动自动保存，单独切换标签不会改写表达式。
5. 点 **插件** 默认打开 **安装插件**，左侧可以搜索已安装插件。**外部插件** 包括外部目录和自行安装到数据目录的插件，**系统插件** 单独列在后面。选中插件可查看版本、运行状态、入口、服务依赖、浏览器视图和热重载支持情况。对于提供节点或触发器的插件，详情还会列出直接使用它们的当前工作流。点击 **安装插件** 返回安装页。可以从 **本地文件夹**（浏览器目录选择，或 host 本机路径）或 **Git 仓库** 安装：安装会校验 `plugin.json` 及入口文件，复制到数据目录下的 `plugins/<name>`。启用名单允许时，纯客户端插件以及通过预检的热加载主机插件会立即生效。其他主机插件需重启。安装不会运行 `npm install` 或构建脚本。

   在插件详情中点击 **停用** 或 **启用**，选择会保留到下次启动。纯客户端和符合热加载约定的主机插件支持即时切换。系统插件只读，未列入 `enabledPlugins` 的插件需先加入名单并重启。确认 **删除** 会永久删除数据目录里的安装副本。对 `externalPluginDirs` 中的插件，**移除** 只会从列表和加载名单中移除，保留源文件。如需恢复，停止 flowx 后从 `<dataDir>/plugin-state.json` 的 `removed` 数组移除对应名称，再启动 flowx。
6. **安装外部示例插件**。从仓库根目录启动后，在 **插件 → 从本地文件夹安装** 填写 `examples/external-plugins/flowx-city-weather`，点击 **从路径安装**。默认配置下，左侧会出现 **天气**。修改安装副本 `data/plugins/flowx-city-weather/client.js` 可验证热重载。也可以设置 `externalPluginDirs: ["examples/external-plugins"]` 并重启 host 来原地加载示例，两种方式选一种即可。
7. `workflow.call` 节点用于工作流调用工作流；被调用工作流直接 start（`trigger.type = "workflow"`），同样**跳过它自己的触发器**。参见 [tests/workflow-call.test.ts](tests/workflow-call.test.ts)。
8. 用 `pnpm test` 和 `pnpm typecheck` 运行测试与类型检查。用 `curl http://127.0.0.1:8787/api/workflows` 查询工作流列表。

[默认工作流目录](examples/basic/workflows)包含[成都天气播报](examples/basic/workflows/chengdu-weather.flowx.json)，开发时运行数据保存在项目根目录的 `data/`。

工作流目录只读取 `*.flowx.json` 文件。每个文件包含 `id`、可选的 `title` 和 `description`，以及由 `nodes` 和 `edges` 构成的 `graph`。触发器从图中推导。升级时，旧的 `.ts` 文件和已编译的旧版本不会再加载。历史事件保留，依赖这些旧版本的运行无法继续。

```bash
pnpm test        # node:test 集成测试和单元测试
pnpm typecheck   # tsc --noEmit
pnpm build:react-vendor  # 升级 react / react-dom 后重建共享 vendor（生成物已提交）
```

## 现在的实现范围

| 包 / 插件 | 内容 |
|---|---|
| `packages/kernel` | 自写的 Context / Service / `ctx.provide` / `inject` / fiber-effect / 事件 / 插件 config 校验；provider 消失时 consumer 卸载，恢复后重新 apply |
| `packages/sdk` | `defineNode`、`defineGraphWorkflow`、`analyzeWorkflowGraph`、`runWorkflowGraph`，负责节点契约、画布校验、模板与单游标执行，另提供 Zod 和错误序列化 |
| `packages/runtime` | 节点注册表、画布文件读写、SQLite 版本快照、驱动与重放、等待与恢复、取消、重试、崩溃恢复、确定性检查 |
| `packages/run-store-sqlite` | `run_events` append-only journal（条件写由 runtime 串行区 + 事务保证） |
| `packages/blobs` | 内容寻址的本地 blob 存储 `LocalBlobStore`；`flowx-blobs` 插件提供 `ctx.blobs`；runtime 在存在 `ctx.blobs` 时把超过阈值（默认 32 KiB）的顶层事件 payload 外置并透明还原 |
| `packages/triggers` | 触发器描述注册表 `ctx.triggers`（`flowx-triggers` 提供） |
| `packages/schedule-trigger` | `flowx-schedule` 插件：按 definition 里的 `trigger.schedule` 节点 cron 自动 start，definition 变化时重排 |
| `packages/workflow-call` | `flowx-workflow-call` 插件：`workflow.call` 节点，工作流调用工作流，跳过被调用方触发器 |
| `packages/node-bash` | `flowx-node-bash` 插件：系统内置 `bash` 节点（`bash -lc`，stdout/stderr/exitCode/timeout/env/cwd，effect=external） |
| `packages/node-flow` | `flowx-node-flow` 插件：系统内置控制流节点 `flow.if`（条件判断，9 种比较运算）、`flow.loop`（按 count 循环，count 支持变量）和 `flow.foreach`（按 items 数组迭代） |
| `packages/node-delay` | `flowx-node-delay` 插件：内置 `delay` 延迟节点，按毫秒等待，支持取消和重启恢复 |
| `packages/node-js` | `flowx-node-js` 提供 JavaScript 脚本节点，读取上下文并返回变量 |
| `packages/projects` | Jira、TAPD 按需复用的项目目录、同步和节点定义库 |
| `packages/node-tapd` | `flowx-node-tapd` 提供同步、查询、读取、流转、评论和指派节点 |
| `packages/node-jira` | `flowx-node-jira` 提供同步、查询、读取、流转、评论和指派事项的工作流节点 |
| `packages/node-human` | `flowx-node-human` 插件：内置 `human.confirm` 人工确认节点（基于 `suspend` / `resume`，输出 boolean） |
| `packages/server` | 原生 `node:http` 路由、静态资源、JSON 请求、HttpResult、SSE、浏览器来源检查和可选的插件访问检查 |
| `packages/api` | `/api` JSON 路由、`/api/workflows` 画布读写、`/api/nodes` 节点面板元数据（含 `builtin`、`plugin` 来源）、`/api/events` SSE、`/api/triggers`；run 详情带该 run 的 definition revision 快照（见下） |
| `packages/client-kernel` | 浏览器 ESM 内核：service/inject、effect、slot registry（含 `{node, dispose}` 视图清理）、启动清单加载、按 revision 的客户端热重载与依赖级联（inject 服务提供方 / slot 定义方） |
| `packages/client-modules` | `flowx-client-modules` 插件：客户端启动清单（内容 hash revision）、bundle 路由、`/flowx/client-events` SSE、热安装 `upsert/remove`、共享 React vendor `/flowx/vendor/react.js` 与 HTML import map |
| `packages/host` | 配置读取、插件文件夹发现（含 `<dataDir>/plugins` 自动发现）与 `plugin.json` 校验、服务注入、`startHost()` 启动入口、CLI |
| `packages/plugin-manager` | `flowx-plugins` 插件：`/api/plugins` 目录与安装 API；系统/外部/数据目录插件列表与来源标记、本地路径/文件夹上传/Git 克隆安装、清单校验、冲突检测、安装到 `<dataDir>/plugins` |
| `plugins/flowx-*` | 系统插件的标准文件夹包装（nodes、definitions、runtime、run-store-sqlite、server、client-modules、api、blobs、triggers、schedule、workflow-call、node-bash、node-js、node-flow、node-human、plugins） |
| `plugins/trigger-webhook` | 把 webhook POST 转成 `workflows.start` / `resume` 的触发器插件 |
| `plugins/ui-shell` / `ui-workbench` | 第一方客户端插件：统一外壳/slot 与左侧导航（工作流 / Agent / Apps / 插件，及 `ctx.shell.registerPage` 动态导航页），以及节点画布工作台（画布、节点面板与 `[built-in]`/插件来源标识、多端口分支/循环连线、模板/JSON 属性编辑、缩放平移、手动运行、运行日志、SSE + 轮询兜底）；运行历史复用画布做全览、节点上下文、按步骤播放和数据流动画 |
| `plugins/ui-plugins` | 第一方插件页面：外部和系统插件列表、功能、影响范围与状态（热重载 / 需重启）、本地文件夹选择/本机路径安装、Git 仓库安装 |
| `examples/external-plugins/flowx-city-weather` | 外部视图插件示例（默认不加载，由你从插件页安装）：向左侧导航注册「天气」页，并可通过修改 `client.js` 验证热重载 |
| `scripts/build-react-vendor.ts` | 把 React、React DOM 和 JSX runtime 打包成一个共享浏览器 ESM（`packages/client-modules/vendor/react.js`） |
| `examples/basic` | 根配置 `flowx.config.json` 加载的成都天气播报工作流 |

已覆盖的运行时规则：

- 同一 run 单 driver、单在途 `ctx.call`；`CONCURRENT_CALL`、`DETERMINISM_VIOLATION`、`NODE_NOT_FOUND`、`SCHEMA_VALIDATION` 等错误码。
- `exec.suspend(payload)` 使用不可捕获的控制流信号，`resume` 不会再次执行节点的 `execute`；wait 的 `responseSchema` 是节点 output schema 的 JSON Schema 快照，resume 时用它校验。
- 崩溃恢复：`pure`/`idempotent` 自动 attempt+1；`external` 进入 `interrupted` 等 `retry`；retry 只授权一次新的 attempt；effect 快照和当前节点定义都安全才自动重试。
- 重放从画布入口开始，已完成的调用直接读取日志。`inputHash` 使用规范 JSON，流程结束前必须消费完所有既有 `callIndex`。
- 取消即时终态并 abort 当前节点；晚到的完成/失败/挂起结果会被丢弃。
- 定义 revision 固定；改源文件只影响新 run；旧 revision 仍可按 id+revision 取到。
- `flowx-definitions` 校验画布并将图数据的规范 JSON 存为不可变快照。相同内容的格式调整不改变版本。
- **大 payload**：启用 `flowx-blobs` 时，事件的顶层字段（`input` / `output` / `payload` 等）JSON 超过 `blobThreshold` 会被存进内容寻址 blob 文件，journal 里只留 `{ "$flowxBlob": "<sha256>", "$flowxBlobBytes": <n> }` 引用。`get` / `list` / `listWaits` / `getEvents` / HTTP API 都返回还原后的值，重放同样透明；关闭该插件后没有 blob 引用写入。该 marker 形状是保留的。
- **SSE**：`GET /api/events` 先用 `event: hello` 握手，之后每个 `flowx/run-event` 发一条精简的 `event: run-event`（runId、seq、type、ts、callIndex、node）；连接有 15s 心跳，不保存 Last-Event-ID 回放，重连后客户端自己拉快照。工作台已用 EventSource，并保留 2s 轮询兜底。主机插件热切换后，工作台收到 `nodes-changed` 会重新获取节点目录，保留编辑中的画布和搜索词。
- **触发器**：`flowx-triggers` 提供描述注册表；`trigger-webhook` 按配置注册可选的 public webhook 路由（`secret` / `secretEnv` 校验，`x-flowx-secret` 请求头或 `flowx_secret` 查询参数），只调用 `ctx.workflows.start` / `resume`，不实现外部事件去重。
- **图形工作流与触发器语义**：`defineGraphWorkflow` 校验图并提取触发器；`trigger.*` 节点只声明入口，不进入步骤链。`flow.if` 按配置的 `left/operator/right` 计算 `{ result: boolean }` 并走 `true`/`false` 边；`flow.loop` 只负责**按次数循环**：`count` 可填数字或 `{{node.path}}` 变量模板（解析后为非负整数，默认 1），重复 `body` 边后再走 `done`；`flow.foreach` 只负责**数组迭代**：`items` 可填 JSON 数组或 `{{node.path}}` 模板，对每个元素执行一次 `body` 边，再走 `done`。两者的 body 路径最后都要连回本节点，body 内可用 `{{loop.index}}` / `{{loop.results}}`（迭代另有 `{{loop.item}}`），完成后可用 `{{循环节点id.count}}`、`{{循环节点id.results}}`。`flowx-schedule` 按 `trigger.schedule.config.cron` 定时 `start`；手动 `POST /api/runs` 记录 `trigger.type = "manual"`、`workflow.call` 子流程记录 `trigger.type = "workflow"`，两者都不经过触发器。运行事件里带 `trigger`，`RunView` 也暴露 `trigger`。`workflow.call` 用父 run 的稳定 `idempotencyKey` 派生确定性子 run id，并在崩溃恢复时重新接上同一个子 run；父 run 取消会取消等待中的子 run。图形解释器给每次节点调用附带 `{ graph: { nodeId, loops } }` 元数据（不参与 inputHash 与重放比较），写入该调用的所有 `step/*` 事件；`loops` 是外层到内层的 `{ nodeId, kind, index, total }` 帧，供运行历史把 step 映射回画布节点和循环轮次。
- **插件安装与热重载**。host 扫描系统目录 `pluginDirs`、外部目录 `externalPluginDirs` 和安装目录 `<dataDir>/plugins`。插件管理器拒绝覆盖同名系统或外部插件。详情中的「热重载」表示该插件具备热加载能力，具体操作以接口返回为准。客户端模块更新通过 `/flowx/client-events` 推送。浏览器只替换变化的插件及其依赖方，替换会重置相应插件的 React 状态。
- **共享下拉框**可通过 `import { dropdown } from '@flowx/client-modules/dropdown'` 引入。将 `dropdown({ label, options, value, onChange })` 返回的按钮放入表单，`options` 每项为 `[值, 显示文本, 是否禁用]`，最后一项可省略。用户选中不同的值后，`onChange` 接收字符串值。方向键移动高亮，回车确认，Esc 收起。
- **多文件视图插件**可以在 `client.js` 旁创建 `client.modules/`，通过 `import { createWorkbench } from './client.modules/workbench.js'` 使用原生 ES 模块，无需构建。该目录内的普通 `.js` 文件会提供给浏览器，服务端代码放在目录外。修改子模块也会触发插件热重载。首方示例见 [工作台入口](plugins/ui-workbench/client.js) 和 [工作台视图分层](docs/architecture.md#工作台视图分层)。
- **视图插件与共享 React**：客户端入口导出 `apply(clientCtx)` 与可选 `inject`。`ctx.slots.register(slot, view)` 仍是底层扩展位（slot 名由 UI shell 定义，如 `main` / `plugins`）；视图函数可返回 DOM Node、字符串、数组，或 `{ node, dispose }`，切换页面或插件卸载时会调用 `dispose`（适合 `ReactDOM.createRoot(...).unmount()`）。UI shell 额外提供 `ctx.shell`：`registerPage({ id, label, icon, order, sidebar }, view)` 会定义一个由注册插件拥有的 `page:<id>` slot、添加导航按钮，并在插件卸载时一起移除。声明 `sidebar: true` 的视图收到 `{ sidebar, closeSidebar }`，可挂载专属列表并在选择后关闭窄屏抽屉；使用它的插件需要 `inject: ['slots', 'shell']`。HTML 壳注入 import map，把 `react`、`react-dom`、`react-dom/client`、`react/jsx-runtime`、`react/jsx-dev-runtime` 都映射到 `/flowx/vendor/react.js`（同一份 React 实例），视图插件可以直接 `import { createElement, useState } from 'react'` 与 `import { createRoot } from 'react-dom/client'`，无需自己打包 React；也可以继续自带打包。现有第一方 UI（`ui-shell` / `ui-workbench` / `ui-plugins`）仍是原生 DOM JS，新的视图插件可用 React；共享 React 示例见 `tests/fixtures/flowx-nav-test`。
- **系统节点（built-in）**：`bash`（`bash -lc`，返回 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`；非零退出不抛错，超时/中止/输出超过 2MB 抛错；effect=`external`，崩溃后需人工 retry）、`flow.if`、`flow.loop`、`flow.foreach`、`delay`（按毫秒等待）、`human.confirm`（挂起等待 boolean 应答）、`workflow.call`。这些节点由 `plugins/flowx-*` 提供并标记 `builtin: true`；`/api/nodes` 同时返回来源插件名和 `help`，画布显示为 `[built-in] <插件名>`（第三方节点显示 `[plugin] <插件名>`），长说明统一收在标题旁的 `?` 弹出层里。图形解释器对普通循环（不通过 `flow.loop`/`flow.foreach` 的环）也有 100000 步执行预算，防死循环。
- 在画布添加「延迟」并填写 `durationMs`。例如填写 `1000` 表示等待 1 秒。时长为 0 到 2147483647 的整数，0 表示立即继续。节点返回设定的 `{ durationMs }`。等待期间运行保持 `running`，可以取消。重启后只等待剩余时间。
- **优雅停机**：`ctx.workflows.recover()` 由 host 在**所有**插件 apply 完成后才触发（节点插件在字母序上可能晚于 `flowx-runtime`，不能提前恢复）；host 停止时对在途节点发 `shutdown` abort，不写取消/失败事件，journal 留待下次启动恢复；只有真正的用户取消才传播到 `workflow.call` 的子 run。
- **访问控制**由部署环境负责。插件可通过 `ctx.server.addAccessCheck` 为普通路由增加访问检查。Webhook 和 Apps 回调由各自的插件校验。

## Agent 对话

启动 host 后，在左侧打开 **Agent**。首次使用时，开发环境会把配置文件所在目录加入项目。指定应用数据目录后，新数据库的初始项目为 `<dataDir>/plugin-dev`。点「项目」右侧的 **＋** 可添加运行 host 的计算机上的其他目录，填写绝对路径。同一目录只登记一次。点项目名新建聊天，从项目下方或「最近」继续已有对话。两处只高亮当前选中的一行，项目下的会话保留标题缩进，选中背景铺满整行。项目从列表移除后可重新添加，文件和对话都会保留。

1. 在 **Apps → ChatGPT-Codex** 点 **连接**，检查运行 host 的系统账号能否访问本机 Codex 和可用模型。已登录的 Codex 可直接使用，无需另设目录或再次登录。直接打开 Agent 或调用工作流节点也会自动检测。插件需要支持 [app-server](https://developers.openai.com/codex/app-server/) 临时线程和历史消息注入的 Codex CLI，默认从 PATH 查找 `codex`，macOS 也会查找 ChatGPT 应用中的 CLI。需要指定路径时，设置 `plugins.flowx-agent-codex.binary` 为可执行文件绝对路径，重启 host。
2. 点输入框右下角的模型名，拖动滑杆时，滑块跟随指针，标题实时显示最接近的推理强度。松开后滑块对齐相应档位。也可以用方向键逐档调整。点弹窗内的模型名可以换模型或选择模型支持的更多档位。右上角按钮恢复默认设置。按 Enter 发送，Shift+Enter 换行。可以粘贴、拖入图片或通过 **＋** 选择图片和文本文件。文本文件会展开到草稿中。语音输入需要浏览器提供听写功能并允许麦克风访问。
3. 默认「由我批准」使用 Codex 工作区写入权限，遇到权限请求时在对话里处理。也可选择「只读」或把审批交给 Codex 的「帮我批准」。选择「完全访问」并确认后，Codex 能够访问网络、运行命令、读写工作区外文件，无需逐次批准。权限选择随消息保存在当前对话中，随时可以切回「由我批准」。发送键在运行中变成停止键。切换页面不会取消正在执行的任务，重启 host 后未完成的轮次标记为已中断。
4. 要引用项目工作项，先在 **Apps** 连接 TAPD 或 Jira。进入 **Agent → 项目旁的 … → 项目设置**，选择候选项目，或直接输入 TAPD 项目 ID、Jira 项目键，点 **验证并绑定**。一个目录可以同时绑定两个来源。Jira 授权多个站点时从列表选定站点和项目。
5. 发送消息会带上已绑定的来源和项目编号。点输入框 **＋ → 引用工作项**，输入 TAPD 缺陷 ID 或 Jira 工作项键。核对插入草稿的标题和描述后再发送。断开 Apps 连接后无法继续查询，可在项目设置中解除关联。
6. 点聊天旁的 **…** 改名或归档。点侧栏搜索图标，进入 **已归档对话** 可以恢复。

**消息流**会把连续的工具操作默认收成一行，回复和计划仍按顺序显示。点摘要展开各项操作，再点命令行查看 Shell 输出和执行状态，命令和输出可分别复制。运行时当前操作的文字有扫光，工具结束后仍在处理时显示「正在思考」。等待批准、等待回答和正在回复也有对应提示，轮次结束后提示消失。向上滚动可暂停跟随，点底部浮动按钮回到最新消息。收到最终回复后，点「已执行 … 项操作」可以回看过程。

需要**额外权限**时，先在输入框上方核对请求和原因，再选择「拒绝」或「允许这次」。点「允许这次」旁的箭头可选「允许这次对话」。对于普通命令，即使 Codex 只接受单次批准，Flowx 也可以在当前对话中记住选择，只复用相同目录、相同命令和相同权限的批准。菜单会说明适用范围。只允许单次确认的管理操作和向终端发送输入等请求没有对话选项。

会话授权在同一 Flowx 对话续聊时继续生效，包括复用该对话的工作流。切换权限模式并发送消息、归档对话、移除项目、卸载提供者或重启 host 都会清除授权。Flowx 不写入 Codex 的永久审批规则。

Agent 只展示当前 Flowx 数据目录中的聊天。手动聊天和工作流每轮都使用临时线程，不在 Codex 会话列表中新增记录。旧版已写入 Codex 的记录会保留。对话正文、附件、命令输出、项目路径和关联信息保存在本地 SQLite，请保护数据目录并限制 host 访问。

续聊时，Flowx 从当前会话恢复最近 **32 个已完成轮次**中的用户和助手文本，总计最多 64,000 个 UTF-16 代码单元。优先保留最近的完整轮次，最新一轮本身超长时截断。历史图片、工具记录、审批信息和失败或中断的轮次不发给模型。重启后和续聊旧版对话时使用同一规则。

启用插件白名单时加入 `flowx-agent`、`flowx-agent-codex`、`flowx-server`、`flowx-client-modules` 和 `ui-shell`。要在 Apps 管理连接，另加 `flowx-apps`。

### 在工作流里调用 Agent

启用白名单时另加 `flowx-node-agent` 和 `flowx-nodes`。在「Agent · 调用」中选择已登记的本地项目，填写消息。可选提供者（默认 Codex）、模型、推理强度和权限。节点与手动聊天共享项目绑定，审批和提问在 Agent 页处理。工作流不能选需手动确认的「完全访问」。执行期间节点等候回复，取消运行会停止对应轮次。

| 会话策略 | 用法 |
| --- | --- |
| 新建会话 `new`（默认） | 每次新建，可填任务键，留给后续查询或复用。 |
| 指定会话续聊 `resume` | 在会话选择器中选一条，或将上游的 Flowx 会话 ID 传入 `chat`。可同时登记任务键。 |
| 按任务复用 `reuse` | 必填 `taskKey`。续聊最近关联的未归档会话，查不到才新建。 |

例如 TAPD 缺陷重开时，先用 `tapd.get`（节点 ID 为 `detail`）获取缺陷的项目编号、ID、标题和最新描述，再用 `agent.call`。选择本地代码项目，策略选「按任务复用」，任务键填 `tapd:{{detail.project}}:bug:{{detail.id}}:fix`，消息填 `请根据最新复测结果修复 {{detail.title}}，并运行相关测试。详情如下 {{detail.description}}`。同一个缺陷要单独做评审，可把末尾改成 `:review`。多站点来源也应包含站点 ID。任务键用于关联，不自动读取事项或发送给模型。

如需先判断是否继续，使用「Agent · 查询任务会话」(`agent.sessions`)，传入相同的项目、提供者和任务键。用 `found` 接条件判断，`chat` 是最近关联的会话 ID，`running` 表示是否占用，`items` 最多列出 50 条。可先让人工确认再选续聊或新建。跨项目、跨提供者、已归档或正在运行的会话无法指定续聊。

调用成功返回 `chat`、`turn`、`reused` 和最后一条回复 `text`。消息和回复会进入运行记录，请勿传入凭据。Agent 可能修改文件，执行中断后请先在 Agent 页核对结果，再决定是否人工重试。

### 用 Agent 管理工作流和外部插件

支持 MCP 的提供者在手动对话中按需使用以下工具。可直接说「创建一个每周一提醒我确认的工作流，先手动跑一次」或「检查日报上次失败在哪一步，先给出修改建议」。

| 工具 | 用途 |
| --- | --- |
| `flowx_workflows` | 统计工作流，按 ID 或标题搜索 |
| `flowx_workflow` | `nodes` 查节点和参数，`get` 读图，`validate` 检查结构与缺失节点，`create/update/delete` 管理画布，`triggers` 控制自动触发 |
| `flowx_run_history` | 统计近期执行状态和耗时 |
| `flowx_run` | `recent` 查运行 ID，`start` 手动启动，`inspect` 按运行和步骤调试，`cancel` 取消，`resume` 答复等待，`retry` 重试中断步骤 |
| `flowx_plugins` | `list` 列出外部插件或按名称查看源码目录、入口和版本，支持检查、测试、更新和新装 |

只读模式可查询详情和校验图。由工作流调用的 Agent 只能使用两个摘要工具。**手动对话的详情查询可能把节点配置、输入输出和错误信息发送给所选模型**。改变工作流或运行状态前需要单次确认。手动启动会实际执行节点，Bash 命令以 host 权限运行。

修改或删除前，Agent 先读取当前版本。更新可只改标题或描述，传入图时会替换整张画布。保存遵循[画布规则](docs/canvas-connections.md)，允许未连完的草稿。新建带自动触发的画布或首次加入定时节点时，默认关闭自动触发。调试时可按运行记录的版本查看旧图，用 `callIndex` 查看指定步骤的输入输出。长值会截断。只有 `interrupted` 可重试，已失败的运行需修复后重新启动。

#### 创建和更新外部插件

外部插件的测试代码只能放在该插件自己的源码目录内，单独运行。根目录的 `pnpm test` 只运行框架和首方插件测试。例如，在 `examples/external-plugins/flowx-city-weather` 目录执行 `node --test tests/*.test.ts` 可检查天气页面。

在输入框键入 `/` 或点击 **＋** 选择 `/创建插件`，再输入需求，例如 `/创建插件 新增一个 Markdown 转纯文本的节点`。发送时 flowx 只为这一轮附上精简的插件规范。只发指令时 Agent 会先询问需求。它沿用所选项目和权限，默认建议在 `<dataDir>/plugin-dev/<name>` 创建独立插件，自带运行所需的入口和依赖。安装副本位于 `<dataDir>/plugins/<name>`。

启用 `flowx-plugins` 后，直接说「更新某个插件的功能」即可。原来的四个插件工具合并为 `flowx_plugins` 的 `action`。系统插件不列出，也不能通过这些操作检查、测试或替换。

- `list` 返回外部目录和已安装插件。配置的外部目录就地开发。已安装插件在 `sourceDir` 下修改，若缺少源码，可先从安装副本 `dir` 复制到开发目录。
- `check` 检查清单、主机入口语法和客户端模块树。`test` 在临时进程检查注册和清理，传 `node`、`input` 可执行指定节点。
- `reload` 更新运行中的安装副本，或重载已声明热加载的外部主机插件。新插件的检查、测试和 `install` 需要在本轮使用 `/创建插件`。

测试、安装和重载各需单次确认。审批针对发起请求时复制的文件，之后的源码修改需再次提交。**仅运行可信插件**。临时进程不连接正式运行库，但插件仍能读写本机文件和访问网络。热加载成功后代码在正式 host 中运行。涉及外部写入的节点请使用测试账号和模拟输入。

也可以直接在插件目录之外运行 CLI，无需启动 host 或提供配置文件。以下命令使用仓库的默认数据路径。

```sh
pnpm flowx plugin check data/plugin-dev/my-plugin
pnpm flowx plugin test data/plugin-dev/my-plugin
pnpm flowx plugin test data/plugin-dev/my-plugin --node my.upper --input '{"text":"hello"}'
```

CLI 返回 JSON。失败时退出码为 1，`phase` 和 `error` 标出失败阶段和原因。测试提供节点注册表和模拟 HTTP 路由，默认只测试注册和清理。指定节点后才执行该节点。测试和正式工作流共用输入、输出和挂起校验，包括转换后的数据能否写入 JSON 日志、挂起时能否生成响应 schema。

安装和更新会重新检查待发布的文件。客户端检查覆盖入口和同名 `*.modules/` 目录中发布的所有 JS 文件，校验静态导入、导出及入口的 `apply` 导出。动态导入和页面行为仍需在浏览器验证。打开的页面遇到导入失败时保留旧视图，遇到 `apply` 失败时尝试恢复上一版及依赖它的视图。浏览器内的恢复不会撤回已提交的主机版本。

#### 主机插件热加载

在外部插件的 `plugin.json` 中显式声明，例如：

```json
{ "name": "my-plugin", "version": "0.1.0", "entry": "./index.mjs", "hotReload": true }
```

- 热加载插件可省略 `inject` 或注入 `nodes`、`server`。在同步 `apply` 中使用 `ctx.nodes.register`、`ctx.server.route`、`ctx.provide` 和 `ctx.effect`。`effect` 必须返回同步清理函数。入口与 `apply` 会在测试进程和正式 host 分别运行，不要在其中做持久写入。使用相对导入并随插件打包依赖，不依赖工作区链接。
- 新装或从源码重新安装会自动预检。插件详情的 **重新加载** 读取当前安装副本或配置的外部目录。混合插件的 `client` 随主机版本一起发布。修改开发目录后应重新安装或使用 Agent 的 `flowx_plugins` 执行 `reload`。
- 只要有未结束的工作流（包括等待和中断）、该插件有在途 HTTP 请求、其他插件依赖它的服务，或另一个插件操作正在进行，切换就会被拒绝。处理完后重试。预检失败不会替换已安装文件。正式注册失败且资源清理成功时会尝试恢复旧版。更新和回滚保留插件的 HTTP 路由匹配顺序。若资源清理或恢复失败，系统会停止该插件的热切换，请检查错误并重启。
- Host 启动时先完成插件注册并发起工作流恢复，再开启定时调度。启动期间 HTTP 请求返回 503，待服务就绪后重试。
- 需要其他主机服务、子插件或异步清理时，省略 `hotReload`，按常规方式安装并重启。系统插件及 host 配置的修改仍需重启。重启会中断正在执行的 Agent 轮次。

#### 查询运行情况

直接向 Codex 提问即可查询运行情况。flowx 会在新对话和续聊中自动接入运行时 MCP 服务，无需手动配置。

| 可以这样问 | 返回范围 |
| --- | --- |
| 现在有多少条工作流？ | 默认只查当前 host 的工作流总数。 |
| 找出名字里有「日报」的工作流。 | 按 ID 或标题搜索，返回匹配数量和最多 5 条元数据。 |
| 总结一下最近的执行情况。 | 默认统计最近启动的 20 次执行，返回各状态数量、成功平均耗时和最近 3 条的状态及时间。 |
| chengdu-weather 最近 10 次执行中有几次失败？ | 可按工作流 ID 筛选，统计最近 1 到 50 次执行。 |

工作流和执行历史分别依赖 `flowx-definitions` 和 `flowx-run-store-sqlite`。查询覆盖当前 flowx 数据目录，与聊天目录及 TAPD、Jira 绑定无关。普通对话不会自动附带运行数据。两项摘要工具共用每轮 4 次的额度，单次摘要最多 4 KiB，合计最多 8 KiB。摘要不含图内容、运行输入输出、触发参数、错误正文和日志。Agent 自身的文件和命令权限由所选权限模式控制。

## Apps 应用连接

打开 **Apps**，在 **全部应用** 或对应分类中找到要连接的应用，也可以在右侧搜索名称、说明、分类和账户。点击左侧的 **已连接** 可管理现有连接。授权过期或验证失败时，左侧会显示 **需要处理**。

**ChatGPT-Codex** 使用本机 Codex 的现有登录。点 **连接** 只检查登录状态和可用模型，不弹出授权页、不发送聊天消息，Flowx 不保存 Codex 登录凭据。可在 **管理** 中重新检测或断开。主动断开后，需点 **连接** 才能再次调用，本机 Codex 仍保持登录。无法访问时 Agent 节点仍可添加和编辑，调用时会提示原因。

连接后，在 **Apps → AI 助手 → ChatGPT-Codex** 或应用列表的 **详情** 中查看当前账号、订阅方案和额度。进度条表示剩余额度，旁边显示已用比例和本地时间的重置日期。只展示 Codex 实际提供的周期，例如 5 小时或每周。下方列出可用重置次数、积分余额、最近一个有记录日期的 Token 用量，以及登录方式、Codex CLI 版本和运行 host 的机器上的可执行文件路径。

点击 **刷新** 重新读取。订阅和用量属于整个账号。未返回的数值显示「未提供」。使用 API Key 等其他登录方式时只显示适用的信息。查看详情不会发起聊天。

**TAPD** 默认使用个人令牌。点 **连接 → 获取 TAPD 个人令牌**，将令牌粘贴到访问令牌栏，点 **验证并绑定**。无需填写项目 ID，打开账户后点 **同步项目** 获取[参与的项目](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/user_participant_projects.html)。验证成功后本机加密保存，可在 **管理** 中重新检测或替换令牌。

**Jira** 使用带授权凭据的 Apps 插件时，点 **连接**，在弹窗中登录并确认授权即可。flowx 自动保存连接、关闭弹窗并刷新项目或站点信息。浏览器拦截弹窗时会在当前页完成授权并返回 Apps。用户无需填写应用凭据、粘贴个人令牌、安装 CLI 或部署授权中转服务。

连接后，在 **Apps → 项目管理** 下点击 **Jira - 站点名 · 用户名** 或 **TAPD - 账户名**，选择项目即可浏览事项。两端都显示编号、标题、类型、状态、处理人和更新时间。TAPD 的需求、任务和缺陷合并展示，保留项目自定义状态。有单项权限限制时会单独提示。旧版 Jira 只读连接需要重新授权一次才能显示用户名和写入事项。

- 列表只读本机 SQLite。首次使用时点击 **同步项目**，进入项目后点击 **增量同步**。首次同步会拉取全部事项，后续按修改时间更新。需要清理已删除、移出项目的记录时，点击 **完整同步**。Apps 不会定时或在打开页面时自动核对。
- 每页 30 条，支持类型筛选和跨页搜索。连接仍有效时，网络异常也可浏览已有摘要。打开详情会在线读取最新内容并更新摘要。Jira 支持输入完整事项键直达详情。
- 项目名、事项标题、状态和处理人等列表字段以明文保存在本机 `flowx.db`。列表缓存不保存事项描述或令牌。断开连接或成功替换授权会清空对应缓存。

### Jira 和 TAPD 的同步与本地查询

Apps 管理连接和授权。项目浏览由 `ui-projects` 提供，Jira 和 TAPD 分别通过 `flowx-node-jira`、`flowx-node-tapd` 注册节点。直接在节点列表搜索对应平台，无需再次选择应用。单站点 Jira 可省略站点，TAPD 无站点字段。同步事项和本地查询使用本地项目选项，也可传入变量。

| Jira | TAPD | 用法 |
| --- | --- | --- |
| `jira.syncProjects` | `tapd.syncProjects` | 同步项目清单，清理不再可见的项目及其本地事项 |
| `jira.syncIssues` | `tapd.syncIssues` | 按项目增量同步事项，勾选 `full` 执行完整核对 |
| `jira.projects` | `tapd.projects` | 按关键词查询本地项目，返回 `items`，项目键为 `key` |
| `jira.issues` | `tapd.issues` | 按项目、关键词和类型查询本地事项，返回 `items` |

同步节点等待完成后返回总数 `total`、同步时间 `syncedAt` 和警告 `warnings`。所有类别都失败时节点报错。查询节点每次默认返回 30 条，最多 100 条。`hasMore` 为真时，把 `next` 传入下一次查询的 `offset`。

例如把「同步项目 → 查询本地项目 → 数组迭代 → 同步事项」接起来。迭代输入选查询节点的 `items`，循环体内的项目用 `{{loop.item.key}}`，将同步事项节点连回迭代节点。需要周期执行时再添加定时触发器。Jira 写入后需要更新列表时，可接一个同步事项节点。

### TAPD 工作流节点

启用 `flowx-apps`、`flowx-app-tapd` 和 `flowx-node-tapd`。以下节点在线访问 TAPD。选择项目和事项类别后可直接选择事项，也可以从前序列表传入 `kind`（需求 `story`、任务 `task`、缺陷 `bug`）和 `id`（传给 `issue`）。写入需要有相应权限的个人令牌，网页授权仅支持读取。

| 节点 | 输入与用途 |
| --- | --- |
| `tapd.list` | 按项目和类别分页读取，传入上一页的 `next` 作为 `cursor` |
| `tapd.get` | 读取详情、处理人和候选目标状态 `transitions`。工作流配置无法读取时返回 `warnings` |
| `tapd.transition` | 选择目标状态，或传入标识、唯一名称。执行时重新检查，权限和必填字段由 TAPD 校验 |
| `tapd.comment` | 以绑定账户的昵称提交评论正文 `body` |
| `tapd.assign` | 选择一位项目成员或传入昵称 `assignee`，替换原有处理人 |

若 TAPD 要求填写额外的流转字段，请在 TAPD 完成该次流转。写入中断时请先核实结果，避免重复操作。

### Jira 工作流节点

启用 `flowx-apps`、`flowx-app-jira` 和 `flowx-node-jira` 后，在工作流的节点列表搜索 Jira。节点沿用 Apps 连接。点「选择」依次选择站点、项目和事项，可按名称搜索和加载更多事项。流转节点显示当前事项允许的目标状态与动作，指派节点可按姓名搜索处理人。选项显示名称，工作流保存对应的键或 ID。更改上级选择会清除依赖它的固定值，保留变量。只有一个站点时 `site` 可留空，直接传事项键时也可以省略项目。指定项目后，运行时会校验事项归属。

每个字段都可以直接输入或点「添加变量」。如果站点、项目或事项要到运行时才能确定，后续依赖它的选项无法在编辑时查询，可直接传变量或固定值。Cloud 和 Data Center 都以当前授权用户在项目中的实际权限为限。

| 节点 | 输入与用途 |
|---|---|
| `jira.list` | 输入项目键 `project`，按更新时间倒序返回 `items`。把 `next` 传入下一次的 `cursor` 继续翻页 |
| `jira.get` | 输入事项键 `issue`，如 `APP-123`，读取标题、描述、状态、处理人 ID 和可用流转 `transitions` |
| `jira.transition` | 输入 `issue` 和 `transition`，可填流转 ID、流转名称或唯一的目标状态。重名时用流转 ID |
| `jira.comment` | 输入 `issue` 和评论正文 `body`，按项目默认可见范围发布 |
| `jira.assign` | 输入 `issue` 和 `assignee`，Cloud 使用 accountId，Data Center 使用用户名 |

若读取事项的节点 ID 为 `task`，后续节点可以将 `issue` 设为 `{{task.id}}`，在条件节点用 `{{task.status}}` 判断当前状态后再流转。写操作会立即修改 Jira。若运行中断或请求超时，请先在 Jira 核实结果，避免重复评论。工作流输入和输出会进入本机运行记录。

### 变量与 JavaScript 脚本

在步骤字段旁点「添加变量」，可按路径、节点名或说明搜索。列表来自工作流输入、上游节点的输出字段和最近一次运行的数据。文本会在光标处插入变量，整个字段只含一个模板时保留原类型。数组示例用下标 0，批量处理可以把 `{{list.items}}` 交给「数组迭代」，在循环体中选择 `{{loop.item.id}}`。分支汇合后只能读取本次实际执行过的节点，路径缺失会使运行失败。

例如将「Jira · 读取事项」→「JavaScript 脚本」→「Jira · 添加评论」连起来。假设节点 ID 分别为 `get`、`js`、`comment`，脚本可以这样写。

```js
const task = ctx.get
const note = ctx.input.note || '已完成检查'
return { issue: task.id, comment: task.title + '（' + task.status + '）' + note }
```

脚本里的「添加变量」会插入 JavaScript 引用，如 `ctx.prev.title`、`ctx["get-2"].status` 或 `ctx.loop.item`。支持 `await`，源码中的 `{{...}}` 保持原样。点击「添加输出变量」，填入 `issue` 和 `comment` 及其说明，下游在首次运行前就能选到它们。说明可省略，实际输出由 `return` 的 JSON 对象决定。评论节点的事项选择 `{{js.issue}}`，正文选择 `{{js.comment}}`，多站点时可沿用 `{{get.site}}`。

`flowx-node-js` 随默认配置启用。**仅运行可信脚本**。脚本以宿主权限运行，无沙箱。上下文是副本，修改它不会覆盖原步骤。默认超时 30 秒，可设置 `timeoutMs` 至多 300000 毫秒，输出上限 2 MB。脚本可能有外部副作用，运行中断后需要核实结果再人工重试。

### 私有发行包中的 OAuth 应用

TAPD 个人令牌连接可跳过此节。有用户态 OAuth 接入权限时，设置 `plugins.flowx-app-tapd.allowOAuth` 为 `true` 可额外启用网页授权。

`flowx-apps` 负责分发应用凭据。发布方在平台登记应用、完整回调地址和下表权限，将签发的凭据交给私有发布流水线。以下步骤只在发布时执行。

1. 流水线从密钥存储读取 `FLOWX_APPS_OAUTH_CLIENTS`，内容是 JSON 数组。每条记录包含 `plugin`（例如 `flowx-app-tapd` 或 `flowx-app-jira`）、`id`（`tapd` 或 `jira`）、`clientId` 和 `clientSecret`。自建 Jira 还要提供与 `baseUrl` 一致且末尾不带斜杠的 `issuer`。
2. 在干净的发布目录执行 `pnpm bundle:apps`。用生成的 `dist/plugins/flowx-apps` 替换发行版中的 `plugins/flowx-apps`，再按正常流程安装工作区依赖。使用插件白名单时加入 `flowx-apps` 和需要的连接插件，页面依赖 `ui-shell`。

**只向可信的自托管环境分发**。插件目录中的 `oauth-clients.json` 仅供 host 读取，持有发行包或能读取主机文件的人可以取得应用密钥。不要提交到 Git 或公开发布。源码仓库不含真实密钥。测试或隔离部署可以设置 `plugins.flowx-apps.useBundledClients` 为 `false`，跳过读取发行包内的凭据。插件没有匹配凭据时兼容下表的 host 环境变量，两者都缺失时页面显示「暂不可用」。

| 连接插件 | 兼容的 host 环境变量 | 默认本机回调地址 | 权限 |
|---|---|---|---|
| [flowx-app-tapd](https://open.tapd.cn/document/api-doc/API文档/授权凭证/用户态.html) | `FLOWX_TAPD_CLIENT_ID`、`FLOWX_TAPD_CLIENT_SECRET` | `http://127.0.0.1:18781/api/apps/tapd/callback` | `story#read bug#read` |
| [flowx-app-jira](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) | `FLOWX_JIRA_CLIENT_ID`、`FLOWX_JIRA_CLIENT_SECRET` | `http://127.0.0.1:18782/api/apps/jira/callback` | Cloud 使用 `read:jira-work read:jira-user write:jira-work offline_access`，Data Center 使用 `WRITE` |

在 [Atlassian 控制台](https://developer.atlassian.com/console/myapps/) 注册 Jira Cloud 的 OAuth 2.0 集成时，选 Account-level 可访问用户已授权的多个站点，选 Resource-level 可限制到用户选择的站点。添加 Jira API 的 `read:jira-work`、`read:jira-user` 和 `write:jira-work` 权限，插件在授权链接中附加 `offline_access` 以刷新授权。未开启分享的应用仅限应用所有者和贡献者安装。其他用户使用前需由发布方在 Distribution 填写发布信息并启用分享。

本机开发可将上述 JSON 数组直接保存到 `plugins/flowx-apps/oauth-clients.json`，仅允许当前用户读写，并重启 host 使其生效。此文件已加入 Git 忽略列表。

**本机运行** 时浏览器和 host 在同一台电脑上。请使用启动时打印的地址，保持主机名一致。两个插件的回调端口独立于主界面端口，仅在授权期间监听本机。端口被占用时可在 `flowx.config.json` 的 `plugins.flowx-app-tapd.callbackPort` 或 `plugins.flowx-app-jira.callbackPort` 中改为其他固定端口，同时更新服务商登记的地址。

**内网部署** 时，如果浏览器和 host 不在同一台机器，或服务商要求 HTTPS，请通过带访问控制的 HTTPS 反向代理访问 flowx，并将 `plugins.flowx-apps.publicOrigin` 设为浏览器访问的源。此时回调使用这个源和原路径，不另开回调端口。例如以下配置对应 `https://flowx.example.org/api/apps/jira/callback`。

```json
{
  "plugins": {
    "flowx-apps": { "publicOrigin": "https://flowx.example.org" },
    "flowx-app-jira": { "baseUrl": "https://jira.example.org/jira" }
  }
}
```

**自建 Jira** 请填写可信的 `baseUrl`，在 [Jira Data Center](https://confluence.atlassian.com/adminjiraserver101/jira-oauth-2-0-provider-api-1455427907.html) 创建入站 OAuth 应用。生产环境使用 HTTPS 回调。省略 `baseUrl` 时连接 Jira Cloud。切换 Jira 实例后需要重新授权。

### 管理连接

每个数据目录为每个应用保留一份绑定。Jira 按需刷新授权，TAPD 个人令牌失效后点 **管理 → 重新绑定**。授权失败或取消会保留原绑定。**断开连接** 删除本地用户授权并保留插件分发的应用凭据，若要撤销平台授权请前往服务商的账户设置。

已有绑定仍可使用，验证成功后才会替换。设置 `"allowToken": true` 可在 Jira 启用令牌表单和重新检测，或在 TAPD 显示兼容 API 用户名的输入框。TAPD 设置 `"allowToken": false` 时仅提供 OAuth。

请妥善保管 SQLite 数据库和 `<dataDir>/apps.key`，恢复备份需要两者。只允许可信用户使用 host，工作流中的 Bash 和 JavaScript 可访问宿主环境变量和文件。连接插件负责授权和服务商 API，独立的节点插件负责注册工作流节点。

## HTTP API（第一版）

默认可直接访问页面、API 和 SSE，无需提供登录凭据。浏览器对普通路由的写请求应从工作台同源发出。Apps 和 Agent 的特定请求头、OAuth 回调校验及 Webhook 密钥仍由各插件处理。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agent`、`/api/agent/models/:provider` | 可用 Agent、项目和聊天摘要，以及指定提供者的可用模型 |
| GET | `/api/agent/chats/:id`、`/api/agent/events` | 对话快照与待确认请求、SSE 更新 |
| GET | `/api/agent/sources/:app` | 已连接应用的候选项目 |
| POST | `/api/agent/projects`、`/api/agent/projects/:id/{binding,issue,hide}` | 添加目录、绑定或解除关联、读取工作项、移出列表。Agent 写请求均需 `X-Flowx-Agent: 1` |
| GET | `/api/agent/archive` | 已归档对话 |
| POST | `/api/agent/turns`、`/api/agent/chats/:id/{interrupt,reply,edit,restore}` | 发消息、停止指定轮次、回复审批或提问、改名、归档或恢复 |
| GET | `/api/apps` | 应用、可用连接方式、回调地址及绑定状态，不返回凭据 |
| POST | `/api/apps/:id/projects`、`/issues`、`/issue`（同一应用前缀） | 按 `site` 查询项目，传 `project` 和可选 `cursor` 分页读取事项，传 `project` 和 `id` 读取详情。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/bind` | 启用令牌方式后，JSON 提交 `token` 和插件声明的表单字段，验证后绑定，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/details` | 按需读取已连接本机应用的详情，内容由插件提供，无请求体，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/probe` | 重新检测本机应用或使用原地址和原凭据重新检测令牌，无请求体，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/connect` | 本机应用检测成功返回 `{"ok":true}`。OAuth 返回授权 URL，传入 `{"popup":true}` 时另返回查询用的 `ticket`，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/authorization` | 传入 `ticket` 获取授权进度，附加 `cancel: true` 可取消，需 `X-Flowx-Apps: 1` |
| GET | `/api/apps/:id/callback` | 服务商回调，校验一次性 state 和浏览器 cookie 后关闭弹窗或返回 Apps |
| POST | `/api/apps/:id/disconnect` | 禁用本机应用连接或删除远端绑定，使未完成的连接尝试失效，需 `X-Flowx-Apps: 1` |
| GET | `/api/definitions` | 当前定义列表（id、revision、title…） |
| GET | `/api/workflows` | 画布列表，每项包含 `id/title/description/revision/triggers/triggersEnabled/hasExternalTrigger/graph` |
| GET | `/api/workflows/:id` | 单个 workflow（含 graph/triggers） |
| GET | `/api/workflows/:id/export` | 下载当前画布 JSON，字段为 `id`、可选的 `title` 和 `description`、`graph: { nodes, edges }` |
| POST | `/api/workflows/import` | 请求体直接传导出的 JSON 对象，成功返回 `{ ok, workflow }`，包含新 ID |
| POST | `/api/workflows/:id/clone` | 无需请求体。克隆当前已保存的工作流，返回 `{ ok, workflow }`，含副本的新 ID |
| DELETE | `/api/workflows/:id` | 删除画布文件和当前登记，保留版本快照与运行记录，返回 `{ ok: true }`。文件已被外部修改时返回 409 |
| PUT | `/api/workflows/:id/title` | 用 `{ title: string }` 更新工作流显示名称，返回 `{ ok, title }` |
| PUT | `/api/workflows/:id/triggers` | 用 `{ enabled: boolean }` 切换当前工作流的自动触发，返回 `{ ok, enabled }` |
| PUT | `/api/workflows/:id/graph` | 接收 `{ title?, description?, nodes, edges, confirmStop? }`。需要确认停止时返回 409（`TRIGGERS_ENABLED` 或 `RUN_ACTIVE`），用户同意后带 `confirmStop: true` 重提。校验后写入画布文件并返回 `{ ok, workflow }`。允许连线未完成。重复 ID、无效端口或非法连线返回 400 `INVALID_GRAPH`。带 `If-Match: *` 时仅更新已有工作流，目标不存在返回 412 |
| GET | `/api/nodes` | 节点面板元数据：已注册节点的 `name/title/description/effect/builtin/plugin/inputSchema`，以及 `trigger.schedule`/`trigger.manual` 的配置 schema（同样带 `builtin/plugin`） |
| GET | `/api/triggers` | 触发器描述列表（没有 triggers 服务时为空数组） |
| GET | `/api/events` | SSE 流：`hello`、`run-event`、`nodes-changed`；15s 注释心跳 |
| POST | `/api/runs` | body `{ definitionId, input? }` → `{ runId }`；手动执行，跳过触发器 |
| GET | `/api/runs?status=&definitionId=` | run 快照列表。指定 `definitionId` 且不按状态筛选时，加 `overview=1` 可同时获取所有工作流的启用状态、在途状态和下次定时时间 |
| GET | `/api/runs?definitionId=demo&page=1&pageSize=10` | 提供任一分页参数即返回运行摘要和 `total`、`page`、`pageSize`。页码从 1 开始，每页默认 10 条，最多 100 条。可选 `status`、`trigger`（如 `manual`、`schedule`、`workflow`、`webhook`）和 `q`（运行 ID 片段，忽略大小写）。分页时 `overview=1` 还返回当前工作流的在途运行 `activeRuns` |
| GET | `/api/runs/:runId` | 返回 `{ run, events, workflow }`，其中 `workflow` 包含运行固定版本的 `id/title/description/revision/triggers/graph`，快照缺失时为 `null` |
| GET | `/api/plugins` | `{ plugins, installedDir }`，含来源（system / external / installed）、版本、描述、目录、入口、修改时间、启用和加载状态。已加载的主机插件另有 `host`，含状态、提供与依赖的服务名、直接依赖方 |
| POST | `/api/plugins/enabled` | body `{ name, enabled: boolean }`，返回插件状态、`restartRequired` 和 `hotReloaded` |
| POST | `/api/plugins/reload` | body `{ name }`，从已启用的外部目录或安装副本重新加载主机插件。忙时返回 409，预检失败返回 400 |
| POST | `/api/plugins/remove` | body `{ name }`，删除安装副本或移除外部引用，返回 `restartRequired` |
| POST | `/api/plugins/install/local` | body `{ path }`（host 本机文件夹）或 `{ files: [{ path, contentBase64 }] }`（浏览器选择的文件夹）；复制到 `<dataDir>/plugins/<name>`；返回 `restartRequired` / `hotReloaded` |
| POST | `/api/plugins/install/git` | body `{ url, ref? }`；`git clone --depth 1` 后校验并复制到 `<dataDir>/plugins/<name>`；返回 `restartRequired` / `hotReloaded` |
| POST | `/api/runs/:runId/cancel` | body `{ reason? }` |
| POST | `/api/runs/:runId/retry` | 仅 `interrupted` 状态可用 |
| GET | `/api/waits?onlyOpen=1&runId=` | wait 列表 |
| GET | `/api/waits/:waitId` | 单个 wait |
| POST | `/api/waits/:waitId/resume` | body `{ payload }` |

`ctx.workflows`（注入 `flowx-runtime` 的 host 插件）还直接提供 `getEvents` / `waitForIdle` 等方法，测试和嵌入代码可以直接用。

### 客户端路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/flowx/client-events` | SSE：`hello` 和 `modules` 事件携带当前客户端插件清单 `{ plugins: [{ name, url, rev }] }` |
| GET | `/flowx/client/:name.js?rev=...` | 客户端插件 ESM bundle；`rev` 只是缓存键，路由按 `name` 找当前文件 |
| GET | `/flowx/vendor/dropdown.js` | 首方视图共用的单选下拉框模块 |
| GET | `/flowx/vendor/react.js` | 共享 React 运行时（React + React DOM + JSX runtime，一个 ESM） |

## 配置与插件

仓库根目录的 `flowx.config.json` 使用以下配置。

```json
{
  "title": "flowx",
  "dataDir": "data",
  "workflowsDir": "examples/basic/workflows",
  "pluginDirs": ["plugins"],
  "listen": { "host": "127.0.0.1", "port": 8787 }
}
```

相对路径默认以配置文件所在目录为基准。`dataDir` 省略时也取 `data`。开发时运行 `pnpm flowx`，数据写入 `<项目根目录>/data`。

分发时，启动器可通过环境变量 `FLOWX_APP_DATA_DIR` 给 CLI 指定应用数据目录的绝对路径。例如 macOS 上设置为 `/Users/user/Library/Application Support/FLOWX`，同一份配置就会使用 `/Users/user/Library/Application Support/FLOWX/data`。此时 `dataDir` 必须是应用数据目录内的相对路径。工作流、系统插件和外部插件目录仍按配置文件位置解析。

**沿用旧数据**。新配置不会自动迁移旧目录。若之前使用仓库默认的 `.flowx/data`，先停止 host 并备份，确认根目录下还没有 `data`，再执行 `mv .flowx/data data`。这样会一起迁移数据库、密钥、插件和附件。

- `pluginDirs` 里每个子文件夹如果有 `plugin.json` 就会被发现；`enabledPlugins` 省略时默认启用所有发现的插件，已停用或移除的插件除外。
- `externalPluginDirs`（默认 `[]`）里的插件目录来源标记为 `external`（「外部」），保留源目录，热加载时创建临时版本副本；`pluginDirs` 是系统插件目录（来源「系统」），`<dataDir>/plugins` 是安装目录（来源「数据目录」）。`examples/external-plugins` 默认不在任何一份目录配置里，所以测试插件不会被自动加载。
- `plugin.json` 需要 `name`、`version`，以及 `entry`（host ESM）和/或 `client`（浏览器 ES module）之一。
- host 插件的入口导出 `apply(ctx, config)` 和可选 `inject`、`Config`；客户端插件导出 `apply(clientCtx)` 和可选 `inject`。
- 本仓库的系统插件实现在 `packages/`，标准插件文件夹包装在 `plugins/flowx-*`。外部节点插件可以自带 Zod 4，在 `apply` 中直接向 `ctx.nodes.register` 传入节点定义对象，无需依赖仓库里的 `@flowx/sdk`。runtime 在注册时记录提供节点的插件名和 `builtin` 标记。外部节点省略 `builtin`，画布通过 `/api/nodes` 返回的 `{ builtin, plugin }` 显示来源。
- **为什么很多 `plugins/flowx-*/src/index.ts` 只有一行 `export { apply, inject } from '@flowx/...'`？** 这是有意的：`plugins/*` 是“标准插件文件夹”（`plugin.json` + 入口），实现代码统一放 `packages/*`，方便复用、测试和独立发布；host 只认 `plugin.json`/entry，不关心 entry 背后是本仓库 package、npm 包还是本地文件。所有节点插件（`flowx-node-bash`、`flowx-node-js`、`flowx-node-flow`、`flowx-node-delay`、`flowx-node-human`、`flowx-node-tapd`、`flowx-node-jira`、`flowx-node-agent`、`flowx-workflow-call`）和 `flowx-runtime` 等都是薄包装，不是空实现；现在没有示例节点插件。
- 工作流输入省略时按 `null` 传入；在 UI 里运行时默认给出 `{}`。
- `flowx-schedule` 默认由根配置启用；它监听 definition 变更（启动时以及 `saveGraph` 之后）并重排 cron 任务。`flowx-workflow-call`、`flowx-node-bash`、`flowx-node-js`、`flowx-node-flow`、`flowx-node-delay`、`flowx-node-human`、`flowx-node-tapd`、`flowx-node-jira` 也随根配置自动启用。

### 可选插件配置示例

```json
{
  "plugins": {
    "flowx-server": { "host": "127.0.0.1", "port": 8787 },
    "trigger-webhook": {
      "hooks": [
        { "id": "demo", "path": "/hooks/demo", "definitionId": "chengdu-weather",
          "secretEnv": "FLOWX_WEBHOOK_SECRET" },
        { "id": "confirm", "path": "/hooks/confirm", "action": "resume",
          "secretEnv": "FLOWX_WEBHOOK_SECRET" }
      ]
    },
    "flowx-runtime": { "blobThreshold": 32768 }
  }
}
```

- `flowx-blobs` 由宿主自动补 `dataDir`，默认存到 `<dataDir>/blobs`；`flowx-runtime` 的 `blobThreshold` 单位是 JSON 字节，默认 32768，设 `0` 关闭外置。
- `trigger-webhook` 的 `action` 默认 `start`（必须有 `definitionId`），`action: "resume"` 的请求体是 `{ waitId, payload }`；`input` 与 JSON 请求体做浅合并（请求体优先）。
- `flowx-server` 的 `host` 和 `port` 可覆盖顶层 `listen`。通过反向代理访问时，将 `plugins.flowx-server.publicOrigin` 设为浏览器使用的源。省略时会沿用 `plugins.flowx-apps.publicOrigin`。

## 第一版的边界

- 一个 SQLite 数据目录只由**一个 host 进程**独占；不做多副本、HA、租户、实例间同步。
- blob 只有写和读，没有 GC / 引用计数；删除数据目录就是重置。
- SSE 没有事件回放。
- 画布登记时校验图结构。每次执行节点时，Zod 校验节点输入和输出。
- 画布图形工作流支持分支（`flow.if` 的 true/false）、按次数循环（`flow.loop` 的 count）、数组迭代（`flow.foreach` 的 items）、合并和普通回边；**不支持并行分支**（只有一个执行游标），也还没有任意表达式/变量赋值语法（复杂逻辑可用 `js` 或 `bash` 节点）。`flow.loop` / `flow.foreach` 是解释器控制节点，本身不写 step 事件；body 内的步骤照常进 journal。嵌套循环共用 `loop` 变量（内层覆盖外层），目前不能从内层直接读外层的 `loop.index`。
- 运行历史的步骤时间线来自 `step/*` journal 事件。`flow.loop` / `flow.foreach` 本身不写 step 事件，画布上的循环轮次由循环体步骤的 `graph.loops` 元数据还原（0 轮的循环不会出现在循环体元数据里）；旧版本运行（没有 `graph` 元数据）或缺少图快照的运行仍可查看步骤时间线和详情，但不会猜测映射到当前画布节点。等待中的运行可通过运行概览、执行历史面板或 `/api/waits/:waitId/resume` 提交应答。
- 主机热加载只支持显式声明 `hotReload: true` 的外部插件。插件安装不执行依赖安装或构建脚本。Git 仓库要求根目录或唯一一级子目录有 `plugin.json`，浏览器文件夹上传上限 16 MB。
- `bash` 节点**没有沙箱**，以 host 进程权限执行任意 shell 命令；只适合可信工作流。没有内建 HTTP / 日志节点：天气这类 HTTP 场景由 `bash` + `curl` 完成；需要结构化 HTTP、JSON 变换/数据映射时写独立节点插件。`human.confirm` 是系统节点，基于已有的 `suspend/resume`；`demo.*` 等示例节点已全部删除。
- 图形中的 `flow.if` 只支持有限的比较运算（truthy/falsy/eq/ne/gt/gte/lt/lte/contains）；`flow.loop` / `flow.foreach` 没有 `while` 配置，需要条件回边时可用 `flow.if` 往回连（有步数预算），也可通过 `workflow.call` 递归。
- `workflow.call` 是同步语义：父 run 在子流程结束（包括等待人工确认）前保持 `running` 并占用一个在途 call；它不做跨工作流并行。
- 直接编辑 `workflows/*.flowx.json` 需要重启 host 才会登记。从画布或 API 保存会立即更新定义并重排定时器。
- 同一个 `trigger.schedule` 不会堆叠 run：上次它启动的 run 仍在 `running`/`waiting` 时后续 tick 跳过，直到 run 终态；手动运行和 `workflow.call` 不受此限制。

## 目录速览

```
packages/           内核、sdk、runtime、blobs、triggers、schedule-trigger、workflow-call、node-*、server、api、client-kernel、client-modules（含 vendor/react.js）、host、plugin-manager
plugins/            系统插件的标准插件文件夹 + trigger-webhook + ui-shell/ui-workbench
examples/basic/     画布工作流示例
examples/external-plugins/  外部视图插件示例（flowx-city-weather；默认不加载，由插件页安装或配置 externalPluginDirs）
scripts/            构建脚本（build-react-vendor.ts）
tests/              kernel / definitions / runtime / blobs / server / sse / triggers / graph / schedule / workflow-call / host 测试
docs/architecture.md
```
