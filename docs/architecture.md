# flowx 架构

>  2026-12-21


## 1. 需求

### 1.1 场景

一条缺陷修复自动化链路：TAPD / Jira 的缺陷进来 → 经 IM 发给人确认 → 确认后由 agent 修复 → IM 通知结果。流程里可以有单条或批量确认、分支、循环、子流程，也可以插入新的能力（例如 bash、新的看板来源）。

以前每添加一个节点或来源都得改引擎。flowx 将这些能力交给插件，用户在画布上编排流程，平台负责执行、等待和恢复。

### 1.2 需求

- **R1 可插拔平台，无内置业务能力。** 内核只提供插件机制；节点、触发器、存储、HTTP 入口、前端视图都由插件提供。**内核不含任何节点类型**；系统内置节点（`bash`、`flow.if`、`flow.loop`、`flow.foreach`、`delay`、`human.confirm`、`workflow.call`、`agent.*`、`jira.*`）由随发行版提供的独立插件文件夹（`plugins/flowx-node-*` / `plugins/flowx-workflow-call`）注册，并标记 `builtin: true`；它们和第三方节点走同一注册入口。没有任何节点插件时，系统照常启动，只是 `ctx.call('x')` 会明确报未知节点。发行版不包含示例节点插件，也不包含 HTTP / 日志节点。
- **R2 在画布上定义工作流。** 每个工作流对应一个 `*.flowx.json` 文件，保存固定结构的节点和连线。支持条件分支、按次数循环、数组迭代、汇合和回边。执行器按一个游标逐步推进，有执行步数上限。模板只读取输入、节点输出和循环数据。复杂逻辑交给节点插件。
- **R3 持久执行与人工确认。** 流程可以停在“等人工确认”，进程重启后仍然在等；外部提交确认后从停下的地方继续。崩溃可恢复；有取消与人工重试；能记录每一步的输入输出和错误。运行历史直接读同一份 journal，并复用画布视图回放一次 run（默认全览，可按步骤播放）。
- **R4 可插拔前端，不做 SSR，视图插件可热重载。** 宿主只发 HTML 壳和启动清单；浏览器加载客户端插件。界面的每一块都来自 view plugin，第一方节点画布工作台（ui-workbench）也是插件；视图通过 slot 注册，视图插件可用 `ctx.shell.registerPage` 往左侧导航注册页面。仅含 `client` 入口的视图插件在文件变化或热安装时无需重启即可替换；外部主机插件可显式选择热加载生命周期，其他主机插件仍需重启。客户端插件可使用宿主共享的 React 运行时（也可自己打包框架）。左侧导航切换工作流、插件与视图插件页面，插件页面可查看系统 / 外部 / 数据目录插件并从本地文件夹或 Git 仓库安装插件到数据目录。
- **R5 部署不改变架构。** 一个 host 进程 + 一个数据目录就是一套完整部署。放在本机可以套 Tauri 壳作为桌面应用，放在服务器就是通过浏览器访问的网页。两种都是同一个 host、同一套宿主插件、同一份客户端产物；没有单独的服务器版代码，也没有多实例同步。
- **R6 自写内核，整体一个 monorepo。** 学 DSH / Cordis 的 Context、Service、inject、effect/fiber、事件与客户端插件视图等思想，但**不用它们的代码，也不是 DSH bundle**；不采用 DSH 的 profile、preset、client-modules 或其它产品层协议，不做 agent loop / tool / session 那套通用能力。内核、SDK、运行时、客户端内核和首方插件都在同一个 monorepo 中，内核自己写。

### 1.3 非目标

不做 DSH 的替代品，不做通用 agent harness；不做通用 JSON DSL / IR / 编译器 / 任意 DAG 可视化或并行分支；不做 SSR；不做节点契约的 semver 求解、lockfile、兼容矩阵、迁移框架；不承诺 exactly-once 的外部副作用；第一版不做通用 DAG 调度、消息队列、多租户、多副本 / 高可用、插件市场和沙箱隔离。第一版一个 host 进程独占一个数据目录，不做多个 host 共享数据目录，也不做实例间同步。

---

## 2. 名词表

| 名词 | 含义 |
|---|---|
| **内核（kernel）** | 自写的 Cordis 式最小插件内核：Context、Service、inject、effect/fiber、事件、配置。**不含任何工作流语义或节点。** |
| **插件（plugin）** | 用一个标准文件夹表达的扩展：根目录的 `plugin.json` + 入口代码。宿主插件跑在 Node；客户端插件跑在浏览器。 |
| **服务（Service）** | 挂在 context 上的具名能力（如 `ctx.nodes`、`ctx.workflows`）。 |
| **seam** | 可替换能力的接口边界：接口定义 + Provider 实现 + Consumer。 |
| **系统插件** | 首方提供的基础插件（definitions、nodes、runtime、run-store、server、client-modules 等），从配置的 `pluginDirs` 发现。它们仍按插件文件夹格式交付，可禁用、可替换，不属于内核。 |
| **外部插件** | 通过配置的 `externalPluginDirs` 发现的插件（保留原目录，热加载使用独立版本副本），在插件目录/页面中 `source` 为 `external`（显示「外部」）。 |
| **数据目录插件** | 由 `flowx-plugins` 安装到 `<dataDir>/plugins/<name>` 的插件，`source` 为 `installed`（显示「数据目录」）。 |
| **节点 / 节点插件** | 画布上的一种能力，如 `tapd.fetch`，由节点插件通过 `ctx.nodes.register` 注册。 |
| **工作流定义 / definition** | 画布数据，包含稳定 ID、可选标题和说明、节点及连线。触发器由画布入口节点派生。 |
| **artifact / revision** | SQLite 存储的规范 JSON 快照和它的 SHA-256。每个 run 固定引用一个版本。 |
| **run** | 一次执行实例。不是插件、不是 fiber。状态由它的 journal 决定。 |
| **journal** | 某个 run 的 append-only 事件序列；运行状态的唯一真相源。 |
| **callIndex** | 一次运行中从 1 开始的节点调用序号，重放时沿同一张图重新计数。 |
| **attempt** | 同一 callIndex 因中断而重新执行时的尝试次数，从 1 开始。循环再次经过同一节点会产生新的 callIndex。 |
| **wait / 挂起** | 节点执行 `exec.suspend(payload)` 后，run 停在当前 call，等待外部 `resume(waitId, payload)`。 |
| **触发器 / trigger** | 工作流的自动入口声明（`trigger.schedule` 等）。host 侧触发器插件（`flowx-schedule`、`trigger-webhook` 等）把外部事件变成 `ctx.workflows` 的 start / resume 调用；手动执行和子流程调用直接 start，跳过触发器。 |
| **客户端插件 / slot** | 浏览器侧插件；视图通过 `ctx.slots.register(slot, view)` 放进 UI shell 定义的扩展位，或用 `ctx.shell.registerPage` 注册带导航项的页面。 |
| **host / 数据目录** | host 是运行 flowx 的那个 Node 进程；它独占一个数据目录（SQLite 数据库、blob 等）。一个数据目录同一时刻只允许一个 host 进程。 |
| **桌面壳（Tauri）** | 把同一个 host 作为 sidecar、同一个客户端作为 WebView 窗口打包出来的桌面应用。它只是外壳，不是另一套实现。 |

---

## 3. 架构

### 3.1 总览

```
                     浏览器                    Tauri 窗口（WebView）
                       │                               │
                       └───── HTTP JSON / SSE / 静态资源 ──────┐
                                                                │
     ┌──────────────────────────────────────────────────────────▼──┐
     │                   flowx host（一个 Node 进程）               │
     │  自写 kernel：Context · Service · inject · effect · event     │
     │                                                              │
     │  系统插件（首方，普通插件文件夹）：                             │
     │    flowx-definitions       画布校验、登记、revision            │
     │    flowx-nodes             节点类型注册表                      │
     │    flowx-runtime           drive、重放、wait、cancel           │
     │    flowx-run-store-sqlite  journal 存储                       │
     │    flowx-server            HTTP 路由、静态资源、访问检查        │
     │    flowx-client-modules    客户端启动清单与 bundle 路由         │
     │    flowx-api               HTTP JSON/SSE API、画布 graph API    │
     │    flowx-blobs             内容寻址 blob 存储（可选）           │
     │    flowx-triggers          触发器描述注册表                     │
     │    flowx-schedule          trigger.schedule 定时调度            │
     │    flowx-workflow-call     workflow.call 子流程节点             │
     │    flowx-node-js           JavaScript 节点（external）          │
     │    flowx-node-bash         bash 节点（external）                │
     │    flowx-node-flow         flow.if / flow.loop / flow.foreach     │
     │    flowx-node-delay        delay 延迟节点                        │
     │    flowx-node-human        human.confirm 人工确认节点            │
     │                                                              │
     │  功能插件（可选安装）：                                         │
     │    node-tapd、node-im、node-agent、trigger-webhook…             │
     │    ui-shell、ui-workbench（客户端插件，可带宿主插件）            │
     │                                                              │
     │  数据：数据目录里的 SQLite                                      │
     └──────────────────────────────────────────────────────────────┘
```

桌面壳只负责把这个 host 装进 App、提供窗口；它不实现另一套 API，也没有桌面专用业务逻辑。两种外壳的启动方式见 §5。

kernel 的语义：服务由 Provider 注册到 context；Consumer 用 `inject` 依赖服务；服务缺失时插件不启动，服务消失时依赖它的插件卸载、恢复后重新加载；所有注册（节点、路由、slot…）都是当前插件的 effect，`apply` 所在 fiber 卸载即撤销。**插件生命周期只管代码装配；run 是数据，不是插件或 fiber。**

### 3.2 monorepo 与插件文件夹

整个 flowx 是一个 monorepo。代码组织大致：

```
flowx/
  packages/
    kernel/             自写插件内核（Context / Service / inject / effect）
    sdk/                defineNode、图校验与执行、Zod 重导出
    runtime/            definitions、nodes、workflows、journal
    blobs/              内容寻址本地 blob 存储 + flowx-blobs 插件实现
    triggers/           触发器描述注册表
    apps/               应用注册、本机检测、令牌验证、OAuth 回调和连接存储
    app-tapd/           TAPD 个人令牌和可选用户态连接
    app-jira/           Jira 连接
    agent/              Agent 提供者注册、项目关联、聊天、指令、只读摘要和 SSE
    agent-codex/        Codex app-server 的 stdio 适配器
    schedule-trigger/   trigger.schedule 定时调度（flowx-schedule 实现）
    workflow-call/      workflow.call 子流程节点实现
    node-bash/          bash 节点实现（flowx-node-bash）
    node-flow/          flow.if / flow.loop / flow.foreach 实现（flowx-node-flow）
    node-delay/         delay 实现（flowx-node-delay）
    node-js/            JavaScript 脚本节点（flowx-node-js）
    projects/           项目连接插件复用的库，按平台注册接口、缓存和节点定义
    node-tapd/          TAPD 项目和事项节点（flowx-node-tapd）
    node-agent/         工作流发起 Agent 轮次、查询任务会话（flowx-node-agent）
    node-jira/          Jira 事项读写节点（flowx-node-jira）
    node-human/         human.confirm 实现（flowx-node-human）
    client-kernel/      浏览器插件内核 + slots
    server/             HTTP seam + client-modules
    api/                运行时 HTTP JSON / SSE / 画布 graph API
    run-store-sqlite/   SQLite run journal 存储
    ...
  plugins/              首方功能插件（每个是一个标准插件文件夹）
    flowx-schedule/ flowx-workflow-call/ flowx-node-bash/ flowx-node-js/ flowx-node-flow/ flowx-node-delay/ flowx-node-human/ flowx-node-tapd/ flowx-node-jira/ ui-projects/ flowx-node-agent/ trigger-webhook/ ui-shell/ ui-workbench/
  examples/basic/
    workflows/          画布文件（*.flowx.json）
```

系统插件同样按插件文件夹交付（有自己的 `plugin.json`、入口和构建产物），源码在 `packages/` 下；宿主不区分“系统”和“功能”，只按启用的插件名单加载。

因此 `plugins/flowx-*/src/index.ts` 经常只有一行 `export { apply, inject } from '@flowx/...'`：入口行只是把标准插件文件夹和 `packages/` 里的实现连接起来，真正的 `apply`/schema/逻辑在 `packages/*`（例如 `plugins/flowx-runtime` → `packages/runtime`、`plugins/flowx-node-bash` → `packages/node-bash`）。所有节点插件都是薄包装；没有示例节点插件（`examples/basic/` 只剩工作流）。`trigger-webhook`、`ui-shell`、`ui-workbench`、`ui-plugins` 是直接实现在 `plugins/` 下的非节点插件。

**插件就是一个标准文件夹**，不要求是 npm 包，也不要求来自本仓库：

```
my-plugin/
  plugin.json             ← 必需，元数据
  dist/host.js            ← 可选：宿主入口（ESM）
  dist/client.js          ← 可选：浏览器入口（ESM）
  dist/client.modules/    ← 可选：入口用相对路径导入的浏览器 JS 子模块
  ...                     其余文件随意
```

`plugin.json` 的必需字段是 `name`、`version`；`entry`（宿主入口）和 `client`（浏览器入口）**至少有一个**。可选 `description` 等。只有客户端视图的插件不需要硬凑一个宿主入口。`name` 在已启用插件中唯一，重复时启动报错；`version` 是 semver 字符串，只作展示/诊断，没有依赖求解。

```json
{
  "name": "node-tapd",
  "version": "0.1.0",
  "description": "TAPD 节点",
  "entry": "./dist/host.js"
}
```

