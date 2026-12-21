# flowx 架构

>  2026-12-21


## 1. 需求

### 1.1 场景

一条缺陷修复自动化链路：TAPD / Jira 的缺陷进来 → 经 IM 发给人确认 → 确认后由 agent 修复 → IM 通知结果。流程里可以有单条或批量确认、分支、循环、子流程，也可以插入新的能力（例如 bash、新的看板来源）。

这套东西已经手工做过一版，痛点是：**每加一个节点或来源都得改引擎。** flowx 要把它做成一个平台：能力由插件提供，流程由用户用 TypeScript 写，平台负责可靠地执行、等待和恢复。

### 1.2 需求

- **R1 可插拔平台，无内置业务能力。** 内核只提供插件机制；节点、触发器、存储、HTTP 入口、前端视图都由插件提供。**内核不含任何节点类型**；系统内置节点（`bash`、`flow.if`、`flow.loop`、`flow.foreach`、`delay`、`human.confirm`、`workflow.call`）由随发行版提供的独立插件文件夹（`plugins/flowx-node-*` / `plugins/flowx-workflow-call`）注册，并标记 `builtin: true`；它们和第三方节点走同一注册入口。没有任何节点插件时，系统照常启动，只是 `ctx.call('x')` 会明确报未知节点。发行版不包含示例节点插件，也不包含 HTTP / 日志节点。
- **R2 工作流定义：TypeScript 脚本 + 受限图形工作流。** 复杂流程用 `defineWorkflow({ async run(ctx) { ... } })`，用 `ctx.call(node, input)` 调节点；分支和循环就是 TS 的 `if` / `for`。也可以在深色节点画布里用 `defineGraphWorkflow({ graph: { nodes, edges } })` 编排图形工作流：`trigger.*` 节点只声明入口；普通节点通过单出边串联，`flow.if` 用 `true`/`false` 两条边分支，`flow.loop` 按 `count` 次数循环、`flow.foreach` 按 `items` 数组迭代（两者都用 `body`/`done` 两条边，body 路径回到本节点），允许多条边汇合；`node.config` 里用 `{{input.path}}` / `{{nodeId.path}}` / `{{prev.path}}` 以及循环/迭代内的 `{{loop.index}}` / `{{loop.item}}` 插值，`count` 也可写成 `{{...}}` 变量模板。没有通用 JSON 工作流 DSL、执行 IR 或任意表达式语言；图形执行器是单游标、受步数预算保护的（不支持并行分支/通用 DAG）。`tsc` 负责类型检查；节点和工作流在运行时对自己的输入/输出做 schema 校验。
- **R3 持久执行与人工确认。** 流程可以停在“等人工确认”，进程重启后仍然在等；外部提交确认后从停下的地方继续。崩溃可恢复；有取消与人工重试；能记录每一步的输入输出和错误。运行历史直接读同一份 journal，并复用画布视图回放一次 run（默认全览，可按步骤播放）。
- **R4 可插拔前端，不做 SSR，视图插件可热重载。** 宿主只发 HTML 壳和启动清单；浏览器加载客户端插件。界面的每一块都来自 view plugin，第一方深色节点画布工作台（ui-workbench）也是插件；视图通过 slot 注册，视图插件可用 `ctx.shell.registerPage` 往左侧导航注册页面。仅含 `client` 入口的视图插件在文件变化或热安装时无需重启即可替换；含 host 入口的插件会明确提示需要重启 flowx 生效。客户端插件可使用宿主共享的 React 运行时（也可自己打包框架）。左侧导航切换工作流、插件与视图插件页面，插件页面可查看系统 / 外部 / 数据目录插件并从本地文件夹或 Git 仓库安装插件到数据目录。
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
| **外部插件** | 通过配置的 `externalPluginDirs` 原地加载的插件（不复制到数据目录），在插件目录/页面中 `source` 为 `external`（显示「外部」）。 |
| **数据目录插件** | 由 `flowx-plugins` 安装到 `<dataDir>/plugins/<name>` 的插件，`source` 为 `installed`（显示「数据目录」）。 |
| **节点 / 节点插件** | 工作流脚本可调用的一种有类型能力（如 `tapd.fetch`）；节点插件通过 `ctx.nodes.register` 注册它。 |
| **工作流定义 / definition** | 一个 TS 模块：`export default defineWorkflow({ id, run(ctx) {...} })` 或 `defineGraphWorkflow({ id, graph })`，放在 workflow 目录里。 |
| **artifact / revision** | 定义源码转译后的 JS 产物；内容 hash 是 revision，不可变。存在 DB 里，run 固定引用一个 revision。 |
| **run** | 一次执行实例。不是插件、不是 fiber。状态由它的 journal 决定。 |
| **journal** | 某个 run 的 append-only 事件序列；运行状态的唯一真相源。 |
| **callIndex** | 一个 run 内第几次 `ctx.call`（从 1 开始）。重放时由同一脚本重新数出，日志按它索引结果。 |
| **attempt** | 同一个 callIndex 因中断而重新执行时的序号，从 1 起。脚本自己 catch 后再次 `ctx.call` 是新的 callIndex，不是新的 attempt。 |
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
     │    flowx-definitions       定义登记、转译、revision            │
     │    flowx-nodes             节点类型注册表                      │
     │    flowx-runtime           drive、重放、wait、cancel           │
     │    flowx-run-store-sqlite  journal 存储                       │
     │    flowx-server            HTTP 路由、静态资源、访问检查        │
     │    flowx-client-modules    客户端启动清单与 bundle 路由         │
     │    flowx-api               HTTP JSON/SSE API、画布 graph API    │
     │    flowx-blobs             内容寻址 blob 存储（可选）           │
     │    flowx-triggers          触发器描述注册表                     │
     │    flowx-auth              单用户密码认证（可选）               │
     │    flowx-schedule          trigger.schedule 定时调度            │
     │    flowx-workflow-call     workflow.call 子流程节点             │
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
    sdk/                defineWorkflow、defineNode、NodeCalls 类型、Zod 重导出
    runtime/            definitions、nodes、workflows、journal
    blobs/              内容寻址本地 blob 存储 + flowx-blobs 插件实现
    triggers/           触发器描述注册表
    auth/               单用户密码认证插件
    schedule-trigger/   trigger.schedule 定时调度（flowx-schedule 实现）
    workflow-call/      workflow.call 子流程节点实现
    node-bash/          bash 节点实现（flowx-node-bash）
    node-flow/          flow.if / flow.loop / flow.foreach 实现（flowx-node-flow）
    node-delay/         delay 实现（flowx-node-delay）
    node-human/         human.confirm 实现（flowx-node-human）
    client-kernel/      浏览器插件内核 + slots
    server/             HTTP seam + client-modules
    api/                运行时 HTTP JSON / SSE / 画布 graph API
    run-store-sqlite/   SQLite run journal 存储
    ...
  plugins/              首方功能插件（每个是一个标准插件文件夹）
    flowx-schedule/ flowx-workflow-call/ flowx-node-bash/ flowx-node-flow/ flowx-node-delay/ flowx-node-human/ trigger-webhook/ ui-shell/ ui-workbench/
  examples/basic/
    workflows/          TS 工作流定义文件（*.ts，含图形定义与手写脚本）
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
  dist/types.d.ts         ← 可选：节点 TS 类型声明
  ...                     其余文件随意
