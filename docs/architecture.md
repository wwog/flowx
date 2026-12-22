# flowx 系统架构

flowx 由一个 Node.js 主机进程（host）和浏览器里的工作台组成。主机独占一个数据目录，负责加载插件、执行流程和保存记录。浏览器通过 HTTP 操作主机，靠服务器推送的事件（SSE）刷新画面。关闭页面后，主机仍可调度任务、等待应答和继续执行。

读代码时先分清三件事。**内核**决定哪些插件可以工作，**SDK**决定画布下一步走向哪里，**运行时**决定这个步骤应该执行、等待，还是复用上次的结果。

以批量查询为例，节点插件报告限流，运行时根据节点的副作用和重试策略决定何时再试。次数耗尽后，运行时把错误和处理决定写在同一条事件里。SDK 按所属循环的策略停止、跳过或收集该项，继续沿原图执行。工作台通过节点目录获取配置规则，按事件展示失败原因。内核只负责装配和清理插件。详见[单项失败处理](runtime.md#单项失败处理)。

## 组件如何协作

```mermaid
flowchart TB
  subgraph browser["浏览器"]
    client["客户端内核与 ui-shell"] --> views["工作流、Agent、Apps、插件页面"]
  end
  subgraph host["单个 Node.js 主机"]
    server["flowx-server"] --> api["flowx-api"]
    server --> modules["flowx-client-modules"]
    api --> defs["definitions · 画布与版本"]
    api --> runtime["workflows · 运行时"]
    triggers["定时器、Webhook"] --> runtime
    runtime --> defs
    runtime --> sdk["SDK · 图解释器"]
    runtime --> registry["nodes · 节点注册表"]
    plugins["脚本、人工确认、子流程、应用节点"] -->|注册| registry
    runtime --> store["runStore · 事件日志"]
    runtime --> blobs["blobs · 大字段"]
  end
  views <-->|HTTP 与 SSE| server
  modules -->|启动清单与模块| client
  defs --> db[("flowx.db")]
  store --> db
  blobs --> files["blobs/"]
```

图中按调用和数据流画出主要路径。主机里的各项服务由同一个[插件内核](kernel.md)装配。浏览器有独立的内核和服务表，两个环境之间只交换请求、响应、模块和事件。

### 从服务名找到实现

主机插件在 `inject` 中写服务名。例如 `flowx-runtime` 依赖 `nodes`、`definitions` 和 `runStore`，装配后提供 `workflows`。同一插件可以消费和提供多个服务，也可以只注册路由或节点。

| 服务或入口 | 提供方与代码 | 负责什么 |
| --- | --- | --- |
| `hostLifecycle` | [host](../packages/host/src/index.ts) | 报告主机是否已就绪 |
| `definitions` | [flowx-definitions](../packages/runtime/src/definitions.ts) | 读取和保存画布，管理当前版本、历史快照和触发开关 |
| `nodes` | [flowx-nodes](../packages/runtime/src/nodes.ts) | 按类型查找节点定义，记录提供者和内置标记 |
| `workflows` | [flowx-runtime](../packages/runtime/src/workflows.ts) | 启动、驱动、恢复、取消、重试、补录和查询运行 |
| `runStore`、`blobs` | [flowx-run-store-sqlite](../packages/run-store-sqlite/src/index.ts)、[flowx-blobs](../packages/blobs/src/index.ts) | 追加和读取事件，按内容存放大字段 |
| `triggers`、`schedule` | [flowx-triggers](../packages/triggers/src/index.ts)、[flowx-schedule](../packages/schedule-trigger/src/index.ts) | 前者登记触发器描述，后者安排定时任务并提供下次运行时间 |
| `server` | [flowx-server](../packages/server/src/index.ts) | HTTP 路由、静态文件、SSE、来源和访问检查 |
| `/api/workflows`、`/api/runs` 等 | [flowx-api](../packages/api/src/index.ts) | 将请求转交给定义和运行服务，提供节点目录和运行事件 |
| `clientModules`、`pluginDev` | [flowx-client-modules](../packages/client-modules/src/index.ts)、[flowx-plugins](../packages/plugin-manager/src/index.ts) | 发布前端模块，管理插件目录、安装与更新 |
| `apps`、`jira`、`tapd`、`tmm` | [flowx-apps](../packages/apps/src/index.ts) 和各 `flowx-app-*` | 分开管理应用授权与具体平台操作 |
| `projects:jira`、`projects:tapd` | Jira 和 TAPD 连接插件复用[项目库](../packages/projects/src/index.ts) | 同步项目和事项，本地搜索，在线读取详情 |
| `agents` | [flowx-agent](../packages/agent/src/index.ts) | 项目绑定、会话、审批和提供者注册。首方[适配器](../packages/agent-codex/src/index.ts)调用本机 Codex |
| 浏览器 `slots`、`shell` | [客户端内核](../packages/client-kernel/src/kernel.js)、[ui-shell](../plugins/ui-shell) | 管理视图挂载点、导航和页面 |

内核和基础服务都不注册业务节点。`plugins/flowx-node-*` 和 `plugins/flowx-workflow-call` 通过 `ctx.nodes.register` 注册系统节点，并声明 `builtin: true`。外部节点使用同一入口。应用连接也与节点分开，例如 `flowx-app-jira` 提供授权后的接口，`flowx-node-jira` 才把查询、评论等操作放进画布。

[TMM 接入](apps.md#tmm-消息与回复)沿用这项分工。`flowx-app-tmm` 在 Node 进程内加载原生 SDK，维护扫码会话并查询群名和用户资料。它通过 Apps 的账号视图展示昵称，打开详情时再读取本机会话数量和 TMM 数据根目录。`flowx-node-tmm` 分别注册普通消息、22 型 HTML 卡片和收取消息节点。两个发送节点都在收到发送回执后完成。收取节点通过运行时的持久等待关联回执和可选按钮。

## 主机从启动到停止

1. [CLI](../packages/host/src/cli.ts) 调用 [loadHostConfig](../packages/host/src/config.ts)。[仓库配置](../flowx.config.json)从 `plugins/` 加载系统插件，从 `examples/basic/workflows/` 读取画布，运行数据写入 `data/`。相对路径以配置文件所在目录为基准。
2. [加载器](../packages/host/src/loader.ts)扫描系统目录、外部目录和 `<dataDir>/plugins/`，先检查清单与名称冲突，再应用 `enabledPlugins` 和停用、移除记录。主机把浏览器入口交给客户端模块服务。
3. [startHost](../packages/host/src/index.ts) 创建根上下文，按插件名顺序载入普通主机入口。内核按服务是否齐备决定何时调用 `apply`。定义服务读取工作流，节点插件向注册表登记类型。随后主机初始化选择热加载的外部插件。缺依赖的插件保持 `pending`，普通插件初始化报错会使启动失败。
4. 主机等待 HTTP 监听就绪。准备期间 `hostLifecycle.ready` 为假，HTTP 返回 503。就绪后，主机先调用 `workflows.recover()`，再发出 `flowx/host-ready` 启动定时调度。这个顺序让恢复逻辑能看到完整的节点注册表，并让调度器识别上次尚未结束的运行。
5. 停机时，主机停止热更新，关闭 HTTP 服务，卸载插件，清理临时版本并关闭数据库。运行时中止在途调用、清除内存计时器，保留可恢复的日志。用户主动取消则会写入不可逆的 `run/cancelled`。

## 跟踪一次审批

以 [版本发布审批](approval.flowx.json) 为例。画布有五个节点，每次完成审批只执行其中三个步骤。手动触发标记不占步骤，两个结果分支只走一个。

| 阶段 | 发生的事 | 留下的记录 |
| --- | --- | --- |
| 导入 | 工作台向 `POST /api/workflows/import` 提交画布。定义服务分配新 ID，校验并保存文件 | 当前版本指针和不可变画布快照 |
| 启动 | `POST /api/runs` 提交导入后的 ID。运行时固定该版本，返回 `runId` | `run/created` |
| 等人回答 | `human.confirm` 调用 `exec.suspend`，本轮驱动退出 | 第 1 次调用的 `step/started`、`step/waiting`，含等待 ID 和应答格式 |
| 提交决定 | `POST /api/waits/:waitId/resume` 校验布尔值。驱动从入口重放，直接取这次回答作为第 1 步的输出 | `wait/resolved`、`step/completed` |
| 选路 | `flow.if` 读取 `{{review}}`，解释器按布尔结果选边。选中的 `js` 节点返回通知文字 | 第 2、3 次调用各自的开始与完成事件，随后是 `run/completed` |

**运行时重放**用于继续未结束的运行。它会校对历史调用，复用已完成的输出，再执行剩余步骤。**工作台回放**只读运行时固定的画布和事件，即使点击播放也不会执行脚本。两者共用同一份日志。

### 其他入口和执行边界

- 手动运行、定时触发、[Webhook](../plugins/trigger-webhook/src/index.ts) 和子流程最终都调用 `workflows.start`。触发来源写入运行记录。关闭自动触发仍可手动运行、调用子流程或回答已有等待。
- 一个运行只有一个驱动器和一个执行游标，同一时刻最多有一个未结束的节点调用。分支可以汇合，也可以沿回边循环。同一运行不支持并行分支或通用 DAG 调度。不同运行可分别推进。
- [子流程](../packages/workflow-call/src/index.ts)有独立运行记录。父步骤等待子流程结束，重放时按稳定 ID 重新关联。禁止直接或间接递归。定时器发现同一触发器还有未结束的运行时会跳过本次触发。
- [SDK](../packages/sdk/src/index.ts) 校验图、解析变量、选择分支并维护循环。普通步骤经运行时校验和调用。`flow.loop` 和 `flow.foreach` 的轮次由解释器维护，循环体内的步骤照常记录。模板仅支持路径读取，复杂计算可交给脚本节点。

## 数据放在哪里

| 位置 | 内容与生命周期 |
| --- | --- |
| `<workflowsDir>/*.flowx.json` | 可编辑的工作流文件。工作台或 API 保存后立即登记，直接改文件需要重启主机重新扫描 |
| `<dataDir>/flowx.db` | `definitions` 保存版本，`definition_current` 指向当前版本。`run_events` 按 `(run_id, seq)` 存放追加式日志。显示名称、触发开关、应用绑定、项目摘要和 Agent 会话也使用此库 |
| `<dataDir>/blobs/` | 启用 blob 服务后，超出阈值的大字段单独存放。历史详情和恢复可能需要这些文件，目前没有自动回收 |
| `<dataDir>/plugins/`、`plugin-state.json` | 安装副本、停用和移除记录。系统及外部插件源码仍在其配置目录 |
| `<dataDir>/apps.key` | 应用连接的本地密钥，恢复已保存的远端连接需要一并保留 |

[SQLite 层](../packages/sqlite/src/index.ts)按数据目录缓存同步连接，文件数据库采用 WAL。各插件在初始化时创建自己的表和索引。每轮驱动开始时，运行时读取一次日志，记住最后的事件序号。之后每次追加时，[存储插件](../packages/run-store-sqlite/src/index.ts)在一条 SQL 语句里检查序号并写入下一条事件。等待外部调用期间不持有事务。若用户已取消运行，日志序号就会改变，迟到的结果无法覆盖终态。该机制依赖单进程独占数据目录，不支持多副本共享写入。

画布的条件出边显式声明 `fromPort`。每条步骤事件都带有节点 ID、所在循环的轮次和尝试次数。重放时运行时核对节点、输入哈希和图中位置。人工重试只授权指定 `callIndex` 和 `attempt` 的下一次执行。

每次运行固定画布版本，**节点插件代码没有随版本封存**。已完成步骤沿用日志，未完成步骤可能使用更新后的插件。若外部写入的结果未知，运行会中断，需先核实再决定补录或重试。详见[运行与恢复](runtime.md)。

## 浏览器如何同步

[客户端模块服务](../packages/client-modules/src/index.ts)返回 HTML、模块清单和共享库映射。浏览器按依赖加载视图插件，`ui-shell` 提供导航，`ui-workbench` 实现画布。工作流的编辑、执行和历史查询都经过主机接口。左侧列表的右键菜单使用目标行的工作流 ID，打开菜单时保留当前画布和选择。

| 事件流 | 用途 |
| --- | --- |
| `/api/events` | 通知运行变化和节点目录变化。没有历史事件补发，重连后重新查询快照 |
| `/flowx/client-events` | 推送带版本的模块清单，浏览器据此更新变动的视图和依赖方 |
| `/api/agent/events` | 更新 Agent 对话、工具活动和待确认请求 |

## 部署与备份

默认监听 `127.0.0.1:8787`，页面和 API 无需登录。浏览器来源检查不能识别用户身份。Bash、JavaScript 和主机插件拥有宿主权限，工作流文件和运行历史也可能含敏感信息。仅允许可信用户访问。远程使用时在前面部署带身份验证的 HTTPS 反向代理，限制直连端口，并配置 `plugins.flowx-server.publicOrigin`。

备份时先停止主机，保存完整数据目录、工作流目录、配置和另行加载的插件。单独导出画布只包含该工作流的图和基本信息。设置绝对路径 `FLOWX_APP_DATA_DIR` 后，CLI 仅把 `dataDir` 改为相对此目录解析，其他路径仍按配置文件定位。

## 继续阅读

- 扩展系统时先读[内核与插件生命周期](kernel.md)和[插件开发与安装](extensions.md)。
- 排查运行问题时查[工作流执行与恢复](runtime.md)、[HTTP API](api.md)和[画板连线规则](canvas-connections.md)。
- 界面和业务插件分别见[工作台](workbench.md)、[应用连接](apps.md)和 [Agent](agent.md)。