- 宿主入口导出 `apply(ctx, config)`；需要别的服务时导出 `inject`。客户端入口导出 `apply(clientCtx)`，同样用 `inject` 声明所需客户端服务。插件之间靠 `inject` 声明依赖，不做包管理器式的依赖解析。
- 宿主从配置的插件目录（可多个）扫描插件文件夹，按 `plugin.json` 读入口。启用的插件名单和每插件 config 由宿主配置给出；config 先过插件自己的 schema 再交给 `apply`。
- `flowx-client-modules` 扫描已启用插件的 `client` 入口，生成浏览器启动清单：每个入口带内容 SHA-256 前 16 位的 revision 和 `?rev=` URL，默认每 500 ms 检查一次入口和子模块。变化时通过 `GET /flowx/client-events`（SSE，`hello` / `modules`）推送完整清单。**第一版没有单独的“客户端依赖”“是否立即加载”字段**：启用的客户端插件全部加载，顺序由 `inject` 决定。客户端使用原生 ESM，可通过相对路径导入插件自己的子模块。第三方库由插件自己打包，HTML 壳的 import map 把 `react`、`react-dom`、`react-dom/client`、`react/jsx-runtime`、`react/jsx-dev-runtime` 映射到 `/flowx/vendor/react.js`（同一份 React + React DOM + JSX runtime），所以视图插件可以直接 import React，也可以继续自己打包。客户端入口只通过 `clientCtx` 使用内核能力，不 import 内核内部模块。
- **浏览器子模块**沿用 `plugin.json` 的 `client` 字段。单文件保持原有 URL 和内容哈希。多文件插件在入口旁放置同名的 `<入口主名>.modules/` 目录，例如 `client.js` 导入 `./client.modules/workbench.js`。宿主为每个插件保存当前版本的入口和目录内普通 `.js` 文件快照，跳过符号链接、隐藏项和 `node_modules`。按相对路径排序后，将路径和源码一起计算 revision。入口请求临时重定向到 `/flowx/client/<插件名>/<revision>/<入口文件名>`，浏览器沿用这个版本路径解析所有相对导入。子文件修改、增加或删除都会更新整棵模块树的 URL。请求只查当前启用插件的快照，旧版本、未发布路径和已移除插件返回 404。
- 用户安装的插件位于 `<dataDir>/plugins`，宿主启动时自动扫描（与配置的 `pluginDirs`、`externalPluginDirs` 一起）；系统/外部插件目录不会被安装操作修改。`pluginDirs` 里的插件 `source` 是 `system`；`externalPluginDirs` 里的插件来源是 `external`，不写入安装目录。`flowx-plugins` 提供插件目录与安装 API：先复制本地文件夹、浏览器上传的文件夹（base64 JSON）或 `git clone --depth 1` 到临时目录，校验 `plugin.json`、名称、入口文件存在且位于插件目录内、拒绝与系统或外部插件同名，再替换到 `<dataDir>/plugins/<name>`（`source:installed`）。若插件只有 `client` 入口、当前启用名单允许且 `flowx-client-modules` 可用，则把它 `upsert` 进客户端清单并立即在已打开的页面加载（返回 `restartRequired:false`、`hotReloaded:true`、`plugin.active:true`）。普通主机插件、不在启用名单或缺少客户端模块服务的纯客户端插件返回 `restartRequired:true`，重启 host 后生效（启用名单还需加入插件名）。安装不执行 `npm install` 或构建脚本。
- 插件管理仅对 `external` 和 `installed` 开放。`POST /api/plugins/enabled` 接收 `{ name, enabled }`，按名称将停用名单 `disabled` 和移除记录 `removed` 原子写入 `<dataDir>/plugin-state.json`。宿主在导入入口和收集客户端模块之前过滤这两组名称。系统插件不受该文件影响。`allowed` 表示配置名单允许，`enabled` 表示下次启动时启用，`active` 表示当前加载状态。纯客户端插件通过 `clientModules.upsert/remove` 即时同步，热加载主机插件按下述流程切换，普通主机插件的启停需重启。
- `POST /api/plugins/remove` 接收 `{ name }`。删除安装副本只操作目录清单中确认的安装目录直属子目录。若安装插件仍在 `enabledPlugins` 中，记录其名称，启动时容许该名称缺失，重新安装时清除记录。外部插件移除后仍保留原目录并参与名称冲突检查，从 `removed` 中去掉名称并重启即可恢复。移除时撤下客户端模块，热加载主机插件同步卸载，普通主机插件的代码运行到宿主重启。
- 首方插件也遵守这一格式；`packages/` 里的代码只是它们的源码/构建产物来源，宿主加载时并不关心来自哪个仓库。

#### 主机插件热加载和独立测试

外部插件的专属测试随插件源码存放和运行，Agent 创建或更新插件时也遵守这个目录约定。仓库根目录的 `tests/` 使用测试夹具验证安装、加载和热更新等通用行为，不收录外部插件的业务测试。

`plugin.json` 的可选布尔字段 `hotReload` 仅对 `external`、`installed` 的主机入口生效。系统插件不允许通过管理器替换。热加载插件的 [生命周期接口](../packages/host/src/hot-contract.ts) 只开放 `config`、同步 `effect`、`provide` 及按需注入的 `nodes.register`、`server.route`。资源归当前 Fiber。节点不能声明内置标记，服务不能覆盖核心服务，不能通过热切换触发其他插件的依赖装配。普通插件仍沿用完整 Context。

1. [插件管理器](../packages/plugin-manager/src/index.ts) 串行处理安装、启停、移除、`POST /api/plugins/reload`。并发操作返回 409。新装、覆盖使用暂存文件，重新加载读取现有安装目录或外部目录。启用名单和停用记录仍有效。
2. [版本控制器](../packages/host/src/hot-plugins.ts) 为每次加载创建独立的 `<dataDir>/.plugin-revision-*` 目录，入口和相对导入的子模块都获得新路径。先运行独立测试，再导入。等待期间旧版本继续服务。在最后一次异步操作之后重新检查取消、在途请求、服务依赖和运行状态。runtime 同步检查活动 driver 及全部 run 的状态，只有全部进入终态才允许切换。等待和中断均非终态。不改变 journal、重放或外部副作用的重试规则。
3. 在同一次同步调用中，预读客户端快照，卸载原 Fiber，注册新版本并提交文件或启停状态。完成后才发布客户端清单。通过同一个路由组保留原插件的首次注册顺序，组内按当前版本的注册顺序匹配。新版本注册或提交失败且资源已清理时，尝试用原模块和配置重新注册。如果任一版本清理失败，报告 `PLUGIN_CLEANUP_FAILED`，撤下节点和客户端模块，避免重复初始化。恢复失败报告 `PLUGIN_ROLLBACK_FAILED`。两种情况都会记录 `loadError`，重启前阻止该插件继续热切换。安装替换中如进程在两次目录改名间退出，下次发现插件前从 `.plugin-replacing` 恢复缺失的旧目录。已发布新目录时保留新目录，旧目录移入 `.plugin-recovered-*`。
4. 启动时先装配普通插件，再验证热加载插件。就绪前 `hostLifecycle.ready` 为假，HTTP 返回 503，runtime 拒绝启动、恢复等待和重试请求。待插件注册和 HTTP 监听成功后，宿主在同一同步调用中切换就绪状态、调用 `recover()`，再发送 `flowx/host-ready` 开启定时调度，无需等待全部运行完成。热加载插件的预检或加载失败时，若没有未结束的运行，跳过该插件，目录接口返回 `loadError`，允许修复后重新加载。若有未结束的运行或正式进程清理失败，停止启动。成功替换或停止后删除临时版本目录。Node 的 ESM 模块缓存仍在进程内，频繁重载会增加内存占用。

[独立测试](../packages/host/src/plugin-check.ts) 不启动第二个 host。`flowx plugin check <目录>` 校验清单和主机入口语法。安装和更新会检查待发布副本的客户端模块树。[客户端检查器](../packages/client-modules/src/check.ts) 在一次性子进程中使用 Node 的 `SourceTextModule` 解析和链接已发布的 JS 文件，与浏览器共用模块清单和共享库映射，确认入口导出 `apply`，不求值。动态导入及浏览器行为仍需在页面验证。`flowx plugin test <目录>` 还会在临时目录启动一次性 [测试内核](../packages/host/src/probe-child.ts)，提供真实节点注册表和模拟路由，检查导入、同步注册和清理。指定 `--node` 时使用 `--input` 的 JSON 执行一次，与 runtime 共用 `validateNodeValue` 和 `prepareSuspension`，校验转换后的输入和输出、挂起数据及响应 schema。子进程默认限时 10 秒，结果通过独立管道传递，最大 64 KiB。超时、取消、异常退出或缺少结果都视为失败。测试和预检不提供沙箱，不执行浏览器视图，不保证插件没有任意副作用。只有可信代码可以进入正式进程，文件、网络和其他外部副作用无法由 Fiber 回滚。

### 3.3 插件内核

自写内核只提供：

- **Context**：插件共享的容器与作用域。
- **Service**：具名能力挂在 context 上。
- **inject**：插件声明所需服务；服务缺失则 pending，服务消失则插件卸载、恢复后重新 apply。
- **Fiber / effect**：`apply` 的运行生命周期；所有注册都通过 effect 归属当前 fiber，卸载时自动清理（节点、路由、slot、监听）。
- **事件**：例如每次 run 日志追加时触发 `flowx/run-event`；插件也可以发自己的具名事件。
- **配置**：插件 config 先由 schema 校验，再交给 `apply(ctx, config)`。

不实现 DSH 的 profile、bundle patch / `cordis.patch.yml`、agent preset、tool/prompt/skills、session、`dsh.client` 清单、`__DSH_BOOT__`、Remote/RPC 生成等产品层，也不引入任何 Cordis 实现库的代码。插件组装就是“启用插件文件夹名单 + 每插件 config”。

### 3.4 服务边界（seams）

| ctx 键 | 职责 | 默认首方提供者 |
|---|---|---|
| `ctx.nodes` | 节点类型注册表：`register(definition)`（effect）/ `get(name)` / `list()` | `flowx-nodes` |
| `ctx.definitions` | 校验并登记画布，保存快照，按 id 和 revision 读取，列出当前版本 | `flowx-definitions` |
| `ctx.workflows` | 提供 `start(definitionId, input)`、`resume(waitId, payload)`、`cancel(runId, reason?)`、`retry(runId)`、`get`、`list`、`listSummaries`、`listWaits`、`getWait`，语义见 §4 | `flowx-runtime` |
| `ctx.runStore` | journal：条件追加、读、列出 | `flowx-run-store-sqlite`（第一版唯一首方实现） |
| `ctx.server` | HTTP seam：其它 host 插件注册 JSON/SSE 路由和静态前缀；业务路由前的访问检查钩子 | `flowx-server` |
| `ctx.apps`（可选） | 注册应用连接插件，向可信 host 插件提供有效授权 | `flowx-apps` |
| `projects:jira`、`projects:tapd` | 各自提供项目清单、事项同步、本地查询和详情读取 | 对应的 `flowx-app-jira` 或 `flowx-app-tapd` |
| `ctx.tapd`（可选） | 按项目和类别在线读取、流转、评论和指派事项 | `flowx-app-tapd` |
| `ctx.jira`（可选） | 使用 Apps 中的 Jira 授权执行站点内的事项查询、读取及修改 | `flowx-app-jira` |
| `ctx.agents`（可选） | 注册聊天提供者，统一管理本地项目、对话与在途请求 | `flowx-agent` |
| `ctx.clientModules` | 收集客户端入口，生成带 revision 的启动清单，提供 bundle / vendor 路由、`/flowx/client-events` SSE、动态 `upsert/remove/refresh` | `flowx-client-modules` |
| `ctx.blobs`（可选） | 大 payload 的外部存储引用 | 数据目录 |
| `ctx.triggers`（可选） | 触发器描述、配置的注册表；简单 trigger 也可直接 inject `workflows` | `flowx-triggers` |
| 客户端 `ctx.slots` | 视图注册到 UI 扩展位 | client-kernel |
| 客户端 `ctx.shell` | UI shell 导航与页面注册：`activeView()`、`navigate(id)`、`registerPage({ id, label, icon, order, sidebar }, view)` | `ui-shell` |

原则：seam 只给“需要可替换或需要多方扩展”的边界；节点插件可以直接 inject 自己的依赖（如 `im`、`http`），不必把一切抽象成服务。不是每个 seam 都需要第二个实现。

- **`ctx.blobs`（可选）**：`BlobStore` 有 `put(data) -> { id, size }`（sha256 内容寻址、相同内容只写一次）、`get(id)`、`getText(id)`、`has(id)`。`flowx-blobs` 把文件放在 `<dataDir>/blobs`。runtime 在有 `ctx.blobs` 时把事件 data 里每个**顶层** payload 字段（序列化后大于 `blobThreshold`，默认 32 KiB）写成 blob，事件里留 `{ "$flowxBlob": id, "$flowxBlobBytes": n }`；read/fold/API 返回前还原。这个对象形状是保留 marker。没有 blobs 服务时不做外置；有 marker 但服务不可用时明确报 `BLOB_STORE_UNAVAILABLE` / `BLOB_UNAVAILABLE`。
- **`ctx.triggers`**：`TriggerDescriptor` 的注册表（`register` 是 effect、`get` / `list`），只保存 name / title / description / 所属插件 / 非敏感配置描述。简单触发器不必用它：`trigger-webhook` 直接 inject `server` + `workflows`，为配置里的每个 hook 注册一条 public POST 路由（可带 `secret` / `secretEnv`），调用 `workflows.start` 或 `resume`，并在 triggers 服务存在时登记描述。
- **`ctx.server` 路由**通过 `route(method, path, handler, options?)` 注册，支持 `:param` 与尾部 `*`。`static(prefix, directory)` 按 GET 前缀提供静态文件，设置 MIME 类型，支持 `index.html`，拒绝越出根目录的路径。每个请求带 `response` 和 `signal`（`AbortSignal`），可用 `openSse(request)` 建立事件流。
- **插件访问检查**通过 `ctx.server.addAccessCheck` 注册，随插件卸载撤销。默认没有检查，页面、API、静态资源和 SSE 均可直接访问。有检查时，普通路由至少要通过一项检查。`RouteOptions.public` 供自行校验请求的 Webhook 和 OAuth 回调使用。

`ctx.workflows` 里所有会推进状态的方法只做三件事：在 per-run 串行区里校验状态、追加事件、唤醒该 run 的 driver，然后立即返回。**它们不等待 run 到终态**；要观察结果就用 `get`、`flowx/run-event` 或 HTTP 查询。

#### Apps 应用连接

`flowx-apps` 是独立的 host + client 插件。host 注入 `server`，提供 `ctx.apps` 和应用 API。浏览器入口通过 `shell.registerPage` 添加 Apps 导航，左栏使用 `GET /api/apps` 元数据显示全部应用、已连接和各分类的数量，右侧搜索当前范围内的应用。尚未连接的应用计入全部应用及所属分类。存在过期、未通过检测或读取失败的连接时，左栏显示「需要处理」及其数量。应用名、图标、权限范围和服务商协议归各连接插件所有。