```

`plugin.json` 的必需字段是 `name`、`version`；`entry`（宿主入口）和 `client`（浏览器入口）**至少有一个**。可选 `types`、`description` 等。只有客户端视图的插件不需要硬凑一个宿主入口。`name` 在已启用插件中唯一，重复时启动报错；`version` 是 semver 字符串，只作展示/诊断，没有依赖求解。

```json
{
  "name": "node-tapd",
  "version": "0.1.0",
  "description": "TAPD 节点",
  "entry": "./dist/host.js",
  "types": "./dist/types.d.ts"
}
```

- 宿主入口导出 `apply(ctx, config)`；需要别的服务时导出 `inject`。客户端入口导出 `apply(clientCtx)`，同样用 `inject` 声明所需客户端服务。插件之间靠 `inject` 声明依赖，不做包管理器式的依赖解析。
- 宿主从配置的插件目录（可多个）扫描插件文件夹，按 `plugin.json` 读入口。启用的插件名单和每插件 config 由宿主配置给出；config 先过插件自己的 schema 再交给 `apply`。
- `flowx-client-modules` 扫描已启用插件的 `client` 入口，生成浏览器启动清单：每个入口带内容 SHA-256 前 16 位的 revision 和 `?rev=` URL，默认每 500 ms 检查一次入口和子模块。变化时通过 `GET /flowx/client-events`（SSE，`hello` / `modules`）推送完整清单。**第一版没有单独的“客户端依赖”“是否立即加载”字段**：启用的客户端插件全部加载，顺序由 `inject` 决定。客户端使用原生 ESM，可通过相对路径导入插件自己的子模块。第三方库由插件自己打包，HTML 壳的 import map 把 `react`、`react-dom`、`react-dom/client`、`react/jsx-runtime`、`react/jsx-dev-runtime` 映射到 `/flowx/vendor/react.js`（同一份 React + React DOM + JSX runtime），所以视图插件可以直接 import React，也可以继续自己打包。客户端入口只通过 `clientCtx` 使用内核能力，不 import 内核内部模块。
- **浏览器子模块**沿用 `plugin.json` 的 `client` 字段。单文件保持原有 URL 和内容哈希。多文件插件在入口旁放置同名的 `<入口主名>.modules/` 目录，例如 `client.js` 导入 `./client.modules/workbench.js`。宿主为每个插件保存当前版本的入口和目录内普通 `.js` 文件快照，跳过符号链接、隐藏项和 `node_modules`。按相对路径排序后，将路径和源码一起计算 revision。入口请求临时重定向到 `/flowx/client/<插件名>/<revision>/<入口文件名>`，浏览器沿用这个版本路径解析所有相对导入。子文件修改、增加或删除都会更新整棵模块树的 URL。请求只查当前启用插件的快照，旧版本、未发布路径和已移除插件返回 404。
- 用户安装的插件位于 `<dataDir>/plugins`，宿主启动时自动扫描（与配置的 `pluginDirs`、`externalPluginDirs` 一起）；系统/外部插件目录不会被安装操作修改。`pluginDirs` 里的插件 `source` 是 `system`；`externalPluginDirs` 里的插件原地加载，`source` 是 `external`，不会复制到数据目录。`flowx-plugins` 提供插件目录与安装 API：先复制本地文件夹、浏览器上传的文件夹（base64 JSON）或 `git clone --depth 1` 到临时目录，校验 `plugin.json`、名称、入口文件存在且位于插件目录内、拒绝与系统或外部插件同名，再替换到 `<dataDir>/plugins/<name>`（`source:installed`）。安装先落盘；若插件只有 `client` 入口、当前启用名单允许且 `flowx-client-modules` 可用，则把它 `upsert` 进客户端清单并立即在已打开的页面加载（返回 `restartRequired:false`、`hotReloaded:true`、`plugin.active:true`）。含 host 入口、不在启用名单或缺少客户端模块服务的插件返回 `restartRequired:true`，重启 host 后生效（启用名单还需加入插件名）。安装不执行 `npm install` 或构建脚本。
- 插件管理仅对 `external` 和 `installed` 开放。`POST /api/plugins/enabled` 接收 `{ name, enabled }`，按名称将停用名单 `disabled` 和移除记录 `removed` 原子写入 `<dataDir>/plugin-state.json`。宿主在导入入口和收集客户端模块、类型声明之前过滤这两组名称。系统插件不受该文件影响。`allowed` 表示配置名单允许，`enabled` 表示下次启动时启用，`active` 表示当前加载状态。纯客户端插件通过 `clientModules.upsert/remove` 即时同步，含 host 入口的启停需重启。
- `POST /api/plugins/remove` 接收 `{ name }`。删除安装副本只操作目录清单中确认的安装目录直属子目录。若安装插件仍在 `enabledPlugins` 中，记录其名称，启动时容许该名称缺失，重新安装时清除记录。外部插件移除后仍保留原目录并参与名称冲突检查，从 `removed` 中去掉名称并重启即可恢复。移除时撤下客户端模块，已加载的 host 代码运行到宿主重启。
- 首方插件也遵守这一格式；`packages/` 里的代码只是它们的源码/构建产物来源，宿主加载时并不关心来自哪个仓库。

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
| `ctx.definitions` | 注册 TS 源码 → 转译 → revision；按 id / revision 读取；列出 | `flowx-definitions` |
| `ctx.workflows` | run API：`start(definitionId, input)`、`resume(waitId, payload)`、`cancel(runId, reason?)`、`retry(runId)`、`get`、`list`、`listWaits`、`getWait`；语义见 §4 | `flowx-runtime` |
| `ctx.runStore` | journal：条件追加、读、列出 | `flowx-run-store-sqlite`（第一版唯一首方实现） |
| `ctx.server` | HTTP seam：其它 host 插件注册 JSON/SSE 路由和静态前缀；业务路由前的访问检查钩子 | `flowx-server` |
| `ctx.clientModules` | 收集客户端入口，生成带 revision 的启动清单，提供 bundle / vendor 路由、`/flowx/client-events` SSE、动态 `upsert/remove/refresh` | `flowx-client-modules` |
| `ctx.blobs`（可选） | 大 payload 的外部存储引用 | 数据目录 |
| `ctx.triggers`（可选） | 触发器描述、配置的注册表；简单 trigger 也可直接 inject `workflows` | `flowx-triggers` |
| 客户端 `ctx.slots` | 视图注册到 UI 扩展位 | client-kernel |
| 客户端 `ctx.shell` | UI shell 导航与页面注册：`activeView()`、`navigate(id)`、`registerPage({ id, label, icon, order }, view)` | `ui-shell` |

原则：seam 只给“需要可替换或需要多方扩展”的边界；节点插件可以直接 inject 自己的依赖（如 `im`、`http`），不必把一切抽象成服务。不是每个 seam 都需要第二个实现。

- **`ctx.blobs`（可选）**：`BlobStore` 有 `put(data) -> { id, size }`（sha256 内容寻址、相同内容只写一次）、`get(id)`、`getText(id)`、`has(id)`。`flowx-blobs` 把文件放在 `<dataDir>/blobs`。runtime 在有 `ctx.blobs` 时把事件 data 里每个**顶层** payload 字段（序列化后大于 `blobThreshold`，默认 32 KiB）写成 blob，事件里留 `{ "$flowxBlob": id, "$flowxBlobBytes": n }`；read/fold/API 返回前还原。这个对象形状是保留 marker。没有 blobs 服务时不做外置；有 marker 但服务不可用时明确报 `BLOB_STORE_UNAVAILABLE` / `BLOB_UNAVAILABLE`。
- **`ctx.triggers`**：`TriggerDescriptor` 的注册表（`register` 是 effect、`get` / `list`），只保存 name / title / description / 所属插件 / 非敏感配置描述。简单触发器不必用它：`trigger-webhook` 直接 inject `server` + `workflows`，为配置里的每个 hook 注册一条 public POST 路由（可带 `secret` / `secretEnv`），调用 `workflows.start` 或 `resume`，并在 triggers 服务存在时登记描述。
- **`ctx.server` 的路由面**：`route(method, path, handler, options?)`，`path` 支持 `:param` 与尾部 `*`；`static(prefix, directory)` 按 GET 前缀提供文件（带 MIME、拒绝越出根目录的路径、支持 `index.html`）。`RouteOptions.public` 跳过访问令牌与 access check，只给自己做认证的端点用（登录、webhook）。每个请求带 `response`、`signal`（`AbortSignal`）和 SSE 助手 `openSse(request)`。`tokenRequired: false`（或 `trustProxy: true`）关闭内置 token 门，此时只有 access check 通过才放行；没有注册 access check 时等价于信任前置代理。
- **`flowx-auth`**：通过 `server.addAccessCheck` 接管的单用户密码认证。`POST /auth/login`（public，body `{ password }`）成功后发 `flowx_auth` HttpOnly + SameSite=Strict 会话 cookie；`POST /auth/logout` 作废会话；`GET /auth/session` 查状态。会话保存在进程内存，重启失效。未配置 `password` / `passwordEnv` 时插件不启用并打印警告。

`ctx.workflows` 里所有会推进状态的方法只做三件事：在 per-run 串行区里校验状态、追加事件、唤醒该 run 的 driver，然后立即返回。**它们不等待 run 到终态**；要观察结果就用 `get`、`flowx/run-event` 或 HTTP 查询。

### 3.5 节点契约

```ts
// 独立 plugin 文件夹：node-im-confirm/
// plugin.json: { name: "node-im-confirm", version: "0.1.0", entry: "./dist/host.js", types: "./dist/types.d.ts" }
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
- 节点插件可以用任何 Cordis 服务完成实际工作（IM SDK、HTTP、子进程）；只把 JSON 结果返回给脚本。`ctx.call` 的输入和 `suspend` 的 payload 必须是 JSON 可序列化的。
- **内核和基础服务插件不注册任何节点。** 系统节点由 `plugins/flowx-node-*` / `flowx-workflow-call` 独立插件文件夹提供并标记 `builtin: true`，和第三方节点走同一注册入口；发行版中不再有示例节点插件。

