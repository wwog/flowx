# flowx

flowx 是一个在本机运行的可视化工作流工具。把重复的工作拆成几步，在画布上连起来，就能手动运行、定时执行，或让其他系统通过 Webhook 启动。

比如，发布前先请人确认。审批通过就生成发布通知，否则生成暂缓通知。等待期间即使重启 flowx，也能回来继续审批。

![flowx 工作台中的版本发布审批流程，人工确认后按结果走向两个分支之一](docs/screenshots/release-approval.png)

## 可以用它做什么

- **批量处理任务**。按条件选择下一步，逐条处理列表，或把常用步骤做成可复用的子工作流。
- **处理失败**。查询失败时可以自动重试。批量任务默认遇错停止，也可以[跳过或收集失败项](docs/workbench.md#迭代出错后如何恢复)。外部操作结果未知时需人工核实。通过 [API](docs/api.md) 重试时，必须指定中断的调用序号和尝试次数。
- **连接日常工具**。连接成功后，Apps 左栏会在对应分类下显示应用或站点入口。可以查询和更新 Jira、TAPD 事项，在 [TMM](docs/apps.md#tmm-消息与回复) 查看登录昵称和数据目录、发送普通消息和 HTML 卡片并等待回复，或让 Agent 在指定项目中处理任务。
- **用微信和 Agent 对话**。在 **Apps → 即时通讯 → 微信** 选择本地项目，用本人微信扫码绑定 [ClawBot](docs/apps.md#微信-clawbot)。在微信里发送文字或图片，就能在「微信 · OpenClaw」专属会话中查看消息并收到 Agent 的文字回复。保持 flowx 主机运行即可，无需另装 OpenClaw。
- **在工作流中收发微信消息**。绑定后，画布会出现[微信发送和收取节点](docs/apps.md#微信工作流节点)，可发送文字或图片，也可以等待带指定文字的消息再继续。工作流已接收的消息不会触发 Agent 回复。重新检测微信连接失败时暂停收发，检测通过后从原进度继续。
- **加入自己的逻辑**。用 JavaScript 整理数据，用 Bash 执行本机命令，也可以安装插件增加节点和页面。
- **查看运行过程**。实时跟踪进度，在执行历史里逐步回放，查看每一步的输入、输出和错误。

## 让 Agent 修复 TAPD 缺陷

导入 [TAPD 缺陷修复示例](docs/tapd-repair.flowx.json)，选择缺陷、TMM 会话和已绑定 TAPD 项目的 Git 仓库。运行后，TMM 会发出修复预告。接下来的 **30 秒**内可以在工作台取消运行。倒计时结束后，任务进入 **Agent → Agent 队列**。示例使用独立 Git worktree，先在会话里查看差异，确认后才合并到本地分支。

在 **Apps → 项目 → 事项列表** 点 **Agent**，可打开对应会话和执行历史，或对已合并的修复发起 **Agent 撤回**。撤回也需审查差异。工作流创建的会话默认闲置 3 天后归档，从事项打开即可恢复。**设置** 集中管理启动页面、外观、Agent 项目、并发数和归档天数。详见[配置与审批步骤](docs/agent.md#从-tapd-预告到人工合并)。

## 跑一次示例

准备 Node.js 26 或更高版本和 pnpm，在仓库根目录运行以下命令。

```bash
pnpm install
pnpm flowx
```

1. 打开终端显示的地址，默认是 [http://127.0.0.1:8787](http://127.0.0.1:8787)。
2. 在「工作流」页点击「导入」，选择仓库里的 [docs/approval.flowx.json](docs/approval.flowx.json)。
3. 点击「手动运行」。在应答框里填 `true`（同意）或 `false`（暂缓），点击「提交应答」。
4. 打开「执行历史」，查看走过的分支和生成的通知。示例只生成文字，不会发送消息或执行发布。

按住导航标签左右拖动即可调整顺序。主机会保存顺序并同步到其他窗口。停用插件后，对应标签会隐藏，重新启用时恢复原位。

窄窗口下，导航在底部居中，主题和设置在右上角。将鼠标移到 Flowx 旁的侧栏按钮或窗口左边缘即可预览列表，点击按钮可保持展开。

同时打开同一工作流时，旧窗口无法覆盖或运行其他窗口刚保存的版本。出现版本冲突时，先点「另存为副本」保留当前编辑，再刷新查看最新版。

编辑工作流文件时，条件节点的出边须用 `fromPort` 指定 `true` 或 `false`。详见[画板连线规则](docs/canvas-connections.md)。

没有工作流时，画布占满左栏以外的区域。打开工作流后，点击「添加节点」或选中节点即可打开右侧面板。面板宽度固定为左栏的默认宽度。

右键点击左侧列表中的工作流，可复制 ID、克隆、导出或删除它。用键盘选中该行后按 Shift+F10 也能打开菜单。删除时，在工作台弹窗里核对名称和 ID，点击「确认删除」才会移除画布文件。按 Esc 可取消。

> 默认页面和 API 无需登录。脚本和主机插件可以使用本机权限，请只运行可信内容，勿将端口直接开放给不可信网络。

## 从插件市场安装扩展

主机装好 Git 后，打开 **插件 → 插件市场**，在默认市场搜索插件，点击 **下载并安装**。默认配置下，插件会在导航栏添加页面。打开工作流，点击 **添加节点** 即可使用对应节点。

| 插件 | 页面功能 | 工作流节点 |
| --- | --- | --- |
| [RSS 订阅器](examples/external-plugins/flowx-rss) | 订阅 RSS 或 Atom，搜索文章，筛选未读或批量标为已读 | `rss.read`、`rss.latest` |
| [GitHub 助手](examples/external-plugins/flowx-github) | 在本机关注仓库，查看概况、Issue、PR 和发布版本 | `github.repository`、`github.issues`、`github.pulls`、`github.releases` |
| [城市天气](examples/external-plugins/flowx-city-weather) | 绑定城市，查看当前天气和七天预报 | `weather.query` |

例如，要每天早上查看成都天气，可以把定时触发器连接到「查询城市天气」，将 `city` 填为 `成都`。天气页和工作流共享同一地点 60 分钟内的查询结果。更多参数见[市场插件的节点和页面](docs/extensions.md#市场插件的节点和页面)。

市场由内置插件 `flowx-marketplace` 提供。默认仓库指向本项目的 [examples/external-plugins](examples/external-plugins)。点击 **添加仓库** 可接入其他 Git 仓库，市场根目录的 [index.jsonl](examples/external-plugins/index.jsonl) 每行描述一个插件。详见[插件市场与仓库格式](docs/extensions.md#插件市场与仓库格式)。

## 配置与 CLI 构建

在 macOS 上开发工作台时，安装依赖后可在根目录执行 `pnpm dev`。它会直接从源码启动主机和桌面窗口。开发时，两种启动方式共用仓库的 `data/`。启动第二个入口时会复用已运行的本机服务，详见[开发与打包](docs/architecture.md#独立-cli-和-macos-工作台)。

拖动窗口顶部 50px 内的空白区可以移动窗口，双击可切换最大化。按钮、输入框、链接和分隔条保留原有操作。通过 [GitHub Releases](https://github.com/wwog/flowx/releases/latest) 安装的桌面版会自动检查更新。RC 是候选版标记，更新按数字版本号判断，例如 0.1.0 RC 可升级到 0.1.1。候选阶段不保证数据兼容，更新前请先备份数据目录。普通版本可以稍后安装，必需版本可选择更新或退出。详见[发布和更新](docs/release.md)。

[默认配置](flowx.config.json)只需指定标题、数据目录和监听地址。首次启动会创建 `data/workflows/`，工作台保存的文件都在这里。系统插件固定放在配置文件旁的 `plugins/`，通过工作台安装的插件存放在 `data/plugins/`。只有需要传递插件参数时才填写可选的 `plugins` 对象，详见[插件配置](docs/extensions.md#安装停用与移除)。

在 macOS 上运行 `pnpm build:cli`，然后执行 `./dist/cli/flowx`。分发时复制整个 `dist/cli/`，其中包含 Node、系统插件、Web 资源和当前架构的 [TMM 原生模块](docs/apps.md#tmm-消息与回复)。打包后的 CLI 和桌面应用默认共用 `~/Library/Application Support/Flowx-App/data/`，也可用 `FLOWX_APP_DATA_DIR` 指定其上级目录。

工作台偏好、草稿和插件数据由运行时保存，更换窗口或本机端口后仍可读取。插件开发请使用 [`ctx.storage`](docs/extensions.md#插件存储)，禁止使用浏览器存储保存这些内容。

## 文档

- [工作台使用指南](docs/workbench.md) · [应用连接](docs/apps.md) · [Agent](docs/agent.md)
- [插件开发与安装](docs/extensions.md) · [HTTP API](docs/api.md)
- [系统架构](docs/architecture.md) · [插件内核](docs/kernel.md) · [工作流执行与恢复](docs/runtime.md) · [画板连线规则](docs/canvas-connections.md)