新增连接插件只需提供标准插件文件夹，声明 `inject = ['apps']`，在 `apply` 中调用 `ctx.apps.register(connector)`。按 [Connector 接口](../packages/apps/src/index.ts) 提供唯一 ID、展示信息以及连接方式。本机工具声明 `local` 检测函数，远端应用声明 `token` 和 `oauth` 中的至少一种。注册跟随调用方 fiber，卸载时移除列表项，保留已有绑定。远端应用示例见 [TAPD](../packages/app-tapd/src/index.ts) 和 [Jira](../packages/app-jira/src/index.ts)。

**连接与业务能力的边界** 由 Apps 负责注册、绑定、检测、刷新和解绑。连接插件可声明 `view` 与 `workspaces` 挂载自己的页面。Apps 通过客户端服务 `apps.view.<view>` 查找渲染器。未声明页面的应用只显示连接管理。凭据被替换或移除时，在同一个事务内调用插件的 `onReset` 清理绑定相关数据。

Jira 和 TAPD 额外注入 `server`，分别用 [registerProjects](../packages/projects/src/index.ts) 注册自己的 `projects:<id>` 服务和具体 HTTP 路由。它们共用目录实现、SQLite 表结构及 `ui-projects` 浏览视图。普通连接插件无需依赖项目库、提供事项接口或注册工作流节点。两组节点分别由两个独立的节点插件注册，卸载其中一个不会影响另一个。

**站点与项目浏览** 由连接插件的 `workspaces(grant)` 和 `ProjectConnector.issues` 提供。Apps 在分类下为每个已连接站点渲染一行，站点 ID 与应用 ID 共同识别该入口。Jira 通过 accessible-resources 读取站点名，通过该站点的 myself 接口获取显示名。浏览器仅拿到站点和账户展示信息，未取得新权限的旧连接可继续浏览并提示重新授权。

- 节点输入 schema 用 `appOptions` 声明连接插件、依赖字段和远端搜索能力。工作台按需请求 `POST /api/apps/:id/options`，由对应的连接插件检查授权并调用 `ProjectConnector.options`。连接插件返回 `{ items: [{ value, label, description? }], next? }`。Jira 按站点列出项目，按项目分页读取事项，核实事项后查询流转和可指派用户。切换上级字段会丢弃旧请求结果，清除依赖的静态选项，保留变量。执行值存入 config，显示名称存入节点的 `fieldLabels`，后者不参与模板解析和节点调用。
- 浏览器经 `POST /api/apps/:id/catalog` 从本机读取项目或事项，`mode` 支持 `local`（默认，仅查询）、`sync`（主动同步）和 `full`（完整核对）。请求返回分页摘要、筛选后的总数、类型、同步时间、进行中标志和分项警告。搜索、筛选和翻页都在 SQLite 执行。打开页面、翻页和搜索不触发同步。只有同步进行中才轮询本地进度，结束后停止。同一连接、站点、项目的并发同步共享任务，增量同步期间请求完整同步会提示稍后重试。
- `/api/apps/:id/projects`、`/issues` 和 `/issue` 仍可在线查询。各端点校验来源和 `X-Flowx-Apps`。host 核对站点、项目和事项的归属，异步读取后再次检查连接。查看详情时刷新已有摘要。Agent 引用和 Jira 工作流仍走实时接口，流转前核实可用动作。写入操作不隐式触发列表同步。

**项目和事项归一化** 由连接插件实现。项目目录按 `ProjectConnector.streams` 分别调用 `issues`，没有声明时按单一来源同步。各来源须按最后修改时间降序分页。保留各项目的状态名称，工作流按源系统的规则判断合法流转。