### 3.6 Schema 与节点类型

- **运行时 schema 用 Zod，作为唯一来源。** 节点作者写 `input = z.object({...})`、`output = z.boolean()`；同一个 schema 既做运行时校验，也用 `z.infer<typeof input>` 得到 TS 类型，不维护两份定义。SDK 直接重导出 Zod，节点插件不需要自己选库。Zod 是 SDK / 节点边界的依赖，内核本身不依赖它。
- SDK 定义一张全局的节点调用类型表，节点插件通过 declaration merging 往里加：

```ts
// @flowx/sdk
export interface NodeCalls {}   // 空表；节点插件往里声明

export type NodeCallInput<K extends string> = K extends keyof NodeCalls
  ? NodeCalls[K] extends { input: infer I } ? I : never
  : unknown
export type NodeCallOutput<K extends string> = K extends keyof NodeCalls
  ? NodeCalls[K] extends { output: infer O } ? O : never
  : unknown

export interface WorkflowContext<Input = unknown> {
  readonly input: Input
  // 声明过的节点名按类型检查；没声明或把名字写成 string 时退化为 unknown
  call<K extends string>(name: K, input: NodeCallInput<K>): Promise<NodeCallOutput<K>>
}

// 节点插件的 types.d.ts
declare module '@flowx/sdk' {
  interface NodeCalls {
    'tapd.fetch': { input: z.infer<typeof fetchInput>; output: z.infer<typeof fetchOutput> }
  }
}
```

- **类型怎么分发**：插件文件夹的 `plugin.json` 有一个可选的 `types` 入口（编译后的 `.d.ts`）。`flowx-definitions` 在编译某个工作流时，把当前已启用插件的 `types` 和 SDK 的类型一起聚合成工作流目录下的 `flowx-env.d.ts`，并生成 `tsconfig.flowx.json`（把 `@flowx/sdk` 指到 SDK，包含 `*.ts`）交给 `tsc`；同一份生成文件也给编辑器用，插件启用集变化时重新生成。它们不需要手写，可以 gitignore。类型诊断不阻塞登记。
- 没有 `types` 的插件只有运行时 schema 校验，`ctx.call` 退化为宽松类型（`unknown`）；节点卸载后它的类型也从工作流环境里消失，重新编译即可发现。
- 运行时在每个 `ctx.call` 边界仍按 schema 校验 input 和 output；类型检查不能替代它。类型检查只是开发反馈，不阻塞定义登记（§4.2）。不做跨节点 / 表达式的静态类型推导。

### 3.7 工作流定义契约

```ts
// workflows/bugfix.ts
import { defineWorkflow, z } from '@flowx/sdk'

export default defineWorkflow({
  id: 'bugfix',
  title: '缺陷修复',
  input: z.object({ project: z.string() }),
  async run(ctx) {
    const bugs = await ctx.call('tapd.fetch', { project: ctx.input.project })
    const fixed = []
    for (const bug of bugs) {
      const ok = await ctx.call('im.confirm', { channel: 'me', bug })
      if (!ok) continue
      fixed.push(await ctx.call('agent.fix', { bug }))
      await ctx.call('im.notify', { text: `${bug.id} 已修复` })
    }
    return { fixed }
  },
})
```