| 展示字段 | Jira | TAPD |
| --- | --- | --- |
| 站点和项目 | 授权站点、项目键和名称 | 个人令牌用当前昵称查询[参与项目](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/user_participant_projects.html)，OAuth 限授权工作区 |
| 编号和类型 | 事项键、issuetype.name | [需求](https://open.tapd.cn/document/api-doc/API文档/api_reference/story/get_stories.html)、[任务](https://open.tapd.cn/document/api-doc/API文档/api_reference/task/get_tasks.html)、[缺陷](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/get_bugs.html) 分别用 story、task、bug 和原始 ID 区分 |
| 标题和处理人 | summary、assignee.displayName | 需求和任务用 name、owner，缺陷用 title、current_owner |
| 状态 | status.name | 需求和缺陷按[工作流映射](https://open.tapd.cn/document/api-doc/API文档/api_reference/workflow/get_workflow_status_map.html)解析，任务按内置状态解析，未知值保留原文 |
| 最后修改 | updated | modified |

**本地同步** 使用同一数据目录的 `flowx.db`。表 `app_catalog` 按连接所有者、站点、项目、来源和原始编号保存明文摘要和搜索文本。描述和凭据不进入此表。`app_catalog_sync` 分来源记录检查、成功同步、完整核对时间、最后修改时间和警告。替换或断开连接在同一事务内清空对应缓存，取消旧任务的写入资格。卸载连接插件时停止同步并保留缓存。

- 项目清单每次重新枚举，仅写入差异并清理移除项目的事项。用户手动或通过工作流首次同步项目事项时遍历全部记录，每页请求 100 条，逐页提交。[Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v2/api-group-issue-search/) 使用固定项目的 JQL 和 nextPageToken，Data Center 使用 startAt。TAPD 使用项目编号和页号。
- 后续从最新一页开始，读到比上次成功同步的最新修改时间早 5 分钟的记录后停止。重叠窗口用于处理同一时间戳和[搜索索引延迟](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/)。没有可用时间戳时重新全量读取。首次同步后，只有显式请求完整同步且完整遍历成功才清理未再出现的事项。同步仅由用户或工作流发起。
- 网络失败保留已有数据和原同步进度。上游明确拒绝读取时清除对应范围的缓存，TAPD 单一类型受限不影响其他类型。列表只反映最近一次同步的状态。

**本机应用** 自行管理登录。用户点击连接或重新检测时，Apps 校验请求后调用 `connector.local()`，成功返回 `{ ok: true }`，不创建授权窗口、回调监听器或凭据。列表读取不启动本机进程。注册方还可以用 `ctx.apps.checkLocal(connector, check, signal)` 复用实际调用时的检测结果。Apps 只接受已注册的同一连接器实例。首次调用可直接检测，取消调用不标记检测失败。断开或卸载后，迟到的检测结果失效。

`flowx-apps` 通过 `@flowx/sqlite` 管理 `app_local_connections`，按注册插件名和应用 ID 只保存启用或主动断开的标记。主动断开后阻止新的调用，直到用户重新连接成功。断开不会退出本机应用。最近一次检测失败的状态 `unverified` 只在当前 host 内保留。本机连接不创建密钥文件，`ctx.apps.connection(id)` 不返回本机登录信息。

连接器声明 `view` 和 `localDetails()` 后，已连接的本机应用在分类下显示独立入口，也可以从列表点击「详情」。客户端通过 `apps.view.<view>` 注册渲染器。列表只提供入口元数据。打开或刷新详情时，`POST /api/apps/:id/details` 校验来源和 `X-Flowx-Apps`，仅为已连接的应用调用该方法。断开、重新连接、验证失败或卸载后丢弃在途结果。响应禁止缓存，详情不进入 Apps 连接表或工作流 journal。

**OAuth 网页授权** 是 Jira 的默认连接方式。TAPD 默认使用个人令牌，`allowOAuth: true` 可额外开启 OAuth，`allowToken: false` 可切换为仅 OAuth。连接插件声明 `oauth.callbackPort`（TAPD 为 18781，Jira 为 18782）、`authorize`、`exchange` 和可选的 `refresh`。连接插件配置可以覆盖端口。用户点击连接直接打开服务商授权弹窗。

- 发布方通过 [bundle:apps](../scripts/bundle-apps.ts) 将 OAuth 应用凭据放入私有 `flowx-apps` 插件目录。host 入口相对自身读取 `oauth-clients.json`。设置 `useBundledClients: false` 后跳过该文件，测试 host 默认使用此选项。Apps 按注册方插件名、应用 ID 和可选的签发实例精确匹配，匹配失败时兼容连接插件声明的环境变量对。新增应用沿用同一分发结构。用户界面没有应用密钥的读写入口，客户端模块只发布浏览器入口和其专用模块目录。分发文件包含明文密钥，发行包和宿主机均须可信。未分发有效凭据且没有其他连接方式时显示「暂不可用」。
- `POST /api/apps/:id/connect` 通过访问检查后，Apps 在回环地址启动[临时 HTTP 监听器](../packages/apps/src/callback.ts)，只接受目标端口和路径上的 GET 请求。监听成功后才生成授权地址。端口冲突返回 409，不自动改用其他端口。插件未声明独立端口、端口与主服务相同或显式配置 `publicOrigin` 时，通过主服务接收回调。代理部署使用固定 HTTPS 源，不从请求头推断跳转目标。
- 每个应用只保留最新的一次尝试，有效期 10 分钟。`GET /api/apps/:id/callback` 检查一次性 state 和仅限回调路径的 HttpOnly、SameSite=Lax 随机 cookie。收到有效回调后立即停止监听，再用原回调地址交换授权码。成功后才替换旧绑定。超时、取消、解绑、重新发起、插件卸载均释放端口并阻止旧请求写回。
- 页面在点击时同步打开空白窗口并断开 `opener`。弹窗模式下，host 生成与 OAuth state 独立的随机 `ticket`，只返回给发起页。主页面凭该值轮询 `POST /api/apps/:id/authorization`，可取消匹配的尝试。host 仅在内存保存每个应用最近一次结果。有效回调页自动关闭，主页面按 host 的结果刷新连接列表。浏览器拦截弹窗时走当前页跳转，回调页带结果标志返回 Apps。
- Jira Cloud 申请 `read:jira-work`、`read:jira-user`、`write:jira-work` 和 `offline_access`，Data Center 申请 `WRITE`。可写站点随授权加密持久化。旧 OAuth 授权缺少可写站点记录时拒绝写入。
- Jira 未设置 `baseUrl` 时使用 Atlassian Cloud 的 3LO 和站点列表。配置了可信 HTTPS `baseUrl` 时，Data Center 插件逻辑在该实例上完成授权、凭据刷新和项目读取。持久化的授权记录包含签发实例与原回调地址，切换实例后旧授权不会发往新实例。Jira 刷新请求按应用合并，TAPD OAuth 到期需重新授权。

**令牌连接** 在 TAPD 默认开启，个人令牌为默认表单的唯一字段。`allowToken: true` 在 TAPD 额外显示兼容的 API 用户名字段，在 Jira 启用令牌绑定和检测。已保存的令牌可继续读取。插件通过 [TokenMethod](../packages/apps/src/token.ts) 声明附加字段、提示、获取令牌的链接和 `verify`。Apps 渲染通用表单，添加只写的令牌输入框。客户端 POST 到 `/api/apps/:id/bind`，host 只读取声明的字段，验证成功后才覆盖绑定。账号留空时用 Bearer，否则用 Basic。TAPD 检查当前账户，兼容旧 API 用户已绑定项目的验证。Jira 向用户指定的 HTTPS 服务请求 `/rest/api/2/myself`。验证请求禁止跟随重定向，错误信息不转发上游响应。

令牌方式的 `POST /api/apps/:id/probe` 只使用保存的令牌和原目标地址，不接受地址覆盖。失败时保留原绑定，当前 host 在列表中标记 `unverified`，重新检测成功后清除。列表读取不触发令牌检测，连接状态表示最近的验证结果。

**远端凭据持久化** 使用 `app_connections` 表，按插件名和应用 ID 保留一份绑定。凭据和连接参数使用 AES-256-GCM 加密，首次保存时创建权限为 0600 的 `<dataDir>/apps.key`。加密仅保护单独泄露的数据库。列表只返回展示信息，凭据不进 journal。可信 host 插件通过 `await ctx.apps.connection(id)` 读取连接。令牌绑定包含 `method: 'token'`、`accessToken` 与 `fields`。断开此类连接会删除记录并作废在途验证、回调与刷新写入。

#### Agent 聊天与项目绑定

[`flowx-agent`](../packages/agent/src/index.ts) 注入 `server`，提供 `ctx.agents` 和 `/api/agent` 路由。写请求需要 `X-Flowx-Agent: 1`。页面通过 `shell.registerPage` 注册，使用共享 React 渲染。页面可声明 `iconPath` 指定导航图标的 SVG 路径，声明 `sidebar: true` 时视图会收到 `{ sidebar, closeSidebar }`。Agent 将项目和最近聊天挂到此容器，离开时卸载。

聊天提供者是独立的 host 插件。声明 `inject = ['agents']`，在 `apply` 中调用 `ctx.agents.register(provider)`。实现 [AgentProvider](../packages/agent/src/provider.ts) 的模式列表、`models()` 和 `run(input, sink)`。适配器负责自身协议、进程、模型选项和权限策略，可通过 `sink.session` 记录提供者自己的续聊标识，也可声明 `history: 'messages'` 从 Flowx 恢复消息。用 `sink.item` 按 ID 更新消息或工具详情，`sink.ask` 等待确认，监听 `sink.signal` 响应取消。注册随提供者的 fiber 撤销。Agent 服务本身不注册节点。手动聊天与工作流共享会话和审批生命周期。

**会话存储和插件边界** 由 `flowx-agent` 的 [store](../packages/agent/src/store.ts) 通过 `@flowx/sqlite` 管理当前数据目录的 `agent_*` 表。浏览器和工作流提交 Flowx 会话 ID。服务核对项目、提供者和注册插件名后，才为声明 `history: 'messages'` 的提供者构造 `Prompt.history`，忽略外部传入的历史和原生线程标识。服务按时间顺序恢复该会话最近 32 个已完成轮次的用户原文和助手消息，总计最多 64,000 个 UTF-16 代码单元，优先保留最近的完整轮次。只有最新一轮本身超长时才截断。历史图片、工具活动、审批和未完成的轮次不参与恢复。已完成轮次决定此类会话能否复用。

工作流节点经 `ctx.agents` 调用服务。Codex 适配器通过 `Prompt` 和 `TurnSink` 交换数据，host 不向它注入数据目录或数据库连接。插件共用一个受信任的 host 进程，这些接口划分数据职责，不限制系统账号的文件访问权限。

[`flowx-agent-codex`](../packages/agent-codex/src/index.ts) 在有 Apps 服务时，通过依赖 `apps` 的子插件注册本机应用 ChatGPT-Codex。提供者的注册只依赖 `agents`，节点的注册不依赖 Apps 或 Codex 的可用性。未加载 Apps 时，提供者独立检测。连接检测和实际调用都按需启动 `codex app-server --stdio`，沿用本机登录和配置，通过逐行 JSON-RPC 完成 `initialize` 和 `initialized`，以 `account/read` 和 `model/list` 检测访问。单独连接检测到此结束，失败时显示原因。

[Codex 详情](../packages/agent-codex/src/subscription.ts) 使用实际启动的可执行文件路径和初始化时的版本号。`account/read` 提供登录方式、账号和订阅信息。仅对 ChatGPT 登录，详情请求额外读取 `account/rateLimits/read` 和 `account/usage/read`。优先使用 Codex 对应的额度组，兼容单组响应。页面按真实窗口长度展示剩余比例，按本地时区显示重置时间。每日用量只展示最近一个有记录的日期和 Token 数量。插件只返回展示所需字段，排除账号 ID、重置凭证明细和原始服务错误。用量缺失不改变连接状态，也不影响聊天或工作流。

手动聊天和工作流每轮使用独立进程，以 `thread/start` 请求临时线程。适配器核对 `ephemeral: true`、无持久化路径、目录、模型、权限和审批策略。续聊先用 `thread/inject_items` 按角色注入历史，再用 `turn/start` 发送当前输入。无法确认临时线程或恢复历史时终止发送。适配器不列举、保存或恢复 Codex 原生线程 ID，旧版已在 Codex 中产生的记录保持原样。

默认使用工作区写入、按需审批和用户审核，可切换为只读或 Codex 自动审核。页面确认「完全访问」后，适配器使用 `danger-full-access` 与 `never`，并核对返回的权限和审批策略。权限模式、模型和推理强度随消息保存在当前对话中。模型面板按 `model/list` 返回的可用档位解释滑杆位置。连续位置只在拖动时保留，发送给适配器的 `effort` 始终取模型支持的档位。适配器把命令、文件变更、权限请求和提问转换成页面交互，未知反向请求返回不支持。停止操作核对本轮 ID 后发送 `turn/interrupt`。轮次结束、连接断开或插件卸载时回收子进程。

项目、会话、轮次分别存入同一数据目录的 `agent_projects`、`agent_chats`、`agent_turns` 表。项目用规范化目录去重，会话固定所属项目、提供者 ID 和注册插件名。每个会话只允许一个在途轮次，按消息 ID 合并增量后落库。浏览器通过 `GET /api/agent/events` 接收 `turn` 和 `refresh`，重连时重新读元数据和对话快照。每个审批请求只接受一次回复。重启后将遗留的运行轮次标记为已中断，等待用户主动续聊。归档保留历史，移除目录只隐藏该项目。

在**消息流**中，Codex 适配器把 `commandActions` 中的读取、列目录和搜索转换为 `Item.action`，保留原始命令、退出码和最近 32,000 个代码单元的输出。完成事件缺少汇总输出时沿用流式增量。页面只在展示命令活动时简化 shell 包装，审批卡展示原始请求。助手消息携带可选的 `phase`，最终回复前的工具和过程消息可以折叠回看。

运行中按连续的 `activity` 分组，消息或计划分隔各组。组默认收起，使用首项 ID 保持展开状态。当前工具摘要显示扫光，工具结束时按类型汇总数量。轮次仍在运行且没有当前工具时，页面显示「正在思考」或「正在回复」。待审批和提问优先显示等待状态。状态提示由页面根据快照和 SSE 更新推导，不写入对话记录。系统开启减少动态效果时保留静态文字。

提供者通过 `Approval.session` 给出匹配键和**审批范围**说明。浏览器只收到 `sessionHint` 和请求内容，向 `/api/agent/chats/:id/reply` 发送请求 ID、`accept` 和可选的 `scope`。省略范围按 `once` 处理。服务拒绝未提供的范围，提问不能申请会话授权。Codex 命令的协议回复受 `availableDecisions` 限制。选择「允许这次对话」时，原生支持会话批准的命令和文件编辑使用 `acceptForSession`。普通命令只提供 `accept` 时，由 Flowx 记住精确匹配键，每次匹配仍只向 Codex 回复 `accept`。额外权限用 `turn` 或 `session`，拒绝时不授予权限。适配器不提交持久化的命令或网络策略修订。

临时线程只存活一轮。host 在内存中按 Flowx 对话保存用户明确批准的会话匹配键，后续请求仍须支持会话授权并匹配请求类型、环境、工作目录、授权根目录、网络目标、原始命令和权限内容。文件编辑授权覆盖相同授权范围内的后续文件。模式变更、归档、移除项目、提供者卸载和 host 重启会清除授权。匹配键不写入 SQLite，也不注入历史消息。

[工作流 Agent 节点](../packages/node-agent/src/index.ts) 通过 `ctx.agents.call` 和 `ctx.agents.sessions` 接入。节点选择器通过 Agent API 获取本地项目、可用提供者、模型和权限，以及当前项目中可续聊的空闲会话。工作流指定 Flowx 会话 ID 时再次检查项目、提供者和注册插件身份，拒绝无可用上下文的会话和需额外确认的权限模式。轮次有审批请求时运行保持 running，在 Agent 页应答。工作流取消或关闭会触发该轮次的 AbortSignal。调用为 external，完成后重放复用 journal 输出，未完成即崩溃只能人工重试。

任务键是工作流自定义的关联标识。每个工作流轮次在创建会话和轮次的同一事务内写入 `agent_workflow_turns`，保存轮次 ID、run ID、callIndex 和可选任务键。没有独立的任务状态机，也不依赖任何事项服务。一个键可关联多个会话，一个会话可在不同轮次关联多个键。按本地项目、提供者、插件和任务键筛选，排除归档及未建立上下文就结束的会话，按该键最近使用顺序去重。手动聊天不改变关联顺序。按键复用在单 host 内同步完成查找和占用，已占用就报错。显式新建始终创建新会话。

Agent 枚举当前内核的 `projects:<id>` 服务，按需调用 [ProjectService](../packages/projects/src/index.ts) 的 `projects`、`project`、`issue`。连接插件负责校验读取期间的授权。每个本地项目按来源保存站点、项目键和名称。Jira 目的站点取自原授权，TAPD 用户态限制在授权的工作区。工作项须匹配请求的项目和编号。模型输入包含项目来源和键，引用的工作项先插入可编辑草稿。Apps 凭据不写入聊天表或传给适配器。

##### 运行时 MCP 和插件指引

[`flowx-agent` 的上下文模块](../packages/agent/src/context.ts) 在调用提供者之前解析消息开头的完整指令。浏览器从 `GET /api/agent` 的 `commands` 获取名称和提示。`/创建插件` 只给本轮附上插件清单、接口、生命周期和验证指引，沿用所选项目和审批模式。宿主根据实际 `dataDir` 提供外部插件源码目录 `<dataDir>/plugin-dev/<name>` 和安装目录 `<dataDir>/plugins/<name>`。前者默认不参与插件发现，创建指令不自动安装，也不依赖仓库源码。指定应用数据目录时，Agent 首次初始化以 `<dataDir>/plugin-dev` 为项目目录，避免在分发包中写入。已有项目保持不变。flowx 聊天表的用户消息保留原始指令。提供者自己的线程可能保留展开后的内容。

[管理工具](../packages/agent/src/management.ts) 只提供给手动对话。每个工具用 `action` 分派，按当前模式生成枚举，并在执行前再次检查操作和字段。只读模式仅允许查询、校验。工作流发起的调用只保留下面的摘要工具。手动查询覆盖当前 host，图和调试详情可能包含敏感数据。改变工作流和运行状态、测试或发布插件均通过 `sink.ask` 单次确认，不复用会话授权。

- `flowx_workflow` 通过[共用的编辑逻辑](../packages/runtime/src/editor.ts) 提供节点目录、画布校验和保存。按 ID 或指定 revision 读图。新建拒绝同名覆盖，更新、删除、切换触发器要求当前 revision。更新图时使用完整的 nodes 和 edges，省略图时保留原图。审批后复核版本、展示标题、触发设置及需停止的运行 ID。保存成功才取消在途运行。新建含自动触发的图或首次加入自动触发节点时，在版本事务内关闭自动触发。
- `flowx_run` 通过 `recentRuns` 按需列出最近的运行 ID。只有显式调试才返回指定运行的详情。`inspect` 折叠该次 journal，按调用倒序分页，传 `callIndex` 可逐次查看步骤事件和截断的输入输出。记录的 revision 可交给 `flowx_workflow` 的 `get` 查原图。启动使用手动触发，取消、答复等待和中断重试均复用 runtime 的条件写。审批后已启动的运行独立于对话。两个管理工具各限每轮 32 次串行操作，单次返回最多 128 KiB。
- `flowx_plugins` 通过 `pluginDev` 合并列表、静态检查、独立测试、安装和更新。管理器按来源筛出 external 和 installed，拒绝系统插件名。已安装插件从 `plugin-dev/<name>` 发布，配置的外部插件使用登记的源码目录。普通对话只维护现有插件，`/创建插件` 允许检查、测试并安装新的同名开发目录。审批前暂存源码，获批后使用该副本。每轮最多 16 次串行操作，单次返回上限 8 KiB。连接断开、轮次结束或取消会中止待审批或预检的操作。

运行时工具由 [flowx 运行时 MCP 服务](../packages/agent/src/mcp.ts) 按需提供。适配器通过 `supportsMcp: true` 声明支持 Streamable HTTP。只要有可用的工具，host 就会在当前轮次启动仅监听 `127.0.0.1` 临时端口的服务，通过 `Prompt.mcp` 提供名称、URL、认证头和展示名。每轮使用独立的随机凭据，校验 Host 并拒绝浏览器跨域请求。单次请求体上限 256 KiB。取消、结束、适配器报错和插件卸载都会关闭监听及连接。

Codex 适配器在 `thread/start` 的 `config` 中传入 `mcp_servers.flowx_runtime`，不写入用户配置。模型可以通过 MCP 的 `tools/list` 发现工具并按需发起 `tools/call`。浏览器通过工具活动看到查询名称。其他提供者也可复用这个 MCP 接口。当前首方适配器为 Codex，ACP 尚未接入。

| 只读 MCP 工具 | 数据来源与范围 |
| --- | --- |
| `flowx_workflows` | `definitions.catalog` 对当前版本计数。默认只返回总数，传入 `query` 可按 ID 或展示标题搜索。`limit` 控制附带的 ID、标题和自动触发开关，最多 5 条。 |
| `flowx_run_history` | `runStore.recentRuns` 使用 SQLite 启动时间和工作流索引，可按 `definitionId` 过滤，按创建时间倒序取最近 1 到 50 次，默认 20 次。单 driver 和终态不可变保证可用每次执行的末事件类型判断状态。host 计算状态分布、时间窗口和成功平均耗时，只附上最近 3 条的工作流 ID、状态和时间。 |

两项服务都可选。缺少对应接口时省略该工具。查询覆盖当前 host，每轮最多尝试 4 次，单次摘要最多 4 KiB，累计最多 8 KiB。摘要查询路径不调用全量列表，不读取完整 journal 或还原 blob。未查询时不向模型提供运行数据。MCP 限额不改变提供者已有的工作区权限。

### 3.5 节点契约

```ts
// 独立 plugin 文件夹：node-im-confirm/
// plugin.json: { name: "node-im-confirm", version: "0.1.0", entry: "./dist/host.js" }
import { defineNode, z } from '@flowx/sdk'

export const inject = ['im']          // 节点插件自己依赖的 Cordis 服务
export const input = z.object({ channel: z.string(), bug: BugSchema })
export const output = z.boolean()

export function apply(ctx) {
  ctx.nodes.register(defineNode({
    name: 'im.confirm',
    title: '发 IM 并等待确认',
    effect: 'external',
    input,
    output,
    async execute(input, exec) {
      await ctx.im.sendConfirm(input.channel, input.bug)
      exec.suspend({ question: '确认修复这个缺陷？', bug: input.bug })
    },
  }))
}
```

- 字段：`name`、`title`/`description`（属性面板/画布上的短说明）、`help`（可选的长说明）、`input`/`output`（运行时 schema）、`effect`、`execute(input, exec)`，以及可选的 `builtin?: boolean`（随发行版内置的系统节点为 `true`）。`execute` 的参数类型由 `input` 的 schema 推导；`execute` 的返回值类型由 `output` 的 schema 推导。
- `exec`：`runId`、`callIndex`、`attempt`、`signal`（AbortSignal）、`idempotencyKey`（同一 call 的所有 attempt 不变）、`suspend(payload)`。
- `exec.suspend(payload)` 的类型是 `never`：它记录 `step/waiting` 并结束本次驱动，控制流不会回到节点里 `suspend` 之后的代码。节点不得捕获这个内部控制流信号。**resume 时不会继续执行节点的 `execute`**；提交的 payload 直接作为这次 `ctx.call` 的输出（§4.5）。
- `effect` 取值：
  - `pure`：无副作用、确定性（读取/计算）；崩溃后自动重试。
  - `idempotent`：有副作用但同 `idempotencyKey` 重做安全；崩溃后自动重试。
  - `external`：副作用不可安全重做（发 IM、改状态、执行命令）；崩溃后 **不自动重试**，run 进入 `interrupted`，等人 `retry`。
- `step/started` 会记下当次 `effect` 的快照。崩溃恢复时只有快照和当前节点定义都允许自动重试才自动重做；节点缺失或任一方是 `external` 都进入 `interrupted`（§4.6）。
- 注册是 effect：插件卸载节点类型消失；已有 run 走到它时明确得到 `NODE_NOT_FOUND`。同名注册报错。`NodesRegistry` 在注册时记录调用方插件名（注册 fiber 的 `name`）和 `builtin` 标记；`ctx.nodes.entries()` 返回 `{ definition, plugin, builtin }`，`/api/nodes` 把 `builtin` / `plugin` / `description` / `help` 一起返回给节点视图。第三方节点不设置 `builtin`，所以显示 `[plugin] 插件名`；系统节点显示 `[built-in] 插件名`。属性面板不内联长说明，统一收进标题旁的 `?` 弹出层；短 `description` 仍用于节点面板和节点卡片。
- 节点插件可以通过宿主服务完成实际工作，如调用 IM SDK、HTTP 或子进程。节点输入、返回值和 `suspend` 的 payload 必须是 JSON。
- **内核和基础服务插件不注册任何节点。** 系统节点由 `plugins/flowx-node-*` / `flowx-workflow-call` 独立插件文件夹提供并标记 `builtin: true`，和第三方节点走同一注册入口；发行版中不再有示例节点插件。

### 3.6 Schema 与节点类型

- **运行时 schema 用 Zod，作为唯一来源。** 节点作者写 `input = z.object({...})`、`output = z.boolean()`；同一个 schema 既做运行时校验，也用 `z.infer<typeof input>` 得到 TS 类型，不维护两份定义。SDK 直接重导出 Zod，节点插件不需要自己选库。Zod 是 SDK / 节点边界的依赖，内核本身不依赖它。
- 运行时在每次节点调用时校验输入和输出。属性面板从节点 schema 获取字段信息，等待应答使用挂起时保存的输出 schema 快照。

### 3.7 工作流定义契约

工作流目录中的每个 `*.flowx.json` 文件描述一张画布。下面的流程等待一秒后返回 `{ "durationMs": 1000 }`。

```json
{
  "id": "pause",
  "title": "稍等一秒",
  "graph": {
    "nodes": [{ "id": "wait", "type": "delay", "config": { "durationMs": 1000 } }],
    "edges": []
  }
}
```

- `id` 唯一且稳定，`title` 和 `description` 为可选文本。`graph` 只描述画布节点和连线。触发器从入口节点提取，文件不含执行函数、独立触发器列表或工作流脚本。
- `runWorkflowGraph` 接收运行输入和 runtime 提供的节点调用函数。每次等待上一步的结果写入 journal 后再推进。流程以最后一个结果作为输出。节点输入和输出遵守各自的 schema，工作流输入和输出必须是 JSON。
- 手动执行、定时执行和子流程调用从同一个入口步骤开始，跳过 `trigger.*` 节点。外部操作仅在节点中完成。重放时从固定版本的入口出发，已完成调用直接复用日志结果。
- 工作台从连线反查上游步骤，结合输出 JSON Schema 的 description、最近运行的字段和脚本声明的输出说明生成变量选择列表。以首元素展示数组路径，迭代体可选当前元素。选择器只提供编辑提示。分支是否执行和变量是否存在由实际路径决定。
- 节点声明 `graphContext: true` 时，解释器保留字面配置，并通过第四个调用参数传入独立的作用域快照。runtime 将快照放在 `exec.graphContext`，按 `canonicalJson({ input: rawInput, context })` 计算 inputHash。`step/started` 记录 `graphContext: true` 和步骤配置，重放时从已记录的步骤结果重建上下文，避免重复保存整份快照。普通节点的模板与哈希规则保持不变。
- 模板提供受限的 `{{path}}` 占位符插值（只读 `input`、`prev`、已完成节点 id 的输出，以及循环内的 `loop.index` / `loop.item` / `loop.results`），不支持函数调用、运算或任意表达式；整串占位符保留原类型，嵌在字符串里则转成字符串/JSON。模板只读取对象自有属性（`hasOwnProperty`），`{{constructor}}` / `{{__proto__.x}}` 等原型链路径按缺失路径报 `GRAPH_TEMPLATE_ERROR`；节点 id 不允许 `input` / `prev` / `loop` 或 `Object.prototype` 上的名字。
- **图形工作流**：`parseWorkflowCanvas`、`defineGraphWorkflow` 和 `analyzeWorkflowGraph` 共用图校验。保存时拒绝非法节点、端口及连线。后两者还要求图可运行，否则抛出 `INVALID_GRAPH`；`triggers` 从 `trigger.*` 节点的 `id/type/config` 派生（`type` 去掉 `trigger.` 前缀）。运行时有 trigger 出边时，所有 trigger 边必须指向同一个第一个步骤节点；没有 trigger 出边时，唯一没有步骤入边的节点是入口。`flow.if` 的 `fromPort` 只能是 `true`/`false`（省略按 `true`），`flow.loop` / `flow.foreach` 必须有一条 `body` 边、`done` 边至多一条，普通节点最多一条出边；允许多入边汇合与回边，但每个步骤节点都必须从入口可达。运行时解释器维护一个当前节点游标：普通节点解析 `node.config` 的模板后 `ctx.call(node.type, resolvedInput, graph)`；`flow.if` 是普通步骤（插件返回 `{ result: boolean }`），解释器按结果选 `true`/`false` 出边；`flow.loop` 由解释器特殊处理：首次进入时解析 `count`（数字或 `{{...}}` 变量，解析后必须是非负整数，默认 1），重复 `body` 路径 count 次；`flow.foreach` 解析 `items`（JSON 数组或 `{{...}}` 变量）后对每个元素执行一次 `body` 路径。每次 body 路径回到本节点算一轮，结束时把 `{ results, count }` 写到节点 id 和 `prev`，再走 `done` 边；`flow.loop` / `flow.foreach` 本身不写 step 事件。`flow.loop` 不再接受 `items`、`flow.foreach` 不再接受 `count`（分别报 `GRAPH_CONFIG_ERROR`，提示改用另一个节点）。没有对应分支边时工作流以当前结果结束。模板路径缺失 → run 失败 `GRAPH_TEMPLATE_ERROR`（不写 step 事件）；`maxIterations` 超限 → `GRAPH_CONFIG_ERROR`；不含 `flow.loop` / `flow.foreach` 的普通回边由 `GRAPH_STEP_LIMIT`（100000 次节点执行）兜底。图中挂起/恢复、blob、journal 重放全部复用正常 runtime 语义。
- `revision` 为整个画布文件内容经过 `canonicalJson` 规范化后的 SHA-256。SQLite 以 `artifact` 字段保存这份 JSON，读取时用相同的图规则校验。节点插件按宿主配置加载，不打包到快照中。

### 3.8 系统内置节点与控制流

系统节点由随发行版提供的独立插件实现（实现放 `packages/`，`plugins/flowx-*` 只是标准包装），注册时标记 `builtin: true`，和第三方节点走同一个 `ctx.nodes.register` 入口。每个系统节点有简短的 `description` 和可选的 `help`；属性面板只用统一的 `?` 帮助图标承载长说明，不内联大段文本：

| 节点 | 插件 | 语义与边界 |
|---|---|---|
| `js` | `flowx-node-js` | 独立 Worker 执行异步 JavaScript 函数体。通过 `ctx` 读取上下文，返回 JSON 对象，下游按节点 ID 读取字段。可选 `outputs` 记录返回路径的说明。超时或取消会终止 Worker。无沙箱，使用 host 权限，effect=`external`。 |
| `bash` | `flowx-node-bash` | 以 `bash -lc <command>` 启动子进程（`cwd`/`env`/`timeoutMs` 可配），返回 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`。非零退出是数据、不抛错；超时 `BASH_TIMEOUT`、中止 `ABORTED`、输出超 2MB `BASH_OUTPUT_LIMIT`。effect=`external`（有任意副作用，崩溃后人工 retry）。**无沙箱**，以 host 权限运行。 |
| `flow.if` | `flowx-node-flow` | 普通步骤节点，输入 `{ left?, operator?, right? }`，输出 `{ result: boolean }`。operator 支持 `truthy/falsy/eq/ne/gt/gte/lt/lte/contains`；数值字符串会按数值比较，对象按递归结构比较；没有任意表达式，复杂判断用 `bash` 或节点插件。 |
| `flow.loop` | `flowx-node-flow` | **按次数循环**的图形解释器控制节点（不写 step 事件）。只接受 `count`：可填数字或 `{{node.path}}` 变量模板（解析后为非负整数，默认 1）；`body` 路径回到本节点算一轮，`done` 走结束；body 内可用 `loop.index` / `loop.results`，结束后 `{{loopId.count}}` / `{{loopId.results}}` 可用。`maxIterations` 默认 1000（上限 100000），超限报 `GRAPH_CONFIG_ERROR`。不接受 `items`（会提示改用 `flow.foreach`）。 |
| `flow.foreach` | `flowx-node-flow` | **按数组迭代**的图形解释器控制节点（不写 step 事件）。只接受 `items`：可填 JSON 数组或 `{{node.path}}` 变量模板；对数组每个元素执行一次 `body` 路径，最后走 `done`。body 内可用 `loop.index` / `loop.item` / `loop.results`，结束后 `{{loopId.count}}` / `{{loopId.results}}` 可用；`maxIterations` 默认 1000（上限 100000）。不接受 `count`。 |
| `delay` | `flowx-node-delay` | 输入与输出均为 `{ durationMs }`，取值为 0 到 2147483647 的整数。effect=`idempotent`。运行保持 `running`，异步定时器响应 `exec.signal`。恢复时按当前 callIndex 的首次 `step/started` 时间戳扣除已过时间，到期立即继续。已完成的调用重放时复用输出。 |
| `jira.syncProjects`、`jira.syncIssues`、`jira.projects`、`jira.issues` | `flowx-node-jira` | 使用 `projects:jira` 同步或分页查询本地列表。同步完成后才返回，部分失败返回警告，全部失败则报错。effect=`idempotent`。 |
| `tapd.syncProjects`、`tapd.syncIssues`、`tapd.projects`、`tapd.issues` | `flowx-node-tapd` | 使用 `projects:tapd` 同步和查询。按需求、任务、缺陷分别记录进度。effect=`idempotent`。 |
| `tapd.list`、`tapd.get` | `flowx-node-tapd` | 在线分页和单项读取。按项目、类别、编号校验归属。使用[流转规则](https://open.tapd.cn/document/api-doc/API文档/api_reference/workflow/get_workflow_all_transitions.html)筛选需求和缺陷的目标状态，任务按任务状态表处理。effect=`idempotent`。 |
| `tapd.transition`、`tapd.comment`、`tapd.assign` | `flowx-node-tapd` | 通过 `ctx.tapd` 校验当前授权、事项和目标状态或[项目成员](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/get_workspace_users.html)，按类型更新[需求](https://open.tapd.cn/document/api-doc/API文档/api_reference/story/update_story.html)、[任务](https://open.tapd.cn/document/api-doc/API文档/api_reference/task/update_task.html)、[缺陷](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/update_bug.html)或[添加评论](https://open.tapd.cn/document/api-doc/API文档/api_reference/comment/add_comment.html)。effect=`external`，中断后仅人工重试。 |
| `agent.call` | `flowx-node-agent` | 以 new、resume 或 reuse 策略启动轮次并等待结果，返回本地会话 ID、轮次 ID、是否复用及回复。effect=`external`。 |
| `agent.sessions` | `flowx-node-agent` | 查询任务键最近关联的 50 条会话及占用状态，effect=`idempotent`。 |
| `jira.list`、`jira.get` | `flowx-node-jira` | 依赖 `nodes` 和 `jira`。分页读取事项或获取单项详情及可用流转。effect=`idempotent`。 |
| `jira.transition`、`jira.comment`、`jira.assign` | `flowx-node-jira` | 通过 `ctx.jira` 写入，effect=`external`。写入前核对事项键和连接，流转匹配当前允许的唯一操作。中断后只可人工重试。应用凭据不进入节点输入、输出或 journal。 |
| `human.confirm` | `flowx-node-human` | 输入 `{ question }`，调用 `exec.suspend({ question })` 挂起并等待外部 resume 提交 boolean，输出 boolean；effect=`external`。用于人工审批/确认后续流程。 |
| `workflow.call` | `flowx-workflow-call` | 见 §4.7：同步调用子工作流、确定性子 run id、崩溃重挂、父取消传播、跳过子流程触发器。 |

`examples/basic/` 包含示例画布 `chengdu-weather`。定时器每 30 分钟触发一次，经 `delay` 等待 10 秒后用 `bash` 调用 `curl` 访问 `wttr.in`。结构化 HTTP 和 JSON 处理可由独立节点插件提供。

---

## 4. 流程

### 4.1 启动与装配

`loadHostConfig(configPath, appDataDir?)` 从配置文件所在目录解析相对路径，`dataDir` 默认为 `data`。分发启动器可传入绝对路径 `appDataDir`，CLI 从 `FLOWX_APP_DATA_DIR` 读取该参数。指定后，只有 `dataDir` 改为相对该目录解析，拒绝绝对路径、家目录展开和向上越界。系统插件、外部插件和工作流目录仍相对配置文件解析。所有持久化服务共用解析后的 `dataDir`。

1. 宿主读配置：数据目录、监听地址、插件目录、启用的插件名字、每插件 config、workflow 目录等；确保 `<dataDir>/plugins` 存在并把它加入插件发现目录。
2. 扫描插件文件夹的 `plugin.json`，校验 `name` / `version` / `entry` 或 `client`；对启用的宿主插件动态 import 入口，拿到 `apply(ctx, config)` 与 `inject`。`flowx-plugins` 的 config 会带上系统插件目录、外部插件目录、数据目录插件目录、启用名单和本次实际加载的插件名单。
3. 自写 kernel 依次加载：解析 `inject`；Provider 注册服务，Consumer 的服务就绪后执行 `apply`。系统插件（definitions、nodes、runtime、runStore、server、clientModules 等）与功能插件（节点、触发器、UI）走的是同一套加载过程。
4. 服务就绪后，`flowx-definitions` 读取工作流目录下的画布文件，校验后登记进 DB，然后发出 `flowx/definitions-changed`；`flowx-client-modules` 扫出各插件的客户端入口，生成浏览器启动清单；需要 definition 的插件（如 `flowx-schedule`）在 apply 时扫描当前定义并订阅 `flowx/definitions-changed`。**所有插件 apply 完成后**，host 才调用 `ctx.workflows.recover()` 扫描非终态 run 并按 §4.6 恢复（节点插件可能排在 `flowx-runtime` 之后，提前恢复会把还打开的步骤误判为 `NODE_NOT_FOUND`）。
5. 未安装节点插件时仍能读取工作流。执行到缺少的节点时，runtime 记录 `NODE_NOT_FOUND`。

### 4.2 定义的注册

1. `flowx-definitions` 只扫描 `workflowsDir` 下的 `*.flowx.json` 文件。逐个解析并校验画布，同一目录中 ID 重复的文件都不登记。一个文件出错不影响其他有效文件。
2. 保存原始文件的 `sourceHash` 和规范化内容的 `revision`。同一内容对应同一版本，修改内容生成新版本。SQLite 的 `definition_current` 保存当前指针，旧快照用于重放和运行历史。
3. `PUT /api/workflows/:id/graph` 调用 `SqliteDefinitions.saveGraph`。先校验节点、已有连线和 JSON，允许尚未连完的图，再写回原路径，新建时使用 `<workflowsDir>/<id>.flowx.json`。若登记失败则恢复之前的文件。成功后发出 `flowx/definitions-changed`，调度插件随之重排定时器。
4. `POST /api/workflows/:id/clone` 调用 `SqliteDefinitions.cloneGraph`，用当前显示名称加「（副本）」命名，重名时追加序号。副本使用新的 `workflow-<UUID>`，保留说明及整张图，复用保存流程的校验、文件写入和版本登记。含非手动触发节点时，在登记事务里同时关闭副本的自动触发。源工作流的运行记录和按 ID 配置的外部入口仍归原 ID。
5. `GET /api/workflows/:id/export` 返回单个 `*.flowx.json` 附件。使用当前记录的 `id`、可选的 `title`（含显示名称覆盖）和 `description`、已登记版本的 `graph`。文件不包含路径、版本、派生触发器、开关、执行历史或外部依赖。节点配置原样保留，包括脚本和子工作流 ID。
6. `POST /api/workflows/import` 将请求体直接交给 `SqliteDefinitions.importGraph`。用 SDK 的 `parseWorkflowCanvas` 校验完整文件，允许未完成的图。通过后复用克隆的写入流程，始终生成新的 `workflow-<UUID>`，不使用上传文件名或原 ID 作为路径。名称取文件标题或原 ID，重名时加「（导入）」「（导入 2）」等后缀。含非手动触发节点时在登记事务中关闭自动触发。返回 `{ ok, workflow }`，包含新工作流的编辑视图。
7. `DELETE /api/workflows/:id` 调用 `SqliteDefinitions.deleteGraph`。按登记路径删除画布文件，并在 SQLite 事务中清除 `definition_current`、`workflow_titles` 和 `disabled_workflow_triggers` 中该 ID 的记录。若文件在工作流目录以外或内容与登记的 `sourceHash` 不符，返回 409。保留 `definitions` 中的版本与 journal，已有运行仍可按固定版本恢复、继续和回放。后续按已删除的 ID 启动、克隆或再次删除均返回 404。
8. 只有画布文件对应的数据快照可列出、读取和执行。旧的可执行产物不参与查询，已有 journal 保留。缺少固定版本时只展示运行记录，不用当前图代替。

### 4.3 Run 的状态与 journal

每个 run 只有一份 append-only journal（有 `seq` 在 run 内单调递增）。runtime 是唯一写入者，节点插件不能直接写 journal。事件：

| type | 关键字段 |
|---|---|
| `run/created` | definitionId, revision, input, trigger? |
| `step/started` | callIndex, node, effect, input, inputHash, attempt, graph?, graphContext? |
| `step/completed` | callIndex, node, attempt, inputHash, output, graph? |
| `step/failed` | callIndex, node, attempt, inputHash, error, graph? |
| `step/waiting` | callIndex, node, attempt, inputHash, waitId, payload, responseSchema, graph? |
| `wait/resolved` | waitId, payload |
| `run/completed` | output |
| `run/failed` | error |
| `run/cancelled` | reason? |
| `run/interrupted` | callIndex, error |
| `run/retried` | callIndex |

`error` 是可序列化的 `{ name, code, message }`；`output`、`payload` 是 JSON。同一个 callIndex 可以有多条不同 attempt 的 `step/started`；fold 时取该 callIndex 在 journal 里的最后一条 step 事件（属于最大 attempt）为准。大 payload 以 blob marker 存在时，read 路径负责在 fold 前还原（§3.4）。

`graph` 是图形解释器通过 `ctx.call(name, input, graph)` 传入的定位元数据，包含 `{ nodeId, loops?: [{ nodeId, kind: 'loop' | 'foreach', index, total }] }`（`loops` 从外到内）。runtime 把它写入该调用的所有 step 事件。它不参与 `inputHash` 和重放比对，只供运行历史把步骤映射回画布节点和循环轮次。`flow.loop` / `flow.foreach` 本身仍不写 step 事件，历史里的循环状态由循环体步骤的 `loops` 帧还原。旧 run 可以没有该字段。

**状态（由 journal fold 得出，按以下顺序判断）：**

1. 有 `run/completed` → `completed`；有 `run/failed` → `failed`；有 `run/cancelled` → `cancelled`。三者是终态，一旦写入不再接受任何追加。
2. 最近一条 `run/*` 事件（不计 `step/*`、`wait/*`）是 `run/interrupted` → `interrupted`。
3. 最新 step 记录是 `step/waiting`，且它的 waitId 没有 `wait/resolved` → `waiting`。
4. 其余 → `running`（包括刚 created、有打开的 step、wait 已 resolve 等待继续）。

| 从 | 条件 / 事件 | 到 |
|---|---|---|
| running | 图走到终点，输出为合法 JSON | completed |
| running | 节点或图执行失败，或输出不合法 | failed |
| running | 节点 `suspend` → `step/waiting` | waiting |
| waiting | `resume` 合法 → `wait/resolved` | running（等 drive 继续） |
| running | `cancel` | cancelled（立即终态，晚到的 step 结果丢弃） |
| waiting | `cancel` | cancelled（wait 永久失效） |
| running | 崩溃后恢复，打开的是 `external` step | interrupted（等人 retry） |
| interrupted | `retry` → `run/retried` | running |
| interrupted | `cancel` | cancelled |
| running | 崩溃后恢复，打开的是可自动重试的 step（§4.6） | running（自动 attempt+1） |

**写入不变量（实现必须保证）：**

- **每 run 一个 driver。** `start`、`resume`、`retry`、启动恢复只做“在 per-run 串行区里校验状态并追加事件，然后调用 `ensureDrive(runId)`”，由 driver 统一执行图。runtime 为每个 run 至多跑一个 driver loop；重复唤醒只会让现有 driver 再 fold 一次，不会有两个 driver。第一版一个 host 独占数据目录，进程内 single-flight 就够。
- **每次追加都是条件写。** 在一个 per-run 事务里重读当前状态（以及需要时的 callIndex / attempt），只有仍然匹配才 append。driver `await node.execute` 期间不持有事务或 journal 锁，所以 `cancel` 可以在节点执行中追加 `run/cancelled`；节点晚到的结果因状态不再匹配而被丢弃。所有入口（start / resume / cancel / retry / recovery）走同一套串行校验，并发的两次 resume 只有一次能成功。
- **终态不可变。** 终态事件写入后，driver 与请求入口都拒绝再追加；fold 以最先写入的终态为准。
- **一个 run 同时至多一个未结算的 `ctx.call`、至多一个未 resolve 的 wait。**

### 4.4 驱动、重放与并发

driver 把 journal 折叠成状态，从运行固定版本的画布入口重新执行 `runWorkflowGraph`。每轮驱动将调用序号从 1 开始计数。

每次图执行器调用 `ctx.call(nodeName, input, graph)` 时，driver 按以下顺序处理。

1. 领取下一个 `callIndex`。
2. 查 journal 里这个 callIndex 的最新记录（最大 attempt）：
   - `completed` → 直接返回记录的 output，**不调用节点**；
   - `failed` → 复用已记录的错误，终止执行。
   - `waiting` 且已 `wait/resolved` → 返回 resolve 的 payload 作为输出，并补记 `step/completed`；
   - `waiting` 未 resolve → 停止本次 drive，run 保持 waiting；
   - `started` 无结果 → 走崩溃恢复（§4.6）；
   - 没有记录 → 真正调用节点（第 3 步）。
3. 真正调用：先对 input 做规范 JSON 序列化算 `inputHash`；`ctx.nodes.get(name)`（没有 → 追加 `step/failed`，code `NODE_NOT_FOUND`；节点类型缺失时没有 started）；按 schema 校验 input（不过 → `step/failed`，`SCHEMA_VALIDATION`）；追加 `step/started`（含 effect 快照 / inputHash / attempt / 可选的 graph 定位）；`await node.execute(input, exec)`；校验 output 并追加 `step/completed`，或追加 `step/failed` 并终止运行；`exec.suspend(payload)` 则追加 `step/waiting` 并结束本次 drive。若节点返回时 run 已被 cancel 或状态已变，结果丢弃，不追加。
4. 重放比对：每个已有 callIndex 的最新 step 记录的 `node` 名、`inputHash` 要和现在这次调用一致，不一致 → `DETERMINISM_VIOLATION`。图执行结束或报错之前，必须已经历过日志里已有的全部 callIndex；否则同样按 `DETERMINISM_VIOLATION` 失败（追加 `run/failed`，不追加 `run/completed`），防止重放时跳过已有的节点调用。

图执行完成且输出是合法 JSON 时追加 `run/completed {output}`。执行出错时追加 `run/failed`。已完成的调用在重放时直接复用日志结果。挂起、恢复和崩溃重试共用同一个驱动循环。

图执行器等待每个调用结束才执行下一步。driver 同时检查在途调用，重叠调用或图结束时存在未结算调用会导致 `CONCURRENT_CALL`。

### 4.5 挂起与恢复（人工确认）

1. 节点在 `execute` 里 `exec.suspend(payload)`：追加 `step/waiting {callIndex, node, attempt, waitId, payload, responseSchema}`，run → waiting，结束驱动。`payload` 是给外界看的内容（问题、卡片、待确认缺陷），必须是 JSON。`responseSchema` 是节点 output Zod schema 的 JSON Schema 快照，供等待视图渲染/校验应答；等待视图也能从 `listWaits` / `getWait` 拿到它。
2. `exec.suspend` 用内部控制流信号实现：调用后不返回（类型 `never`），节点不能捕获它。**resume 时不会继续执行节点的 `execute`**；外部提交的 payload 直接作为这次 `ctx.call` 的输出。要么第一次执行时就“发送并 suspend”，要么把“发送”和“等待”拆成两个节点调用。
3. 外部（UI 的等待插件、IM 回调 trigger 插件等）调用 `ctx.workflows.resume(waitId, payload)`：在 per-run 串行区里确认 wait 存在、未 resolve、run 仍 waiting，按 `responseSchema` 校验 payload；通过则追加 `wait/resolved {waitId, payload}`，fold 后状态变 running，唤醒 driver 后立即返回（不等待 run 跑完）。校验不过或 wait 不合法 → 报错，不写事件。
4. 重放到那个 callIndex 时，`ctx.call` 直接返回该 payload 作为输出，补记 `step/completed`，沿出边继续执行。若在 `wait/resolved` 之后、drive 之前崩溃，恢复流程照常从日志继续。
5. `waitId` 一次性、绑定 `(runId, callIndex)`，第一版不过期；cancel 之后失效。重复 resolve、已 cancel、不属于 waiting 状态的 wait 都拒绝。并发 resume 只有第一个能追加成功。
6. 等待的 resolve 不要求节点插件还在：校验用的是 wait 里的 `responseSchema` 快照；之后的调用若需要节点而插件已卸载，才得到 `NODE_NOT_FOUND`。

### 4.6 崩溃恢复与人工重试

进程重启后，runtime 读所有非终态 run 并 `ensureDrive`：

- `waiting` 未 resolve 的不动；已 resolve 的按 running 重放。
- `running` 的重新 drive：已完成调用直接复用日志。遇到**打开状态的 `step/started`（该 attempt 有 started 无落点）**：
  - 若这个 callIndex 有尚未用掉的 `retry` 授权（`run/retried` 之后还没有写出新的 `step/started`）：直接 `attempt+1` 重新执行同一 callIndex，不考察 effect 快照；授权被新的 `step/started` 用掉。
  - 没有授权时：若节点类型此时不存在（无法执行，错误 `NODE_NOT_FOUND`），或 `step/started` 里记的 `effect` 快照与当前节点定义的 effect 只要有一个是 `external`，就追加 `run/interrupted {callIndex, error}` 停下，等人 `retry(runId)`。
  - 两者都是 `pure` / `idempotent` 时，`attempt+1`，重新执行同一 callIndex（相同 node、相同 input，相同 idempotencyKey）。新 attempt 的 `step/started` 记当前节点定义的 effect。
- 创建后驱动从未发生的 running run（进程在 create 之后挂了），照常从头 drive。
- `interrupted` 不自动重试。`retry(runId)` 仅在该状态合法（否则 `INVALID_STATE`）：要求节点类型存在，追加 `run/retried`，唤醒 drive，用**原来的 definition revision** 再执行那个 call 的下一次 attempt。completed 的调用照常复用。`retry` 不换 revision；要使用新的画布版本就 `start` 一个新 run。
- `interrupted` 可以 `cancel`。`failed` / `completed` / `cancelled` 是终态，不可 retry；失败后要再跑就新起 run。

**没有自动的整 run 重跑**。`attempt` 只针对「同一 call 因中断而重试」；下一轮循环调用同一节点会使用新的 callIndex。没有 exactly-once：外部动作可能已发生但日志未落盘；external 节点应使用 `idempotencyKey` 让外部系统去重，人工 retry 前也自行判断。

### 4.7 触发器、子流程、取消

- **定时触发编辑**默认使用「面板选择」，也可切换到「Cron 表达式」。两个标签共用 `trigger.schedule.config.cron`，时区和输入独立保存。面板生成 5 段规则，固定间隔只列出能整除一小时的分钟数或整除一天的小时数。每天、周一至周五、每周多选和每月指定日期（含 `L` 月末）按配置时区执行。面板可回显对应的 5 段规则和秒为 0 的等价 6 段规则，其他表达式保留原文，用户选择新频率后才替换。
- **触发器声明**由 `trigger.schedule`、`trigger.manual` 等画布节点派生。`definition.triggers` 保留每个触发器的 id 和配置，类型去掉 `trigger.` 前缀。这些节点只声明入口，不参与步骤执行。
- **触发器的启动者是 host 插件**。`flowx-schedule` 扫描 definitions 的 `trigger.schedule`，用 Croner 按 `config.cron`（5 段或 6 段，支持 `timezone`）建立任务。到点调用 `ctx.workflows.start(definitionId, config.input ?? null, { trigger: { type:'schedule', definitionId, triggerId } })`。启动以及保存、克隆、导入、删除工作流后都会发出 `flowx/definitions-changed`。调度插件先停止旧定时器再重建任务，保留仍存在的任务的在途记录。`trigger-webhook` 为 host 配置的每个 hook 注册一条 public POST 路由，把请求转成 `start` / `resume`。`trigger-webhook` 和 `flowx-schedule` 都是可选的独立插件。
- **自动触发开关**由 `PUT /api/workflows/:id/triggers` 接收 `{ enabled: boolean }`。SQLite 表 `disabled_workflow_triggers` 仅记录关闭的工作流 ID。含非手动触发节点的克隆副本和导入工作流默认关闭，其余默认开启。开关独立于定义版本，修改时不改写画布文件，不重排定时器。定时器每次触发先检查开关，保留已有的在途记录。运行时在写入 journal 之前拒绝已关闭工作流的新自动启动请求（`INVALID_STATE`）。触发器插件调用 `start` 需提供 `trigger` 元数据。省略该参数的直接调用、`manual`、`workflow` 和已有运行的恢复不受影响。Webhook 的 start 入口关闭时返回 409，resume 仍可用。
- **手动执行和子流程调用跳过触发器**：UI 的“手动运行”和 `POST /api/runs` 直接走 `ctx.workflows.start(..., { trigger: { type:'manual', source:'http' } })`，不会调用任何触发器插件，也不会执行画布里的 `trigger.*` 节点。`workflow.call` 节点同样直接 `start` 子工作流，记录 `trigger: { type:'workflow', parentRunId, parentCallIndex, node:'workflow.call', definitionId }`；子工作流自己声明的 schedule/webhook 触发器不会被激活。正常自动运行则是由触发器插件带着自己的 `trigger` 元数据调用 `start`。
- `run/created.trigger` 记录来源；`RunView.trigger` 原样暴露（run 快照列表/详情/UI 都能看到本次是 manual、schedule、webhook 还是 workflow 调用）。
- **`workflow.call` 子流程节点**（`flowx-workflow-call` 插件，node 类型 `workflow.call`）：输入 `{ definitionId, input? }`，同步等待并返回 `{ runId, status:'completed', output }`。子 run id 由父 run 的 `idempotencyKey`（`<runId>:<callIndex>`）sha256 派生为 `sub-<hash>`，因此节点 effect 是 `idempotent`：父 run 崩溃恢复自动重试同一 callIndex 时，节点先找到并复用已存在的子 run，不会重复创建。子 run `failed` → 父节点抛 `SUBFLOW_FAILED`；子 run `cancelled` → `SUBFLOW_CANCELLED`；`interrupted` → `SUBFLOW_INTERRUPTED`。父 run 被取消时节点会取消还在等待/运行的子 run。子 run 等待人工确认时父 run 保持 `running`（占用该在途 call），等待子 run 被 `resume` 后继续。`StartOptions.runId` 为这种确定性 id 提供入口，已存在同 id 的 run 时 `start` 报 `RUN_ALREADY_EXISTS`。
- 触发器只把外部事件变成 start / resume；重复的外部事件可能起多个 run，去重是 trigger 自己的职责（用它自己的存储或节点记外部事件 id）。`flowx-schedule` 另外跟踪每个 schedule trigger 的 in-flight run：它启动的 run 还在 `running` 或 `waiting` 时，后续 tick 会跳过（不堆叠定时运行）；run 进入终态（`completed` / `failed` / `cancelled` / `interrupted`）后才允许下一个 tick 启动新 run。手动运行和子流程调用不受这个 in-flight 限制，也不会被 schedule 视为在途。
- **取消** `cancel(runId, reason?)`：running / waiting / interrupted 可取消，追加 `run/cancelled` 并向当前节点 `signal.abort()`；终态之后取消是 no-op。run 立即进入终态，正在执行的节点晚到的完成/失败/挂起记录全部丢弃。协作式取消，不撤销已发生的外部副作用；等待中的 run 被取消后 wait 永久失效。
- **并发**：第一版只有一个在途 call（§3.7、§4.4）。需要并行就在一个节点插件内部并发，一次 call 返回全部结算结果；不引入 run 内多 call 并发。父子多个 run 仍各自拥有独立 driver，所以父 run 等待子 run 时子 run 可以正常执行、等待和恢复。

### 4.8 客户端启动与视图

1. 宿主启动后，`flowx-client-modules` 收集已启用插件的 `client` 入口，生成启动清单（插件 name、带 `?rev=` 的入口 URL、revision）和 SSE 地址 `/flowx/client-events`。客户端依赖就是模块导出的 `inject` 声明的服务，没有单独的依赖/预加载字段。
2. `GET /` 返回**固定 HTML 壳**（挂载点 + script 标签 + import map + `window.__FLOWX_BOOT__ = {...清单...}`），不渲染任何业务内容——没有 SSR，也没有 hydration。import map 把 `react` / `react-dom` / `react-dom/client` / JSX runtime 映射到 `/flowx/vendor/react.js`（同一份 React 实例）。同一张表把 `@flowx/client-modules/dropdown` 映射到 `/flowx/vendor/dropdown.js`。工作台、项目浏览和 Agent 表单共用这个单选组件，样式由 `ui-shell` 提供。组件将选项列表挂到当前对话框或页面，焦点保留在触发按钮上。确认新值时按钮发出冒泡的 `change` 事件，取消选择时不提交。
3. 浏览器（或 Tauri 的 WebView，加载同一地址）加载 client kernel（插件加载、service/inject、effect、slots、事件、按 revision 热重载），再加载清单里的客户端插件 module，随后订阅 `/flowx/client-events`。
4. 各客户端插件 `apply(clientCtx)`：向 slots 注册视图；需要数据时 fetch host 的 JSON API（runtime 等 host 插件提供 run 快照、waits、resume 等接口）。`ctx.slots.register(slot, view)` 是 effect：注册归属当前插件 fiber，卸载时撤销；slot 名和 props 契约由定义它的 UI shell 拥有，注册不存在的 slot 会报错。视图函数可返回 DOM Node、字符串、数组或 `{ node, dispose }`，切换页面或插件卸载时会调用 `dispose`（React root 用它在卸载时 `unmount()`）。第一方 `ui-workbench` 是深色节点画布编辑器：从 `GET /api/workflows` 读 `graph`，从 `GET /api/nodes` 读节点/触发器元数据（含 `builtin`、`plugin` 来源，`description`、`help`）和配置 schema；节点面板、节点卡片、属性面板都显示 `[built-in]`/`[plugin]` 与插件名；节点卡片按输出端口渲染（普通节点一个，`flow.if` 是/否，`flow.loop` / `flow.foreach` 循环体/完成），支持拖动节点和合并连线。所有交互遵守[画板连线规则](canvas-connections.md)。空闲出口旁常显「＋」。悬停连线或其出口时，「＋」显示在曲线中点，随节点位置和画板变换同步更新。点击「＋」和从出口拖到空白处松手共用步骤选择器。空闲出口追加步骤，已连接出口插入步骤并接回原下游，取消不改草稿。插入条件时两路均接回原下游，循环和迭代通过完成出口接回，循环体仍需配置。多个触发器的共同首步骤保持一致。节点列表和设置面板按需打开，关闭后画板恢复全宽。每个出口至多一条线，同一入口可以汇入多条线。编辑时独立节点也可主动连线，连线只能从输出端口拖向其他节点的输入端口。拖动开始时点亮所有可用入口，在 18 px 屏幕距离内吸附到入口圆心，松手时重新检测端口。改接只替换同一出口的目标，取消时保留原线，双击线段删除。编辑态预览和成线按输出端口使用同色，悬停或选中线段只高亮端口。未连接端口显示黄色，连接后两端缩小，悬停时放大并保持空心。卡片按节点或触发器 schema 的 required 列表即时提示缺失字段；右侧属性面板只放标题和字段表单，长说明统一收进标题旁的 `?` 弹出层（触发器、内建节点、第三方节点同一套样式与交互）；未知/对象/数组和并集字段既接受 JSON 也接受整串 `{{node.path}}` 模板（`flow.loop.count` 因此既能填数字也能填变量）；保存时 `PUT /api/workflows/:id/graph`（服务端校验并写入画布文件、登记版本、重排定时器），执行历史面板通过 `POST /api/runs`、`GET /api/runs` 和 SSE 刷新，手动运行跳过触发器。实时运行和执行历史复用同一画布，通过 `GET /api/runs/:runId` 取 `{ run, events, workflow }`，其中 `workflow` 按 run 固定 revision 取快照；按 `step/*` 事件（含可选的 `graph.nodeId` / `graph.loops`）还原节点状态、实际输入输出、循环轮次和上一步上下文。打开已结束的记录时默认显示全览，底部播放条按 journal 顺序播放 / 暂停 / 上一步 / 下一步 / 调速；回放或选中步骤时，用图拓扑、目标步骤的循环帧和已记录的 `flow.if` 结果重建相邻步骤实际经过的边（例如循环体 `hello → repeat → hello`），叠加流动虚线、高亮路径和移动光点；若缺少画布快照或节点定位信息，时间线仍展示步骤详情，不猜测画布映射。
5. UI shell（首方 view plugin）定义布局、左侧导航与 slots（`main` 工作流页、`plugins` 插件页，其它 slot 可按需扩展），其它 view plugin 把视图放进 slot；`ui-shell` 提供 `shell` 客户端服务（`activeView()`、`navigate(id)`、`registerPage({ id, label, icon, order, sidebar }, view)`）。`registerPage` 为调用方插件定义并注册一个归它所有的 `page:<id>` slot、添加导航项；插件卸载时一起移除（调用方需 `inject: ['slots', 'shell']`）。`ui-plugins` 注入 `shell` 后再注册 `plugins` slot，避免依赖插件加载顺序。`ui-plugins` 从 `GET /api/plugins` 展示系统 / 外部 / 数据目录插件和状态（运行中 / 待重启 / 未启用，以及「热重载」或「需重启」），通过 `POST /api/plugins/install/local`（目录选择上传或 host 路径）和 `POST /api/plugins/install/git` 安装；符合热加载条件的插件立即启用。支持热加载的主机插件详情提供「重新加载」，普通主机插件显示待重启提示。没有 view plugin → 空壳；没有任何视图写死在宿主里。
6. `ui-shell` 把导航下方的工作流列表容器作为 `main` 视图的 `navigation` 属性传入。`ui-workbench` 在这里列出画布工作流。点击「添加工作流」直接保存并打开带默认名称的工作流，自动选中顶栏名称。切换或新建工作流会立即提交待保存的画布改动，无需确认。顶栏支持就地改名，回车或失焦提交，Esc 取消。编辑页右上角提供执行历史、自动触发开关和手动运行。工作流 API 返回当前开关状态 `triggersEnabled` 和 `hasExternalTrigger`，后者根据触发器注册表中指向该工作流的 start 入口判定。存在非手动触发器或上述外部入口时显示开关。执行历史弹层列出运行记录，显示最新一次的日志和人工操作，点击记录进入回放。底部工具栏提供缩放、适应画布和添加节点。选中节点后，「添加节点」右侧显示「删除节点」，节点设置的「关闭」位于节点信息右侧。工具栏和节点右键菜单共用删除逻辑，分别以当前选中节点和右击节点为目标，同时移除关联连线并自动保存。拖动空白处平移画板，拖动卡片移动节点。
7. `PUT /api/workflows/:id/title` 接受非空 `title`，在 SQLite 的 `workflow_titles` 按工作流 ID 保存显示名称。当前定义查询优先显示该名称，指定 revision 的查询保留历史标题。改名不会改写画布文件或重排定时器。下一次保存画布时，文件写入新名称并清除覆盖记录。
8. `GET /api/runs?definitionId=<id>&overview=1` 一次读取运行列表，返回当前工作流的 `runs` 以及所有工作流的 `overview`。每项包含 `id`、`triggersEnabled`、`status` 和 `nextRunAt`。同一工作流有多个在途运行时，运行中优先于等待中，无在途运行时状态为 null。可选的 `flowx-schedule` 服务通过 Croner 的 `nextRun()` 取得各定时器的计划时间，排除在途的定时器后取最早时间。关闭自动触发或没有可用时间时返回 null。工作台通过 SSE 事件和两秒轮询同步列表，局部更新状态行，时间按浏览器本地时区展示。

6. 实时更新用 SSE（`GET /api/events`：`hello` 后每个 run 事件发 `run-event` 摘要；无 Last-Event-ID 回放，重连后拉快照），UI 保留约 2 秒轮询作兜底。主机插件完成热切换后发出 `flowx/nodes-changed`，API 将它转为 `nodes-changed`。工作台收到该事件或连接握手时从 `/api/nodes` 更新节点目录，保留当前草稿、选择和节点搜索词。刷新页面后重新从 host 读取 workflow/run 快照。
7. 客户端插件只管展示和把用户操作转成 host API 调用；权限和数据都在 host 的 HTTP 层。没有第二套桌面客户端代码。
8. 客户端热重载：`flowx-client-modules` 把每个 `client` 入口及其子模块的内容 hash 作为 revision，轮询到变化或热安装 `upsert` 时通过 SSE `modules` 推送完整清单。client kernel 比较 revision，只卸载并重新 import/apply 变化的插件及依赖它的插件（它 `inject` 的服务由 affected 插件提供，或它的视图注册在 affected 插件定义的 slot 中）；无关插件保持运行。旧 context 的 effect 清理会撤销服务、slot、视图、监听和定时器；新的 import URL 带 `flowxReload` 参数避免模块缓存。加载新模块成功后才卸载旧视图。如果 `apply` 失败，先撤销本轮已注册的资源，再用内存中的旧模块恢复受影响的插件及其依赖者。明确移除的插件不会恢复。替换会重置该插件的 React 状态，失败时页面显示错误条。页面内恢复不会回滚已提交的主机版本或安装目录。纯客户端插件支持直接编辑后自动更新。选择主机热加载的混合插件从对应版本副本提供客户端资源，重新加载后才发布新版本。普通混合插件仍只自动更新浏览器侧。测试插件 `tests/fixtures/flowx-nav-test` 使用 `registerPage` 和共享 React，验证导航页注册与热重载。

#### 全局外观

页面在加载视图前读取本地 `flowx.theme` 偏好。`ui-shell` 用单个图标按钮循环切换跟随系统（默认）、浅色和深色，通过根元素的 `color-scheme` 应用主题。偏好由 `storage` 事件同步，无法使用本地存储时仍可切换当前页。切换时不重新挂载 slot。

手动切换时，浏览器通过 View Transitions 保留旧页面快照，用从图标中心扩散至最远视口角落的径向渐变蒙版显出新主题，实时页面叠加两道柔光波纹。连续点击会取消前一次过渡。跨标签页同步、初次加载和减少动态效果模式均直接应用主题。缺少 View Transitions 时只播放实时波纹，不支持 CSS 自定义属性动画时直接切换。

工作台、运行历史、Agent、Apps、插件及外部导航示例共享 `--fx-*` 颜色变量。新视图应使用 `--fx-bg`、`--fx-card`、`--fx-ink`、`--fx-muted` 和 `--fx-border` 等变量，画布连线、端口和拖动预览共用同一组配色。

#### 插件目录与详情

`plugins` 视图默认显示安装表单。左侧按名称和描述搜索，先列出外部插件（`external` 和 `installed`），再列出只读的系统插件。选中一项后显示该插件的功能、影响和安装信息。移除或刷新后选中项不存在时回到安装页。

`GET /api/plugins` 在清单中附带相对入口路径。主机的 `kernel.pluginServices()` 仅提供服务名、插件名、状态与声明的依赖，插件管理器据此计算直接依赖方。浏览器通过 `ctx.slots.describePlugin(name)` 读取当前注册的视图、插槽、服务和直接依赖方。两者都不返回配置或服务对象。详情按需将 `/api/nodes` 中归属该插件的节点与触发器类型和 `/api/workflows` 的当前图匹配，仅统计直接引用。未加载的插件不执行代码来推测功能，读取失败时标明统计不可用。

#### 工作流列表操作

`ui-shell` 在宽屏左栏顶部统一渲染横向导航，下方仅挂载当前页面的侧栏。工作流树随工作台一起移出 DOM，返回时重新挂载原有树和编辑器。列表可在剩余高度内独立滚动。

工作台在返回时立即检查新增工作流，也在两秒轮询时检查。已有选择时，只有运行概览 `overview` 出现本地列表没有的 ID 才请求 `/api/workflows`，按 ID 去重后将新增项放在列表顶部，保留原有工作流对象、画布草稿和选择。列表为空时直接查询 `/api/workflows`，发现工作流后打开第一项。

导航标签固定为 50 × 50px，间距为 2px。计入左右内边距和右边框后，左栏默认宽度为 302px（5 个半标签），最小宽度为 275px（5 个标签），最大宽度为窗口的一半。窄屏下隐藏分隔线。

拖动右侧分隔线结束或用方向键调整后，`ui-shell` 将宽度保存到当前站点的 `localStorage`（`flowx.navWidth`），刷新后恢复。窗口缩小时只限制显示宽度，保留原先的设置。双击分隔线清除设置并恢复默认宽度。浏览器禁用存储时，宽度仅在当前页面内保留。

切换页面时，同一块选中背景移到目标按钮，动画从屏幕上的当前位置开始。View Transitions 只对主内容和当前页侧栏做交叉淡化，导航按钮保持可交互。连续切换时跳过旧过渡，过期回调不会重新挂载页面。不支持 View Transitions 时仅淡入新主内容，开启减少动态效果时直接切换。

窗口宽度不超过 760px 时，导航在主内容下方独占一行，底部预留设备安全区。品牌、主题按钮和侧栏按钮保留在顶部，当前页的列表通过抽屉打开。跨过断点时关闭抽屉并移动同一组导航按钮，保留当前视图和选中状态。

工作流行右侧的「…」针对该行的 ID，打开菜单或复制 ID 时保持当前选择。无法写入剪贴板时提供手动复制窗口。克隆和导出前等待改名和源工作流的画布保存完成，保存失败则保留草稿并提示。导出保持当前选择。列表顶部的「导入」一次读取一个本地 JSON 文件，失败时保留当前画布。克隆或导入成功后打开新工作流，选中名称供改名。删除前展示名称、ID 和删除范围，确认并收到成功响应后清除对应的本页草稿。删除当前工作流会退出回放并选中相邻项，删完最后一项后显示空画布。

节点面板在最近运行记录没有变化时保留原有内容。同一次节点调用的状态刷新会保留输入、输出和错误框各自的滚动位置。新运行、新轮次或重试从顶部开始显示。

#### 画布自动保存

[工作台自动保存](../plugins/ui-workbench/client.modules/actions/autosave.js) 在节点增删、拖动结束或连线变化后立即提交图。输入停顿 400 ms 或字段编辑结束时合并提交，持续输入时每 2 秒触发一次保存。每个工作流同时最多有一个图保存请求。请求期间的改动在下一次提交中使用最新草稿，响应只更新对应工作流的定义信息，保留当前输入焦点和改名。普通保存不覆盖独立操作的触发开关。手动运行等待最新图保存成功。

工作流开启自动触发（含外部 start 入口）或存在运行中、等待应答的任务时，工作台在添加节点或更改节点配置前要求确认。取消不改变草稿。确认后的首次修改立即提交，后续输入沿用合并保存。移动节点、改名和仅更改连线不触发确认。

`PUT /api/workflows/:id/graph` 按节点 ID 与当前版本比较，新增节点、类型改变或 `config` 的规范化 JSON 改变才检查启停状态。首次创建不检查。服务端检查该工作流的全部运行摘要，避免遗漏最近一页以外或两次轮询之间启动的任务。需要确认且请求缺少 `confirmStop: true` 时返回 409（`TRIGGERS_ENABLED` 或 `RUN_ACTIVE`），不改动文件、开关或运行。工作台可在收到 409 后提示并重提。确认后，关闭自动触发与登记新版本在同一 SQLite 事务完成，保存成功后调用 `workflows.cancel` 取消该工作流所有 `running` 和 `waiting` 任务。关闭状态跨重启保留，须手动重新开启。单独切换开关仍不取消在途运行。

自动保存请求带 `If-Match: *`。若其他标签页已删除该工作流，服务端返回 412，防止迟到的请求重新创建工作流。主动新建工作流时不带这个请求头。

空画布、缺少唯一入口、存在不可达步骤或循环缺少 `body` 时，仍写入画布文件并登记版本。加载时由 SDK 推导 `incompleteReason`，该字段不写入文件。运行时在创建 journal 记录前拒绝启动这类版本（`INVALID_GRAPH`），定时插件跳过这些版本。补齐连线后仅在开关仍开启时恢复定时任务。未取消的运行继续使用固定版本。

只有保存请求失败时顶栏才提示失败。工作台用 `sessionStorage` 暂存请求失败或离开页面时尚未提交完成的编辑，保存成功后清除。重新加载时只恢复与服务端 revision 一致的内容，旧版因 `INVALID_GRAPH` 暂存的画布会重新提交。网络恢复时重试临时请求错误。

#### 执行历史查询

编辑页的「执行历史 → 查看全部」与运行画布顶栏的「切换运行」共用[历史查询弹窗](../plugins/ui-workbench/client.modules/views/history/run-picker.js)。每页 10 条，状态、触发方式和运行 ID 片段可以组合筛选。改变筛选条件会回到首页。弹窗只采用最后一次查询的响应，实时刷新和回放不会重建弹窗。选中记录后保留查询条件和页码，返回编辑时清除。

`GET /api/runs` 未传分页参数时保留完整的运行快照。传入 `page` 或 `pageSize` 时，服务端按 `definitionId`、`status`、`trigger` 和 `q`（运行 ID 子串，忽略大小写）筛选，按更新时间降序、运行 ID 升序分页，返回 `{ runs, total, page, pageSize }`。页码从 1 开始，每页默认 10 条，允许 1 到 100 条。运行摘要省略输入、输出、错误和等待详情。runtime 从 journal 折叠得到摘要，仅复用终态记录的摘要。

工作台轮询用 `overview=1&page=1&pageSize=5` 获取最近更新的 5 条记录，并通过 `activeRuns` 取得当前工作流所有运行中、等待中的记录。在途记录即使排在后续页面，也能继续跟踪和取消。最新运行的日志和选中运行的详情由 `GET /api/runs/:runId` 获取。

#### 实时运行画布

手动运行拿到 `POST /api/runs` 返回的 `runId` 后直接跟踪该次执行。进入工作流或收到更新时，编辑页优先打开最近更新的 `running` 记录，其次是 `waiting`。输入、拖动或选择步骤期间暂缓自动切换。已打开的执行按 ID 跟踪，其他运行的更新不会切换当前视图。

实时视图使用运行版本的只读图和步骤时间线。全览高亮最新步骤及其流向，选中具体步骤后仍展示新产生的节点状态。实时画布按最新调用的 `callIndex` 跟随 `graph.nodeId`。首次挂载时，实时画布以 100% 缩放居中，已结束的历史记录则按全图范围适配。后续刷新保留手动缩放。每次跟随时，按屏幕坐标检查卡片与画布、缩放工具栏的相对位置。仅在卡片被裁切或遮挡时平移，保留缩放和侧栏选择。顶栏取消调用 `POST /api/runs/:runId/cancel`，概览里的应答调用 `POST /api/waits/:waitId/resume`。实时画布收到当前运行的 `completed`、`failed` 或 `cancelled` 详情时自动返回编辑并提示结果，首次请求就已结束的短任务也遵循此规则。主动打开已结束的记录时保留回放画布。返回编辑时恢复视口并记住当时在途的运行，避免轮询打断编辑。切换工作流时清除此记录。

#### 工作台视图分层

[`ui-workbench/client.js`](../plugins/ui-workbench/client.js) 注册 `main` 视图，[工作台实例](../plugins/ui-workbench/client.modules/workbench.js) 负责挂载、事件委托、轮询、SSE 和卸载。每次 `apply` 都创建独立实例。同一实例切换页面时复用根元素，插件卸载时释放监听、定时器和事件流。

| `client.modules/` 下的目录或文件 | 职责 |
| --- | --- |
| `model/` | 创建状态、处理工作流草稿、校验和修改图、归一化执行记录、推导回放路径。可在无 DOM 环境测试 |
| `shared/format.js`、`ui/` | 格式化数据，提供 DOM、图标和提示等基础组件 |
| `canvas/` | 计算视口变换、卡片布局和端口位置，绘制连线 |
| `views/`、`views/history/` | 组合编辑页和回放页。两页共用 `editor.js` 的挂载与测量流程、`world.js` 的画布内容、节点卡片和缩放条，各自提供工具栏和侧栏 |
| `actions/`、`api.js` | 编排编辑、保存、运行和回放操作，按需更新视图。HTTP 请求统一由 `api.js` 发出 |
| `events/` | 将点击、表单、拖拽、吸附和悬停事件转为操作，处理指针捕获和临时反馈 |

新组件优先从参数读取 `state` 并返回 DOM，需访问根元素或控制定时器时才传工作台实例。视图通过 `data-action` 或回调上报操作，避免反向导入事件或操作模块。新增连线入口复用 [图约束](../plugins/ui-workbench/client.modules/model/graph.js) 和 [插入逻辑](../plugins/ui-workbench/client.modules/model/nodes.js)。

---

## 5. 部署

### 5.1 一个 host 就是一个完整实例

- 一个 host 进程 + 它独占的一个数据目录（SQLite 数据库、blob 等），就是完整的一套 flowx。host 是 run 状态、定义、插件配置的真相源。
- 部署地点不改变代码路径：放在本机是 `127.0.0.1` 上的一个进程，放在服务器是可从网络访问的一个进程。区别只在启动配置、监听地址和访问控制。
- 第一版只支持单 host 进程独占数据目录：不共享数据目录、不做多副本/高可用、没有任何实例间同步。备份就是处理这一个数据目录（停 host 或 SQLite 备份 API）。

### 5.2 两种外壳

**桌面：Tauri 壳**

- Tauri 应用把 host 作为 sidecar 一起打包：Node runtime 与 flowx 代码随 App 分发，不要求用户另装 Node。用 Node SEA 或其它编译打包方式属于实现选择。
- 启动时：选好平台应用数据目录作为 flowx 数据目录 → 在 `127.0.0.1` 的临时端口启动 host → 等 health 就绪 → WebView 打开这个地址。退出 App 时停掉 host。
- Tauri 只提供窗口和可选的原生能力（托盘、通知）。界面全部是同一份客户端插件；业务全部走同一个 HTTP API/SSE。**没有桌面专用后端或 UI。**

**服务器：网页**

- 用同一个 host 可执行文件作为服务运行，配置数据目录、监听地址、插件与 workflow 目录。远程访问时，在 host 前部署带身份验证的反向代理，限制对后端端口的直接访问。
- 不需要消息队列、Redis 或额外服务；单 host 进程 + 数据目录即可。TLS 交给反向代理或选配的 server 插件。同一时间只有一个 host 进程使用数据目录。
- 没有“服务器版”构建；服务器部署只是启动参数和访问控制不同。

### 5.3 访问控制与信任边界

- `flowx-server` 默认只监听 `127.0.0.1`。`host.url` 和命令行直接返回监听地址。打开页面无需登录，服务不设置登录 cookie。脚本可直接调用 API。
- 回环地址上的普通路由只接受本机名称或配置的代理主机名。浏览器写请求通过 `Origin` 和 `Sec-Fetch-Site` 检查来源。代理对外的源由 `plugins.flowx-server.publicOrigin` 指定，未配置时沿用 `plugins.flowx-apps.publicOrigin`。来源检查不验证用户身份，未携带这两个请求头的本机程序仍可直接访问。
- **只授予可信用户访问权限。** 宿主插件在 host 进程中运行，工作流可以调用 `bash` 等具有本机执行权限的节点。能写数据目录、安装插件或修改工作流的人可以在这台机器上执行代码。不要向不可信网络开放 host 端口。
- 凭据走环境变量或 secret/credential 插件，不写在插件 config 里。监听地址、存储路径、公开 URL、启用的插件清单是 host 配置。

### 5.4 版本与持久化

- SQLite 数据库有 schema 版本（`PRAGMA user_version`，当前 `FLOWX_SCHEMA_VERSION = 1`）：`openFlowxDatabase` 打开时把旧版本向前迁移，遇到比本 host 新的版本直接拒绝；journal 事件以 `type` 解释，新增字段保持向后兼容。数据目录不跨不同 host 共享。
- **run 固定 definition revision**：编辑定义不影响旧 run；旧画布快照 在仍有未结束 run 引用时保留。
- **不固定节点插件版本**：`version` 只作展示/诊断，没有 semver 求解、lockfile、兼容矩阵。run 里已完成并写进日志的调用永远复用 output，不再执行节点；还没完成的调用使用当时已安装的节点实现与 schema。崩溃后的自动重试要同时满足 `step/started` 的 `effect` 快照和当前节点定义都允许（§4.6）。插件升级/卸载导致的差异按上述规则兜底，剩下的用 `NODE_NOT_FOUND`、`SCHEMA_VALIDATION`、`DETERMINISM_VIOLATION` 等明确报错。