- 字段：`id`（唯一、稳定）、`title`/`description`、`input` / `output`（可选 Zod schema，缺省 `z.unknown()`）、`run(ctx)`；可选 `triggers?: WorkflowTriggerSpec[]` 与 `graph?: WorkflowGraph`（图形工作流由 `defineGraphWorkflow` 生成）。`ctx.input` 的类型由 `input` 推导，是只读的输入；`start` 前校验输入，不通过返回 `SCHEMA_VALIDATION`，不写 run。
- **workflow 的 `ctx` 不是插件 Context**：它只有 `input` 和 `call`。要访问服务、发网络请求、读文件，一律写成节点。`run` 的返回值在写 `run/completed` 前按 `output` 校验；不合法 → `run/failed`（`SCHEMA_VALIDATION`）。
- `ctx.call(name, input)` 返回 Promise，**结果写入 journal 后才 resolve**；输入和返回值都必须是 JSON。已完成的 call 在重放时直接返回日志里的 output，不调用节点。
- 分支、循环、函数、`try/catch` 在 TS 脚本里就是普通 TS。图形工作流用系统内置控制节点表达控制流：`flow.if` 按比较结果走 `true`/`false` 边，`flow.loop` 按 `count` 次数重复 `body` 边，`flow.foreach` 按 `items` 数组迭代 `body` 边，完成后都走 `done` 边；多条边可汇合到同一节点，也允许普通回边（受执行步数预算限制）；**不支持并行分支/通用 DAG**，没有 `Promise.all` 式的图并发，也没有任意表达式语言（复杂条件用 `bash` 节点或 TS 脚本）。`trigger.*` 节点只声明入口，不进入步骤链；手动执行、子流程调用和定时触发最终都只是直接 `start` 工作流，图解释器总是跳过 `trigger.*` 节点。触发器本身不参与 run 内的执行，所以“手动执行/子流程调用跳过触发器”是天然成立的。
- **确定性约束**：恢复和挂起后继续都是从脚本开头重放，所以脚本只做编排。网络、DB、文件、进程、模型调用全部放进节点插件走 `ctx.call`；脚本内不得直接使用 `Date.now()`、`Math.random()`、`crypto.randomUUID()`、`process.env`、模块级可变状态、带副作用的 import、`setTimeout` / 后台 promise。要时间、随机数就用一个节点把结果记进 journal。
- **单在途是硬约束**：每个 `ctx.call` 必须 await 完再发下一个；第一版不支持 `Promise.all`，也不允许不 await 的调用。运行时发现同时有两个未结算的 call（或脚本结尾还有未结算的 call）会报 `CONCURRENT_CALL`。批处理并发放在一个节点插件内部（一次 call 内完成）。以后若要真并发，应新增显式语法并定义重放规则，不能靠 JS 的 Promise 调度顺序。
- 重放时同一 callIndex 的 node 名或 inputHash 不一致（inputHash 是对调用传入的 input 做规范 JSON 序列化再 hash）→ `DETERMINISM_VIOLATION`，不继续。脚本结束（正常返回或未捕获错误）前必须已经过日志里已有的全部 callIndex；否则也是 `DETERMINISM_VIOLATION`（见 §4.4）。这些检查只能发现影响调用序列的偏差，隐蔽在纯计算里的不确定性仍靠作者遵守约束。
- TS 脚本没有 `save`、`blocks`、`runSteps`、任意模板表达式或变量作用域语法；局部变量就是 JS 局部变量，重放时重新计算。图形工作流额外提供受限的 `{{path}}` 占位符插值（只读 `input`、`prev`、已完成节点 id 的输出，以及循环内的 `loop.index` / `loop.item` / `loop.results`），不支持函数调用、运算或任意表达式；整串占位符保留原类型，嵌在字符串里则转成字符串/JSON。模板只读取对象自有属性（`hasOwnProperty`），`{{constructor}}` / `{{__proto__.x}}` 等原型链路径按缺失路径报 `GRAPH_TEMPLATE_ERROR`；节点 id 不允许 `input` / `prev` / `loop` 或 `Object.prototype` 上的名字。
- **定义从哪来**：workflow 定义是配置的 `workflows/` 目录里的 `.ts` 文件。`flowx-definitions` 在启动时读取、转译、登记。作者可以用 IDE 写 TS，也可以在节点画布里编辑图形工作流：画布调用 `PUT /api/workflows/:id/graph`，`SqliteDefinitions.saveGraph` 生成一份 `defineGraphWorkflow({...})` 的 `.ts` 源文件（已有 graph definition 复用其 sourcePath；新 id 写到 `<workflowDir>/<id>.ts`；手写 TS 工作流 `graph` 为 undefined，拒绝覆盖并返回 `NOT_A_GRAPH_WORKFLOW`），再走同一个编译/登记路径并 bump revision；保存后发出 `flowx/definitions-changed`，`flowx-schedule` 据此重排定时器。外部直接改 `.ts` 文件仍要重启 host 才会重新登记。普通 TS 脚本在 `/api/workflows` 里以 `graph: null` 出现。
- **图形工作流**：`defineGraphWorkflow` 在模块求值时就调用 `analyzeWorkflowGraph` 校验拓扑与 id（非法 → `INVALID_GRAPH`，不登记）；`triggers` 从 `trigger.*` 节点的 `id/type/config` 派生（`type` 去掉 `trigger.` 前缀）。入口规则：有 trigger 出边时，所有 trigger 边必须指向同一个第一个步骤节点；没有 trigger 出边时，唯一没有步骤入边的节点是入口。`flow.if` 的 `fromPort` 只能是 `true`/`false`（省略按 `true`），`flow.loop` / `flow.foreach` 必须有一条 `body` 边、`done` 边至多一条，普通节点最多一条出边；允许多入边汇合与回边，但每个步骤节点都必须从入口可达。运行时解释器维护一个当前节点游标：普通节点解析 `node.config` 的模板后 `ctx.call(node.type, resolvedInput)`；`flow.if` 是普通步骤（插件返回 `{ result: boolean }`），解释器按结果选 `true`/`false` 出边；`flow.loop` 由解释器特殊处理：首次进入时解析 `count`（数字或 `{{...}}` 变量，解析后必须是非负整数，默认 1），重复 `body` 路径 count 次；`flow.foreach` 解析 `items`（JSON 数组或 `{{...}}` 变量）后对每个元素执行一次 `body` 路径。每次 body 路径回到本节点算一轮，结束时把 `{ results, count }` 写到节点 id 和 `prev`，再走 `done` 边；`flow.loop` / `flow.foreach` 本身不写 step 事件。`flow.loop` 不再接受 `items`、`flow.foreach` 不再接受 `count`（分别报 `GRAPH_CONFIG_ERROR`，提示改用另一个节点）。没有对应分支边时工作流以当前结果结束。模板路径缺失 → run 失败 `GRAPH_TEMPLATE_ERROR`（不写 step 事件）；`maxIterations` 超限 → `GRAPH_CONFIG_ERROR`；不含 `flow.loop` / `flow.foreach` 的普通回边由 `GRAPH_STEP_LIMIT`（100000 次节点执行）兜底。图中挂起/恢复、blob、journal 重放全部复用正常 runtime 语义。
- **编译与 revision**：TS 源码经 esbuild 之类工具转译成 JS artifact；**artifact 内容 hash 即 revision**（不可变），另存 sourceHash 作来源/诊断比对。**源文件在 workflow 目录，artifact 和元数据存 DB**（`definitions` 表：id、revision、sourceHash、sourcePath、artifact、createdAt 等）。run 创建时固定 revision；编辑定义只影响新 run；还有未结束 run 引用旧 revision 时不能删除旧 artifact。artifact 只是代码快照，不是 IR。同 id 的多个源文件是配置错误，不登记。`saveGraph` 编译失败会回滚源文件，非法拓扑在写文件前就被拒绝，保证失败的编辑器保存不会破坏旧源文件。`validateWorkflowDefinition` 同时校验 `graph` 与 `triggers` 的形状（triggers 必须是对象数组、每项 type 非空、config 是 JSON），不合法定义不登记。

### 3.8 系统内置节点与控制流

系统节点由随发行版提供的独立插件实现（实现放 `packages/`，`plugins/flowx-*` 只是标准包装），注册时标记 `builtin: true`，和第三方节点走同一个 `ctx.nodes.register` 入口。每个系统节点有简短的 `description` 和可选的 `help`；属性面板只用统一的 `?` 帮助图标承载长说明，不内联大段文本：

| 节点 | 插件 | 语义与边界 |
|---|---|---|
| `bash` | `flowx-node-bash` | 以 `bash -lc <command>` 启动子进程（`cwd`/`env`/`timeoutMs` 可配），返回 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`。非零退出是数据、不抛错；超时 `BASH_TIMEOUT`、中止 `ABORTED`、输出超 2MB `BASH_OUTPUT_LIMIT`。effect=`external`（有任意副作用，崩溃后人工 retry）。**无沙箱**，以 host 权限运行。 |
| `flow.if` | `flowx-node-flow` | 普通步骤节点，输入 `{ left?, operator?, right? }`，输出 `{ result: boolean }`。operator 支持 `truthy/falsy/eq/ne/gt/gte/lt/lte/contains`；数值字符串会按数值比较，对象按递归结构比较；没有任意表达式，复杂判断用 bash 或 TS。 |
| `flow.loop` | `flowx-node-flow` | **按次数循环**的图形解释器控制节点（不写 step 事件，TS 中直接 `ctx.call('flow.loop')` 会报 `GRAPH_ONLY_NODE`）。只接受 `count`：可填数字或 `{{node.path}}` 变量模板（解析后为非负整数，默认 1）；`body` 路径回到本节点算一轮，`done` 走结束；body 内可用 `loop.index` / `loop.results`，结束后 `{{loopId.count}}` / `{{loopId.results}}` 可用。`maxIterations` 默认 1000（上限 100000），超限报 `GRAPH_CONFIG_ERROR`。不接受 `items`（会提示改用 `flow.foreach`）。 |
| `flow.foreach` | `flowx-node-flow` | **按数组迭代**的图形解释器控制节点（不写 step 事件，TS 中直接 `ctx.call('flow.foreach')` 会报 `GRAPH_ONLY_NODE`）。只接受 `items`：可填 JSON 数组或 `{{node.path}}` 变量模板；对数组每个元素执行一次 `body` 路径，最后走 `done`。body 内可用 `loop.index` / `loop.item` / `loop.results`，结束后 `{{loopId.count}}` / `{{loopId.results}}` 可用；`maxIterations` 默认 1000（上限 100000）。不接受 `count`。 |
| `delay` | `flowx-node-delay` | 输入与输出均为 `{ durationMs }`，取值为 0 到 2147483647 的整数。effect=`idempotent`。运行保持 `running`，异步定时器响应 `exec.signal`。恢复时按当前 callIndex 的首次 `step/started` 时间戳扣除已过时间，到期立即继续。已完成的调用重放时复用输出。 |
| `human.confirm` | `flowx-node-human` | 输入 `{ question }`，调用 `exec.suspend({ question })` 挂起并等待外部 resume 提交 boolean，输出 boolean；effect=`external`。用于人工审批/确认后续流程（`confirm-demo` 使用它）。 |
| `workflow.call` | `flowx-workflow-call` | 见 §4.7：同步调用子工作流、确定性子 run id、崩溃重挂、父取消传播、跳过子流程触发器。 |

`examples/basic/` 现在只有工作流，没有示例节点插件；`chengdu-weather` 使用系统节点 `bash`（`bash -lc` 调 `curl` 请求 `wttr.in`），`confirm-demo`/`bugfix-demo` 使用 `human.confirm`，`official-demo` 使用 `bash` / `flow.if` / `flow.loop`。系统节点集合目前承诺“够表达一般流程 + 图灵完备”：`bash` 本身可做任意计算，`flow.if` + `flow.loop` / `flow.foreach` / 回边可做分支循环，`workflow.call` 可递归调用；它们不提供并行分支、任意表达式、变量赋值、JSON 变换或沙箱，也不内建 HTTP / 日志节点——HTTP 场景用 `bash` + `curl`，结构化 HTTP/JSON 能力由独立节点插件或 TS 工作流提供。

---

## 4. 流程

### 4.1 启动与装配

1. 宿主读配置：数据目录、监听地址、插件目录、启用的插件名字、每插件 config、workflow 目录、访问控制配置等；确保 `<dataDir>/plugins` 存在并把它加入插件发现目录。
2. 扫描插件文件夹的 `plugin.json`，校验 `name` / `version` / `entry` 或 `client`；对启用的宿主插件动态 import 入口，拿到 `apply(ctx, config)` 与 `inject`。`flowx-plugins` 的 config 会带上系统插件目录、外部插件目录、数据目录插件目录、启用名单和本次实际加载的插件名单。
3. 自写 kernel 依次加载：解析 `inject`；Provider 注册服务，Consumer 的服务就绪后执行 `apply`。系统插件（definitions、nodes、runtime、runStore、server、clientModules 等）与功能插件（节点、触发器、UI）走的是同一套加载过程。
4. 服务就绪后，`flowx-definitions` 读 workflow 目录的 TS 文件、转译并登记进 DB，然后发出 `flowx/definitions-changed`；`flowx-client-modules` 扫出各插件的客户端入口，生成浏览器启动清单；需要 definition 的插件（如 `flowx-schedule`）在 apply 时扫描当前定义并订阅 `flowx/definitions-changed`。**所有插件 apply 完成后**，host 才调用 `ctx.workflows.recover()` 扫描非终态 run 并按 §4.6 恢复（节点插件可能排在 `flowx-runtime` 之后，提前恢复会把还打开的步骤误判为 `NODE_NOT_FOUND`）。
5. 若一个节点插件都没有：`ctx.nodes` 为空；不带 `ctx.call` 的纯 TS 工作流仍可创建和跑完；`ctx.call('x')` 得到 `NODE_NOT_FOUND`。

### 4.2 定义的注册

1. `flowx-definitions` 读取 `workflows/*.ts`，转译成 JS artifact；校验有 `id`、能转译、export 的是合法定义、schema 是 Zod。转译/导出/schema 不合法的定义不登记并明确报错。
2. 计算 artifact 的 content hash 作为 revision，把 id、revision、sourceHash、artifact、元数据写进 DB。
3. 同一内容同一 revision；改了内容出新 revision。当前 revision 指向最新，旧 revision 和 artifact 继续保留给引用它的未结束 run。
4. 类型检查：把已启用节点的 `types` 合并生成工作流目录下的 `flowx-env.d.ts`，用 `tsc` 检查。诊断展示给作者，**不阻塞登记**；运行时 schema 校验才是门禁。
5. 画布保存：`PUT /api/workflows/:id/graph` → `SqliteDefinitions.saveGraph` 校验图拓扑后，把 `defineGraphWorkflow` 的 TS 源写到既有 graph 定义的 sourcePath（新 id 为 `<workflowDir>/<id>.ts`），再走 `registerSource` 的编译/登记路径并发出 `flowx/definitions-changed`；编译失败回滚文件，非法拓扑在写入前拒绝；已有手写 TS 工作流不允许被画布保存覆盖。

### 4.3 Run 的状态与 journal

每个 run 只有一份 append-only journal（有 `seq` 在 run 内单调递增）。runtime 是唯一写入者，插件和 workflow 脚本都不能直接写 journal。事件：

| type | 关键字段 |
|---|---|
| `run/created` | definitionId, revision, input, trigger? |
| `step/started` | callIndex, node, effect, input, inputHash, attempt, graph? |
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

`graph` 是图形解释器通过 `ctx.call(name, input, { graph })` 传入的可选定位元数据：`{ nodeId, loops?: [{ nodeId, kind: 'loop' | 'foreach', index, total }] }`（`loops` 从外到内）。runtime 校验其形状并把它拷贝进该 call 的所有 step 事件；它不参与 `inputHash` 和重放比对，只供运行历史把步骤映射回画布节点和循环轮次。`flow.loop` / `flow.foreach` 本身仍不写 step 事件，历史里的循环状态由循环体步骤的 `loops` 帧还原。旧 run 可以没有该字段。

**状态（由 journal fold 得出，按以下顺序判断）：**

1. 有 `run/completed` → `completed`；有 `run/failed` → `failed`；有 `run/cancelled` → `cancelled`。三者是终态，一旦写入不再接受任何追加。
2. 最近一条 `run/*` 事件（不计 `step/*`、`wait/*`）是 `run/interrupted` → `interrupted`。
3. 最新 step 记录是 `step/waiting`，且它的 waitId 没有 `wait/resolved` → `waiting`。
4. 其余 → `running`（包括刚 created、有打开的 step、wait 已 resolve 等待继续）。

| 从 | 条件 / 事件 | 到 |
|---|---|---|
| running | 脚本正常返回且输出合法 | completed |
| running | 未捕获错误，或输出 schema 不合法 | failed |
| running | 节点 `suspend` → `step/waiting` | waiting |
| waiting | `resume` 合法 → `wait/resolved` | running（等 drive 继续） |
| running | `cancel` | cancelled（立即终态，晚到的 step 结果丢弃） |
| waiting | `cancel` | cancelled（wait 永久失效） |
| running | 崩溃后恢复，打开的是 `external` step | interrupted（等人 retry） |
| interrupted | `retry` → `run/retried` | running |
| interrupted | `cancel` | cancelled |
| running | 崩溃后恢复，打开的是可自动重试的 step（§4.6） | running（自动 attempt+1） |

**写入不变量（实现必须保证）：**

- **每 run 一个 driver。** `start`、`resume`、`retry`、启动恢复只做“在 per-run 串行区里校验状态并追加事件，然后调用 `ensureDrive(runId)`”，不自己执行脚本。runtime 为每个 run 至多跑一个 driver loop；重复唤醒只会让现有 driver 再 fold 一次，不会有两个 driver。第一版一个 host 独占数据目录，进程内 single-flight 就够。
- **每次追加都是条件写。** 在一个 per-run 事务里重读当前状态（以及需要时的 callIndex / attempt），只有仍然匹配才 append。driver `await node.execute` 期间不持有事务或 journal 锁，所以 `cancel` 可以在节点执行中追加 `run/cancelled`；节点晚到的结果因状态不再匹配而被丢弃。所有入口（start / resume / cancel / retry / recovery）走同一套串行校验，并发的两次 resume 只有一次能成功。
- **终态不可变。** 终态事件写入后，driver 与请求入口都拒绝再追加；fold 以最先写入的终态为准。
- **一个 run 同时至多一个未结算的 `ctx.call`、至多一个未 resolve 的 wait。**

### 4.4 驱动、重放与并发

driver 把 journal fold 成状态后，**从头重新执行**这个 run 固定 revision 的 artifact 的 `run(context)`。脚本内用一个从 1 开始的计数器：

每遇到 `ctx.call(nodeName, input, options?)`（`options.graph` 只是上述 journal 定位元数据，不参与 `inputHash`）：

1. 领取下一个 `callIndex`。
2. 查 journal 里这个 callIndex 的最新记录（最大 attempt）：
   - `completed` → 直接返回记录的 output，**不调用节点**；
   - `failed` → 抛出记录的错误（脚本可 catch）；
   - `waiting` 且已 `wait/resolved` → 返回 resolve 的 payload 作为输出，并补记 `step/completed`；
   - `waiting` 未 resolve → 停止本次 drive，run 保持 waiting；
   - `started` 无结果 → 走崩溃恢复（§4.6）；
   - 没有记录 → 真正调用节点（第 3 步）。
3. 真正调用：先对 input 做规范 JSON 序列化算 `inputHash`；`ctx.nodes.get(name)`（没有 → 追加 `step/failed`，code `NODE_NOT_FOUND`，抛给脚本；节点类型缺失时没有 started）；按 schema 校验 input（不过 → `step/failed`，`SCHEMA_VALIDATION`）；追加 `step/started`（含 effect 快照 / inputHash / attempt / 可选的 graph 定位）；`await node.execute(input, exec)`；校验 output 并追加 `step/completed`，或追加 `step/failed` 并把错误抛给脚本；`exec.suspend(payload)` 则追加 `step/waiting` 并结束本次 drive。若节点返回时 run 已被 cancel 或状态已变，结果丢弃，不追加。
4. 重放比对：每个已有 callIndex 的最新 step 记录的 `node` 名、`inputHash` 要和现在这次调用一致，不一致 → `DETERMINISM_VIOLATION`。脚本正常返回或抛出未捕获错误之前，必须已经历过日志里已有的全部 callIndex；否则同样按 `DETERMINISM_VIOLATION` 失败（追加 `run/failed`，不追加 `run/completed`），避免脚本换了一条不调用节点的分支就带着旧日志“成功”。

脚本正常返回 → 按 output schema 校验后追加 `run/completed {output}`；抛未捕获错误 → 追加 `run/failed`。**已完成的调用重放时不会重跑节点**；每次驱动既有“读日志对齐”，也有“向前推进”。挂起、恢复、崩溃重试共用这一个循环。

**单在途的强制**：driver 在 `ctx.call` 发起后、结算前再次收到 `ctx.call`，或脚本结束时仍有未结算的调用，都报 `CONCURRENT_CALL` 并让 run 失败。不支持 `Promise.all`。

### 4.5 挂起与恢复（人工确认）

1. 节点在 `execute` 里 `exec.suspend(payload)`：追加 `step/waiting {callIndex, node, attempt, waitId, payload, responseSchema}`，run → waiting，结束驱动。`payload` 是给外界看的内容（问题、卡片、待确认缺陷），必须是 JSON。`responseSchema` 是节点 output Zod schema 的 JSON Schema 快照，供等待视图渲染/校验应答；等待视图也能从 `listWaits` / `getWait` 拿到它。
2. `exec.suspend` 用内部控制流信号实现：调用后不返回（类型 `never`），节点不能捕获它。**resume 时不会继续执行节点的 `execute`**；外部提交的 payload 直接作为这次 `ctx.call` 的输出。要么第一次执行时就“发送并 suspend”，要么把“发送”和“等待”拆成两个节点调用。
3. 外部（UI 的等待插件、IM 回调 trigger 插件等）调用 `ctx.workflows.resume(waitId, payload)`：在 per-run 串行区里确认 wait 存在、未 resolve、run 仍 waiting，按 `responseSchema` 校验 payload；通过则追加 `wait/resolved {waitId, payload}`，fold 后状态变 running，唤醒 driver 后立即返回（不等待 run 跑完）。校验不过或 wait 不合法 → 报错，不写事件。
4. 重放到那个 callIndex 时，`ctx.call` 直接返回该 payload 作为输出，补记 `step/completed`，脚本继续。若在 `wait/resolved` 之后、drive 之前崩溃，恢复流程照常从日志继续。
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
- `interrupted` 不自动重试。`retry(runId)` 仅在该状态合法（否则 `INVALID_STATE`）：要求节点类型存在，追加 `run/retried`，唤醒 drive，用**原来的 definition revision** 再执行那个 call 的下一次 attempt。completed 的调用照常复用。`retry` 不换 revision；要改脚本就 `start` 一个新 run。
- `interrupted` 可以 `cancel`。`failed` / `completed` / `cancelled` 是终态，不可 retry；失败后要再跑就新起 run。

**没有自动的整 run 重跑**。`attempt` 只针对「同一 call 因中断而重试」；脚本自己 catch 后再次 `ctx.call` 是**新的 callIndex**，不是 attempt。没有 exactly-once：外部动作可能已发生但日志未落盘；external 节点应使用 `idempotencyKey` 让外部系统去重，人工 retry 前也自行判断。

### 4.7 触发器、子流程、取消

- **触发器声明**是 workflow definition 的一部分（`definition.triggers`）。图形工作流里的 `trigger.schedule` / `trigger.manual` 节点会被编译成 trigger 描述（type 去掉 `trigger.` 前缀）；手写 TS 也可以在 `defineWorkflow` 上直接给 `triggers`。`trigger.*` 节点永不进入步骤链，执行图时总是被跳过。
- **触发器的启动者是 host 插件**：`flowx-schedule` 扫描 definitions 的 `trigger.schedule`，用 Croner 按 `config.cron`（5 段或 6 段，支持 `timezone`）建立任务；到点调用 `ctx.workflows.start(definitionId, config.input ?? null, { trigger: { type:'schedule', definitionId, triggerId } })`。它监听 `flowx/definitions-changed`（启动时及画布 API 保存后）重建任务，旧 cron 先 stop。`trigger-webhook` 仍是 host 配置的独立入口：为每个 hook 注册一条 public POST 路由，把请求转成 `start` / `resume`。基础发行版不注册任何业务节点；`trigger-webhook` 和 `flowx-schedule` 都是可选的独立插件。
- **自动触发开关**由 `PUT /api/workflows/:id/triggers` 接收 `{ enabled: boolean }`。SQLite 表 `disabled_workflow_triggers` 仅记录关闭的工作流 ID，默认开启。开关独立于定义版本，修改时不写 TS，不重排定时器。定时器每次触发先检查开关，保留已有的在途记录。运行时在写入 journal 之前拒绝已关闭工作流的新自动启动请求（`INVALID_STATE`）。触发器插件调用 `start` 需提供 `trigger` 元数据。省略该参数的直接调用、`manual`、`workflow` 和已有运行的恢复不受影响。Webhook 的 start 入口关闭时返回 409，resume 仍可用。
- **手动执行和子流程调用跳过触发器**：UI 的“手动运行”和 `POST /api/runs` 直接走 `ctx.workflows.start(..., { trigger: { type:'manual', source:'http' } })`，不会调用任何触发器插件，也不会执行画布里的 `trigger.*` 节点。`workflow.call` 节点同样直接 `start` 子工作流，记录 `trigger: { type:'workflow', parentRunId, parentCallIndex, node:'workflow.call', definitionId }`；子工作流自己声明的 schedule/webhook 触发器不会被激活。正常自动运行则是由触发器插件带着自己的 `trigger` 元数据调用 `start`。
- `run/created.trigger` 记录来源；`RunView.trigger` 原样暴露（run 快照列表/详情/UI 都能看到本次是 manual、schedule、webhook 还是 workflow 调用）。
- **`workflow.call` 子流程节点**（`flowx-workflow-call` 插件，node 类型 `workflow.call`）：输入 `{ definitionId, input? }`，同步等待并返回 `{ runId, status:'completed', output }`。子 run id 由父 run 的 `idempotencyKey`（`<runId>:<callIndex>`）sha256 派生为 `sub-<hash>`，因此节点 effect 是 `idempotent`：父 run 崩溃恢复自动重试同一 callIndex 时，节点先找到并复用已存在的子 run，不会重复创建。子 run `failed` → 父节点抛 `SUBFLOW_FAILED`；子 run `cancelled` → `SUBFLOW_CANCELLED`；`interrupted` → `SUBFLOW_INTERRUPTED`。父 run 被取消时节点会取消还在等待/运行的子 run。子 run 等待人工确认时父 run 保持 `running`（占用该在途 call），等待子 run 被 `resume` 后继续。`StartOptions.runId` 为这种确定性 id 提供入口，已存在同 id 的 run 时 `start` 报 `RUN_ALREADY_EXISTS`。
- 触发器只把外部事件变成 start / resume；重复的外部事件可能起多个 run，去重是 trigger 自己的职责（用它自己的存储或节点记外部事件 id）。`flowx-schedule` 另外跟踪每个 schedule trigger 的 in-flight run：它启动的 run 还在 `running` 或 `waiting` 时，后续 tick 会跳过（不堆叠定时运行）；run 进入终态（`completed` / `failed` / `cancelled` / `interrupted`）后才允许下一个 tick 启动新 run。手动运行和子流程调用不受这个 in-flight 限制，也不会被 schedule 视为在途。
- **取消** `cancel(runId, reason?)`：running / waiting / interrupted 可取消，追加 `run/cancelled` 并向当前节点 `signal.abort()`；终态之后取消是 no-op。run 立即进入终态，正在执行的节点晚到的完成/失败/挂起记录全部丢弃。协作式取消，不撤销已发生的外部副作用；等待中的 run 被取消后 wait 永久失效。
- **并发**：第一版只有一个在途 call（§3.7、§4.4）。需要并行就在一个节点插件内部并发，一次 call 返回全部结算结果；不引入 run 内多 call 并发。父子多个 run 仍各自拥有独立 driver，所以父 run 等待子 run 时子 run 可以正常执行、等待和恢复。

### 4.8 客户端启动与视图

1. 宿主启动后，`flowx-client-modules` 收集已启用插件的 `client` 入口，生成启动清单（插件 name、带 `?rev=` 的入口 URL、revision）和 SSE 地址 `/flowx/client-events`。客户端依赖就是模块导出的 `inject` 声明的服务，没有单独的依赖/预加载字段。
2. `GET /` 返回**固定 HTML 壳**（挂载点 + script 标签 + import map + `window.__FLOWX_BOOT__ = {...清单...}`），不渲染任何业务内容——没有 SSR，也没有 hydration。import map 把 `react` / `react-dom` / `react-dom/client` / JSX runtime 映射到 `/flowx/vendor/react.js`（同一份 React 实例）。
3. 浏览器（或 Tauri 的 WebView，加载同一地址）加载 client kernel（插件加载、service/inject、effect、slots、事件、按 revision 热重载），再加载清单里的客户端插件 module，随后订阅 `/flowx/client-events`。
4. 各客户端插件 `apply(clientCtx)`：向 slots 注册视图；需要数据时 fetch host 的 JSON API（runtime 等 host 插件提供 run 快照、waits、resume 等接口）。`ctx.slots.register(slot, view)` 是 effect：注册归属当前插件 fiber，卸载时撤销；slot 名和 props 契约由定义它的 UI shell 拥有，注册不存在的 slot 会报错。视图函数可返回 DOM Node、字符串、数组或 `{ node, dispose }`，切换页面或插件卸载时会调用 `dispose`（React root 用它在卸载时 `unmount()`）。第一方 `ui-workbench` 是深色节点画布编辑器：从 `GET /api/workflows` 读 `graph`，从 `GET /api/nodes` 读节点/触发器元数据（含 `builtin`、`plugin` 来源，`description`、`help`）和配置 schema；节点面板、节点卡片、属性面板都显示 `[built-in]`/`[plugin]` 与插件名；节点卡片按输出端口渲染（普通节点一个，`flow.if` 是/否，`flow.loop` / `flow.foreach` 循环体/完成），支持拖动节点和合并连线。所有交互遵守[画板连线规则](canvas-connections.md)。空闲出口旁常显「＋」。悬停连线或其出口时，「＋」显示在曲线中点，随节点位置和画板变换同步更新。点击「＋」和从出口拖到空白处松手共用步骤选择器。空闲出口追加步骤，已连接出口插入步骤并接回原下游，取消不改草稿。插入条件时两路均接回原下游，循环和迭代通过完成出口接回，循环体仍需配置。多个触发器的共同首步骤保持一致。节点列表和设置面板按需打开，关闭后画板恢复全宽。每个出口至多一条线，同一入口可以汇入多条线。编辑时独立节点也可主动连线，连线只能从输出端口拖向其他节点的输入端口。拖动开始时点亮所有可用入口，在 18 px 屏幕距离内吸附到入口圆心，松手时重新检测端口。改接只替换同一出口的目标，取消时保留原线，双击线段删除。编辑态预览和成线按输出端口使用同色，悬停或选中线段只高亮端口。未连接端口显示黄色，连接后两端缩小，悬停时放大并保持空心。卡片按节点或触发器 schema 的 required 列表即时提示缺失字段；右侧属性面板只放标题和字段表单，长说明统一收进标题旁的 `?` 弹出层（触发器、内建节点、第三方节点同一套样式与交互）；未知/对象/数组和并集字段既接受 JSON 也接受整串 `{{node.path}}` 模板（`flow.loop.count` 因此既能填数字也能填变量）；保存时 `PUT /api/workflows/:id/graph`（服务端写生成 TS、编译、bump revision 并让 schedule 重排），执行历史面板通过 `POST /api/runs`、`GET /api/runs` 和 SSE 刷新，手动运行跳过触发器。普通 TS 工作流（`graph:null`）在画布中提示“TS 脚本工作流”但仍可手动运行。运行历史复用同一画布：通过 `GET /api/runs/:runId` 取 `{ run, events, workflow }`，其中 `workflow` 按 run 固定 revision 取快照；按 `step/*` 事件（含可选的 `graph.nodeId` / `graph.loops`）还原节点状态、实际输入输出、循环轮次和上一步上下文。进入默认全览，底部播放条按 journal 顺序播放 / 暂停 / 上一步 / 下一步 / 调速；回放或选中步骤时，用图拓扑、目标步骤的循环帧和已记录的 `flow.if` 结果重建相邻步骤实际经过的边（例如循环体 `hello → repeat → hello`），叠加流动虚线、高亮路径和移动光点；时间线对旧 run 或 TS 工作流仍可展示步骤详情，但不猜测画布映射。
5. UI shell（首方 view plugin）定义布局、左侧导航与 slots（`main` 工作流页、`plugins` 插件页，其它 slot 可按需扩展），其它 view plugin 把视图放进 slot；`ui-shell` 提供 `shell` 客户端服务（`activeView()`、`navigate(id)`、`registerPage({ id, label, icon, order }, view)`）。`registerPage` 为调用方插件定义并注册一个归它所有的 `page:<id>` slot、添加导航项；插件卸载时一起移除（调用方需 `inject: ['slots', 'shell']`）。`ui-plugins` 注入 `shell` 后再注册 `plugins` slot，避免依赖插件加载顺序。`ui-plugins` 从 `GET /api/plugins` 展示系统 / 外部 / 数据目录插件和状态（运行中 / 待重启 / 未启用，以及「热重载」或「需重启」），通过 `POST /api/plugins/install/local`（目录选择上传或 host 路径）和 `POST /api/plugins/install/git` 安装；仅含 client 入口且启用的插件会立即热加载，其余显示 `<dataDir>/plugins` 位置与待重启提示。没有 view plugin → 空壳；没有任何视图写死在宿主里。
6. `ui-shell` 把左侧可折叠的子导航容器作为 `main` 视图的 `navigation` 属性传入。`ui-workbench` 在这里列出画布工作流和 TS 脚本。点击「添加工作流」直接保存并打开带默认名称的工作流，自动选中顶栏名称。已有草稿改动时，工作台内的对话框提供保存并继续、放弃或取消。顶栏支持就地改名，回车或失焦提交，Esc 取消。编辑页右上角提供执行历史、自动触发开关和手动运行。工作流 API 返回当前开关状态 `triggersEnabled` 和 `hasExternalTrigger`，后者根据触发器注册表中指向该工作流的 start 入口判定。存在非手动触发器或上述外部入口时显示开关。执行历史弹层列出运行记录，显示最新一次的日志和人工操作，点击记录进入回放。底部工具栏合并缩放、适应画布、手型工具和添加节点，存在草稿改动时显示保存按钮。
7. `PUT /api/workflows/:id/title` 接受非空 `title`，在 SQLite 的 `workflow_titles` 按工作流 ID 保存显示名称。当前定义查询优先显示该名称，指定 revision 的查询保留历史标题。改名不会重写手写 TS 或重排定时器。下一次保存画布时，生成的工作流源码写入新名称并清除覆盖记录。
8. `GET /api/runs?definitionId=<id>&overview=1` 一次读取运行列表，返回当前工作流的 `runs` 以及所有工作流的 `overview`。每项包含 `id`、`triggersEnabled`、`status` 和 `nextRunAt`。同一工作流有多个在途运行时，运行中优先于等待中，无在途运行时状态为 null。可选的 `flowx-schedule` 服务通过 Croner 的 `nextRun()` 取得各定时器的计划时间，排除在途的定时器后取最早时间。关闭自动触发或没有可用时间时返回 null。工作台通过 SSE 事件和两秒轮询同步列表，局部更新状态行，时间按浏览器本地时区展示。

6. 实时更新用 SSE（`GET /api/events`：`hello` 后每个 run 事件发 `run-event` 摘要；无 Last-Event-ID 回放，重连后拉快照），UI 保留约 2 秒轮询作兜底。刷新页面后重新从 host 读取 workflow/run 快照。
7. 客户端插件只管展示和把用户操作转成 host API 调用；权限和数据都在 host 的 HTTP 层。没有第二套桌面客户端代码。
8. 客户端热重载：`flowx-client-modules` 把每个 `client` 入口及其子模块的内容 hash 作为 revision，轮询到变化或热安装 `upsert` 时通过 SSE `modules` 推送完整清单。client kernel 比较 revision，只卸载并重新 import/apply 变化的插件及依赖它的插件（它 `inject` 的服务由 affected 插件提供，或它的视图注册在 affected 插件定义的 slot 中）；无关插件保持运行。旧 context 的 effect 清理会撤销服务、slot、视图、监听和定时器；新的 import URL 带 `flowxReload` 参数避免模块缓存。替换会重置该插件的 React 状态；加载/启动失败在页面右下角显示错误条。任何有 `client` 入口的插件（包括混合插件）都会热重载其浏览器侧；`hotReloadable` / 热安装只对仅含 `client` 入口的插件为 true，host 侧插件不热重载，插件页对含 host 入口的插件显示「需重启」，安装接口返回 `restartRequired:true`。外部示例 `examples/external-plugins/flowx-nav-test` 使用 `registerPage` 和共享 React，验证导航页注册与热重载。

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
- 启动时：选好平台应用数据目录作为 flowx 数据目录 → 在 `127.0.0.1` 的临时端口启动 host → 等 health 就绪 → WebView 打开这个地址。启动令牌的处理见 §5.3。退出 App 时停掉 host。
- Tauri 只提供窗口和可选的原生能力（托盘、通知）。界面全部是同一份客户端插件；业务全部走同一个 HTTP API/SSE。**没有桌面专用后端或 UI。**

**服务器：网页**

- 用同一个 host 可执行文件作为服务运行，配置数据目录、监听地址（例如 `0.0.0.0:8787`）、插件与 workflow 目录、认证配置。用户用浏览器访问该地址得到网页。
- 不需要消息队列、Redis 或额外服务；单 host 进程 + 数据目录即可。TLS 交给反向代理或选配的 server 插件。同一时间只有一个 host 进程使用数据目录。
- 没有“服务器版”构建；服务器部署只是启动参数和访问控制不同。

### 5.3 访问控制与信任边界

- `flowx-server` 默认只监听 `127.0.0.1`，并默认要求访问令牌：host 每次启动生成令牌；用带令牌的地址首次打开后写入 HttpOnly、SameSite=Strict 的 cookie，脚本也可用 `Authorization: Bearer`。打印出来的 URL 里就带令牌。令牌可在 server 插件配置里固定（`token`）。`tokenRequired: false`（或 `trustProxy: true`）关闭内置 token 门：此时有 access check 插件就由它们鉴权，没有就等价于信任前置代理。`ctx.server.addAccessCheck` 是认证插件的挂载点；`flowx-auth` 用这个钩子实现单用户密码登录（§3.4）。`RouteOptions.public` 只给登录、webhook 这类自己校验凭据的端点。第一版只有一个用户身份，不做角色、权限模型或多租户。
- **访问 = 代码执行权限**：插件和 workflow 是在 host 进程里运行的可信 TS 代码，没有沙箱。能写数据目录、装插件或改 workflow 的人等价于能在这台机器上执行代码。只装可信插件；server 的认证只保护 API，不是沙箱。
- 凭据走环境变量或 secret/credential 插件，不写在插件 config 里。监听地址、存储路径、公开 URL、启用的插件清单是 host 配置。

### 5.4 版本与持久化

- SQLite 数据库有 schema 版本（`PRAGMA user_version`，当前 `FLOWX_SCHEMA_VERSION = 1`）：`openFlowxDatabase` 打开时把旧版本向前迁移，遇到比本 host 新的版本直接拒绝；journal 事件以 `type` 解释，新增字段保持向后兼容。数据目录不跨不同 host 共享。
- **run 固定 definition revision**：编辑定义不影响旧 run；旧 artifact 在仍有未结束 run 引用时保留。
- **不固定节点插件版本**：`version` 只作展示/诊断，没有 semver 求解、lockfile、兼容矩阵。run 里已完成并写进日志的调用永远复用 output，不再执行节点；还没完成的调用使用当时已安装的节点实现与 schema。崩溃后的自动重试要同时满足 `step/started` 的 `effect` 快照和当前节点定义都允许（§4.6）。插件升级/卸载导致的差异按上述规则兜底，剩下的用 `NODE_NOT_FOUND`、`SCHEMA_VALIDATION`、`DETERMINISM_VIOLATION` 等明确报错。
