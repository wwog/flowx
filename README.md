# flowx

flowx 是一个可插拔的工作流平台：插件提供节点和 UI，用户可以用 TypeScript 写工作流，也可以在深色节点画布里用节点编排带条件分支、循环的工作流；host 用 append-only journal 负责执行、等待、恢复和重放。

架构见 [docs/architecture.md](docs/architecture.md)。本文件记录**已经落地的是什么、怎么运行、还差什么**。

![flowx 深色节点画布工作台：成都天气播报工作流，左侧节点画布，右侧可添加节点](docs/screenshots/flow-editor.png)

手动运行后（输出、步骤日志和定时/手动触发器来源）：[flow-editor-run.png](docs/screenshots/flow-editor-run.png)。

系统内置 `bash` / `flow.if` / `flow.loop` 节点示例（**Bash · 条件 · 循环**）：[flow-editor-official.png](docs/screenshots/flow-editor-official.png)，手动运行后：[flow-editor-official-run.png](docs/screenshots/flow-editor-official-run.png)。
节点属性面板的说明统一收在标题旁的 `?` 弹出层：[flow-editor-help.png](docs/screenshots/flow-editor-help.png)。

运行历史复用同一张画布：点顶栏 **运行历史**（或运行面板里的 **历史画板**）进入后默认是全览——节点上标出状态、执行次数、实际输入/输出和循环轮次，右侧是这次运行的步骤时间线；选中节点或步骤可以查看模板解析后的输入、输出 / 错误 / 等待 payload、尝试记录和上一步上下文。底部播放条支持从第 1 步开始按 journal 顺序播放、暂停、上一步 / 下一步、调速和回到全览；回放或选中步骤时，会沿该步骤实际经过的边（包括循环体回到循环节点的回边）播放数据流动画——高亮路线、流动虚线和移动光点；画布显示的是该 run 固定 revision 的图快照，不是当前编辑中的图。

运行历史全览：[flow-editor-history.png](docs/screenshots/flow-editor-history.png)；选中步骤后的上下文详情：[flow-editor-history-step.png](docs/screenshots/flow-editor-history-step.png)。

左侧导航与插件页面：[flow-editor-plugins.png](docs/screenshots/flow-editor-plugins.png)；循环回放的数据流动画：[flow-editor-history-flow.png](docs/screenshots/flow-editor-history-flow.png)。

## 快速开始

要求 Node.js 26+ 和 pnpm。

```bash
pnpm install
pnpm flowx
```

`pnpm flowx` 用仓库根 [flowx.config.json](flowx.config.json) 启动 host（节点全部来自 `plugins/` 下的内置系统插件，没有示例节点插件；示例工作流来自 `examples/basic/workflows`）。它会打印类似下面的地址：

```
http://127.0.0.1:8787/?flowx_token=...
```

打开这个地址即可进入**节点画布工作台**。令牌首次使用后变成 HttpOnly cookie；之后也可以在 curl 等工具里用 `Authorization: Bearer <token>` 调 API。

### 怎么测试

1. `pnpm install && pnpm flowx`，打开终端打印的带 `flowx_token` 的 URL（默认 `http://127.0.0.1:8787/?flowx_token=...`）。
2. 顶栏选择 **成都天气播报**。画布上应看到 `定时触发 → 获取成都天气` 两个节点；右侧是「可添加节点」，可以拖节点、拖端口连线、编辑配置和保存。普通节点最多一条出边；条件判断有「是/否」两个输出端口，迭代和循环有「循环体/完成」两个输出端口；多条线可以汇合到同一个节点。所有步骤都必须能从入口到达，否则保存返回 `INVALID_GRAPH`。节点面板、画布节点卡片和属性面板都会标出 `[built-in]`（或第三方节点的 `[plugin]`）以及提供节点的插件名，例如天气工作流里的 `bash` 节点来自 `flowx-node-bash`。节点说明不堆在属性面板里，点标题旁的 `?` 查看。
3. 点 **手动运行**：系统节点 `bash` 会执行 `curl` 请求 `wttr.in`；运行面板显示 bash 结果 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`，`stdout` 是一行天气文本（例如 `Chengdu: 🌦️  +5°C`）。手动运行记录的 `trigger.type` 是 `manual`，**跳过 `trigger.schedule` 节点**。
4. 定时触发：成都天气的 `trigger.schedule` 默认 `* * * * *`（Asia/Shanghai 时区，每分钟一次）。保持 host 运行，最多等一分钟，运行列表会多一条 `trigger` 为 `{"type":"schedule",...}` 的 run，输出同样在 `stdout` 里。想更快可以在画布里点 `定时触发` 节点把 cron 改成 `* * * * * *`（6 段含秒）并保存。
5. 顶栏选择 **Bash · 条件 · 循环**（`official-demo`）：画布上是 `手动触发 → 循环 3 次`，循环体的 `打印轮次` 会连回循环节点；循环完成后走 **检查循环次数**（`flow.if` 的「是」分支到「循环完成」，「否」分支到「次数异常」）。点手动运行，运行面板输出 `echo "循环完成，共 3 轮"` 的 bash 结果；步骤日志里能看到 3 次 bash、一次 flow.if 和最后的 bash。这就是系统节点 `bash` / `flow.if` / `flow.loop` 的端到端示例。运行完成后点 **运行历史 / 历史画板**：全览里 `打印轮次` 显示 3 次执行和 3/3 轮，`次数异常` 保持“未执行”；播放时只按 journal 的顺序逐步点亮节点，选中步骤可看实际 command、输出和上一步（例如第 2 次执行的上一步是第 1 次执行）。
6. 左侧导航点 **插件**：可以看到系统插件（`pluginDirs`）和数据目录插件（`<dataDir>/plugins`）及其运行中 / 待重启 / 未启用状态。可以从 **本地文件夹**（浏览器目录选择，或 host 本机路径）或 **Git 仓库** 安装：安装会校验 `plugin.json` 及入口文件，复制到数据目录下的 `plugins/<name>`，并提示重启 `flowx` 后加载；配置了 `enabledPlugins` 时还需要把插件名加入启用名单。安装不会运行 `npm install` 或构建脚本。
7. `workflow.call` 节点用于工作流调用工作流；被调用工作流直接 start（`trigger.type = "workflow"`），同样**跳过它自己的触发器**。参见 [tests/workflow-call.test.ts](tests/workflow-call.test.ts)。
8. 命令行测试：`pnpm test`、`pnpm typecheck`。API 级别可直接 `curl`（例如 `curl -H "Authorization: Bearer <token>" http://127.0.0.1:8787/api/workflows`）。

示例工作流在 [examples/basic/workflows](examples/basic/workflows)（`hello`、`confirm-demo`、`bugfix-demo`、`chengdu-weather`、`official-demo`），全部只使用系统节点或纯 TS。`examples/basic/plugins/` 示例节点插件已删除；系统节点插件在 `plugins/flowx-node-bash`、`plugins/flowx-node-flow`、`plugins/flowx-node-human` 和 `plugins/flowx-workflow-call`，实现分别在 `packages/node-*` 和 `packages/workflow-call`。示例数据写到 `.flowx/data`，删掉即可重置。

```bash
pnpm test        # node:test，99 个集成/单元测试
pnpm typecheck   # tsc --noEmit
```

## 现在的实现范围

| 包 / 插件 | 内容 |
|---|---|
| `packages/kernel` | 自写的 Context / Service / `ctx.provide` / `inject` / fiber-effect / 事件 / 插件 config 校验；provider 消失时 consumer 卸载，恢复后重新 apply |
| `packages/sdk` | `defineNode`、`defineWorkflow`、`defineGraphWorkflow`/`analyzeWorkflowGraph`/`runWorkflowGraph`（分支 `flow.if`、迭代 `flow.foreach`、循环 `flow.loop`、合并、`{{input}}`/`{{nodeId.path}}`/`{{loop.index}}` 模板）、Zod 重导出、`NodeCalls` 类型表、`ctx.call` 类型（可选的 `{ graph }` 调用定位元数据）、错误序列化 |
| `packages/runtime` | nodes 注册表、TS → artifact 编译与 revision、Sqlite definitions（含 `saveGraph` 写回生成 TS）、类型环境生成 + tsc 诊断、drive/replay、wait/resume、cancel、retry、崩溃恢复、determinism 检查 |
| `packages/run-store-sqlite` | `run_events` append-only journal（条件写由 runtime 串行区 + 事务保证） |
| `packages/blobs` | 内容寻址的本地 blob 存储 `LocalBlobStore`；`flowx-blobs` 插件提供 `ctx.blobs`；runtime 在存在 `ctx.blobs` 时把超过阈值（默认 32 KiB）的顶层事件 payload 外置并透明还原 |
| `packages/triggers` | 触发器描述注册表 `ctx.triggers`（`flowx-triggers` 提供） |
| `packages/schedule-trigger` | `flowx-schedule` 插件：按 definition 里的 `trigger.schedule` 节点 cron 自动 start，definition 变化时重排 |
| `packages/workflow-call` | `flowx-workflow-call` 插件：`workflow.call` 节点，工作流调用工作流，跳过被调用方触发器 |
| `packages/node-bash` | `flowx-node-bash` 插件：系统内置 `bash` 节点（`bash -lc`，stdout/stderr/exitCode/timeout/env/cwd，effect=external） |
| `packages/node-flow` | `flowx-node-flow` 插件：系统内置控制流节点 `flow.if`（条件判断，9 种比较运算）、`flow.loop`（按 count 循环，count 支持变量）和 `flow.foreach`（按 items 数组迭代） |
| `packages/node-human` | `flowx-node-human` 插件：内置 `human.confirm` 人工确认节点（基于 `suspend` / `resume`，输出 boolean） |
| `packages/auth` | 可选单用户密码认证插件 `flowx-auth`（通过 `ctx.server.addAccessCheck` 钩子工作） |
| `packages/server` | 原生 `node:http` 路由（含 `:param` 和 `*` 通配、静态前缀 `server.static`）、JSON body、HttpResult、SSE `openSse`、访问令牌 + cookie、`tokenRequired`/`trustProxy`、`public` 路由与 access check 钩子 |
| `packages/api` | `/api` JSON 路由、`/api/workflows` 画布读写、`/api/nodes` 节点面板元数据（含 `builtin`、`plugin` 来源）、`/api/events` SSE、`/api/triggers`；run 详情带该 run 的 definition revision 快照（见下） |
| `packages/client-kernel` | 浏览器 ESM 内核：service/inject、effect、slot registry、启动清单加载 |
| `packages/host` | 配置读取、插件文件夹发现（含 `<dataDir>/plugins` 自动发现）与 `plugin.json` 校验、服务注入、`startHost()` 启动入口、CLI |
| `packages/plugin-manager` | `flowx-plugins` 插件：`/api/plugins` 目录与安装 API；系统/数据目录插件列表、本地路径/文件夹上传/Git 克隆安装、清单校验、冲突检测、安装到 `<dataDir>/plugins` |
| `plugins/flowx-*` | 系统插件的标准文件夹包装（nodes、definitions、runtime、run-store-sqlite、server、client-modules、api、blobs、triggers、auth、schedule、workflow-call、node-bash、node-flow、node-human、plugins） |
| `plugins/trigger-webhook` | 把 webhook POST 转成 `workflows.start` / `resume` 的触发器插件 |
| `plugins/ui-shell` / `ui-workbench` | 第一方客户端插件：深色外壳/slot 与左侧导航（工作流 / 插件），以及节点画布工作台（画布、节点面板与 `[built-in]`/插件来源标识、多端口分支/循环连线、模板/JSON 属性编辑、缩放平移、手动运行、运行日志、SSE + 轮询兜底）；运行历史复用画布做全览、节点上下文、按步骤播放和数据流动画 |
| `plugins/ui-plugins` | 第一方插件页面：系统/数据目录插件列表与状态、本地文件夹选择/本机路径安装、Git 仓库安装 |
| `examples/basic` | 5 个示例工作流（含 `official-demo`），全部使用系统节点或纯 TS，由根 `flowx.config.json` 加载；没有示例节点插件 |

已覆盖的运行时规则：

- 同一 run 单 driver、单在途 `ctx.call`；`CONCURRENT_CALL`、`DETERMINISM_VIOLATION`、`NODE_NOT_FOUND`、`SCHEMA_VALIDATION` 等错误码。
- `exec.suspend(payload)` 使用不可捕获的控制流信号，`resume` 不会再次执行节点的 `execute`；wait 的 `responseSchema` 是节点 output schema 的 JSON Schema 快照，resume 时用它校验。
- 崩溃恢复：`pure`/`idempotent` 自动 attempt+1；`external` 进入 `interrupted` 等 `retry`；retry 只授权一次新的 attempt；effect 快照和当前节点定义都安全才自动重试。
- 重放从脚本开头开始，已完成调用直接取日志；inputHash 用规范 JSON；脚本结束前必须消费完所有既有 callIndex。
- 取消即时终态并 abort 当前节点；晚到的完成/失败/挂起结果会被丢弃。
- 定义 revision 固定；改源文件只影响新 run；旧 revision 仍可按 id+revision 取到。
- `flowx-definitions` 启动时为工作流目录生成 `flowx-env.d.ts`（SDK 类型 + 已启用插件的 `types`）和 `tsconfig.flowx.json`，并跑 `tsc` 输出诊断；诊断不阻塞登记。编辑器可以直接选用这个 tsconfig。两个文件都是生成物，已 gitignore。
- **大 payload**：启用 `flowx-blobs` 时，事件的顶层字段（`input` / `output` / `payload` 等）JSON 超过 `blobThreshold` 会被存进内容寻址 blob 文件，journal 里只留 `{ "$flowxBlob": "<sha256>", "$flowxBlobBytes": <n> }` 引用。`get` / `list` / `listWaits` / `getEvents` / HTTP API 都返回还原后的值，重放同样透明；关闭该插件后没有 blob 引用写入。该 marker 形状是保留的。
- **SSE**：`GET /api/events` 先用 `event: hello` 握手，之后每个 `flowx/run-event` 发一条精简的 `event: run-event`（runId、seq、type、ts、callIndex、node）；连接有 15s 心跳，不保存 Last-Event-ID 回放，重连后客户端自己拉快照。工作台已用 EventSource，并保留 1.5s 轮询兜底。
- **触发器**：`flowx-triggers` 提供描述注册表；`trigger-webhook` 按配置注册可选的 public webhook 路由（`secret` / `secretEnv` 校验，`x-flowx-secret` 请求头或 `flowx_secret` 查询参数），只调用 `ctx.workflows.start` / `resume`，不实现外部事件去重。
- **图形工作流与触发器语义**：`defineGraphWorkflow` 把图定义成正常 workflow；`trigger.*` 节点只声明入口，不进入步骤链。`flow.if` 按配置的 `left/operator/right` 计算 `{ result: boolean }` 并走 `true`/`false` 边；`flow.loop` 只负责**按次数循环**：`count` 可填数字或 `{{node.path}}` 变量模板（解析后为非负整数，默认 1），重复 `body` 边后再走 `done`；`flow.foreach` 只负责**数组迭代**：`items` 可填 JSON 数组或 `{{node.path}}` 模板，对每个元素执行一次 `body` 边，再走 `done`。两者的 body 路径最后都要连回本节点，body 内可用 `{{loop.index}}` / `{{loop.results}}`（迭代另有 `{{loop.item}}`），完成后可用 `{{循环节点id.count}}`、`{{循环节点id.results}}`。`flowx-schedule` 按 `trigger.schedule.config.cron` 定时 `start`；手动 `POST /api/runs` 记录 `trigger.type = "manual"`、`workflow.call` 子流程记录 `trigger.type = "workflow"`，两者都不经过触发器。运行事件里带 `trigger`，`RunView` 也暴露 `trigger`。`workflow.call` 用父 run 的稳定 `idempotencyKey` 派生确定性子 run id，并在崩溃恢复时重新接上同一个子 run；父 run 取消会取消等待中的子 run。图形解释器给每次节点调用附带 `{ graph: { nodeId, loops } }` 元数据（不参与 inputHash 与重放比较），写入该调用的所有 `step/*` 事件；`loops` 是外层到内层的 `{ nodeId, kind, index, total }` 帧，供运行历史把 step 映射回画布节点和循环轮次。
- **插件安装与数据目录**：系统插件来自配置的 `pluginDirs`，宿主不会修改它们；`<dataDir>/plugins` 是用户插件目录，宿主启动时自动扫描（`discoverPlugins` 同时扫描系统目录和该目录）。`flowx-plugins` 提供 `GET /api/plugins`、`POST /api/plugins/install/local` 和 `POST /api/plugins/install/git`：安装先复制/上传/克隆到临时目录，校验 `plugin.json` 的名称格式、入口文件位于插件目录内且存在，并拒绝覆盖同名系统插件；通过后替换到 `<dataDir>/plugins/<name>`。安装不会热加载，返回 `restartRequired: true`，重启 host 后生效；若配置了 `enabledPlugins`，新插件名还必须加入该名单。安装不执行 `npm install` / 构建脚本，Git 仓库根目录或唯一一级子目录必须有 `plugin.json`；浏览器文件夹上传上限 16 MB。
- **系统节点（built-in）**：`bash`（`bash -lc`，返回 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`；非零退出不抛错，超时/中止/输出超过 2MB 抛错；effect=`external`，崩溃后需人工 retry）、`flow.if`、`flow.loop`、`flow.foreach`、`human.confirm`（挂起等待 boolean 应答）、`workflow.call`。这些节点由 `plugins/flowx-*` 提供并标记 `builtin: true`；`/api/nodes` 同时返回来源插件名和 `help`，画布显示为 `[built-in] <插件名>`（第三方节点显示 `[plugin] <插件名>`），长说明统一收在标题旁的 `?` 弹出层里。图形解释器对普通循环（不通过 `flow.loop`/`flow.foreach` 的环）也有 100000 步执行预算，防死循环。
- **优雅停机**：`ctx.workflows.recover()` 由 host 在**所有**插件 apply 完成后才触发（节点插件在字母序上可能晚于 `flowx-runtime`，不能提前恢复）；host 停止时对在途节点发 `shutdown` abort，不写取消/失败事件，journal 留待下次启动恢复；只有真正的用户取消才传播到 `workflow.call` 的子 run。
- **认证**：`flowx-auth` 是可选的单用户密码插件；配上 `password` 或 `passwordEnv` 后提供 `POST /auth/login`、`POST /auth/logout`、`GET /auth/session`，会话是内存 Map + HttpOnly SameSite=Strict cookie。把 `flowx-server` 配成 `tokenRequired: false` 时由它的 access check（或其它插件）决定是否放行；没有 access check 时等价于信任前置代理。

## HTTP API（第一版）

所有 `/api` 路由都要访问令牌（cookie 或 `Authorization: Bearer`）。`/healthz` 公开。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/definitions` | 当前定义列表（id、revision、title…） |
| GET | `/api/workflows` | 画布用定义列表：`id/title/description/revision/triggers/graph`（普通 TS 工作流 `graph: null`） |
| GET | `/api/workflows/:id` | 单个 workflow（含 graph/triggers） |
| PUT | `/api/workflows/:id/graph` | body `{ title?, description?, nodes, edges }`；保存并编译为一份生成的 TS 定义，返回 `{ ok, workflow }`；非法拓扑返回 400 `INVALID_GRAPH` |
| GET | `/api/nodes` | 节点面板元数据：已注册节点的 `name/title/description/effect/builtin/plugin/inputSchema`，以及 `trigger.schedule`/`trigger.manual` 的配置 schema（同样带 `builtin/plugin`） |
| GET | `/api/triggers` | 触发器描述列表（没有 triggers 服务时为空数组） |
| GET | `/api/events` | SSE 流：`hello`、`run-event`；15s 注释心跳 |
| POST | `/api/runs` | body `{ definitionId, input? }` → `{ runId }`；手动执行，跳过触发器 |
| GET | `/api/runs?status=&definitionId=` | run 快照列表 |
| GET | `/api/runs/:runId` | `{ run, events, workflow }`；`workflow` 是 run 固定 revision 的 `id/title/description/revision/triggers/graph` 快照（普通 TS 工作流 `graph: null`；找不到快照时为 null），不是当前 revision |
| GET | `/api/plugins` | `{ plugins, installedDir }`；每项含 `name/version/description/source(system/installed)/dir/active/enabled/hasHostEntry/hasClient/hasTypes` |
| POST | `/api/plugins/install/local` | body `{ path }`（host 本机文件夹）或 `{ files: [{ path, contentBase64 }] }`（浏览器选择的文件夹）；复制到 `<dataDir>/plugins/<name>` |
| POST | `/api/plugins/install/git` | body `{ url, ref? }`；`git clone --depth 1` 后校验并复制到 `<dataDir>/plugins/<name>` |
| POST | `/api/runs/:runId/cancel` | body `{ reason? }` |
| POST | `/api/runs/:runId/retry` | 仅 `interrupted` 状态可用 |
| GET | `/api/waits?onlyOpen=1&runId=` | wait 列表 |
| GET | `/api/waits/:waitId` | 单个 wait |
| POST | `/api/waits/:waitId/resume` | body `{ payload }` |

`ctx.workflows`（注入 `flowx-runtime` 的 host 插件）还直接提供 `getEvents` / `waitForIdle` 等方法，测试和嵌入代码可以直接用。

启用 `flowx-auth` 并配置密码后，另外还有：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/auth/login` | body `{ password }` → 设置 `flowx_auth` cookie |
| POST | `/auth/logout` | 使当前会话失效并清 cookie |
| GET | `/auth/session` | cookie 有效时 `{ authenticated: true }` |

`/auth/login` 是 public 路由（它自己校验密码）；页面和 `/api/*` 仍要 cookie 或其它认证通过。

## 配置与插件

配置是相对于配置文件解析路径的 JSON，例如：

```json
{
  "title": "flowx",
  "dataDir": ".flowx/data",
  "workflowsDir": "examples/basic/workflows",
  "pluginDirs": ["plugins"],
  "listen": { "host": "127.0.0.1", "port": 8787 }
}
```

- `pluginDirs` 里每个子文件夹如果有 `plugin.json` 就会被发现；`enabledPlugins` 省略时启用全部发现的插件。
- `plugin.json` 需要 `name`、`version`，以及 `entry`（host ESM）和/或 `client`（浏览器 ES module）之一；可有 `types`。
- host 插件的入口导出 `apply(ctx, config)` 和可选 `inject`、`Config`；客户端插件导出 `apply(clientCtx)` 和可选 `inject`。
- 系统插件的实现代码在 `packages/`，标准插件文件夹包装在 `plugins/flowx-*`。工作流作者使用 `@flowx/sdk`；系统节点插件声明了 `NodeCalls` 类型。节点归属由 runtime 在注册时自动记录：提供它的插件名（注册 fiber 的名字）+ `defineNode({ builtin: true })` 标记；`/api/nodes` 返回 `{ builtin, plugin }`，画布据此显示来源。
- **为什么很多 `plugins/flowx-*/src/index.ts` 只有一行 `export { apply, inject } from '@flowx/...'`？** 这是有意的：`plugins/*` 是“标准插件文件夹”（`plugin.json` + 入口 + 可选 `types` 声明），实现代码统一放 `packages/*`，方便复用、测试和独立发布；host 只认 `plugin.json`/entry，不关心 entry 背后是本仓库 package、npm 包还是本地文件。所有节点插件（`flowx-node-bash`、`flowx-node-flow`、`flowx-node-human`、`flowx-workflow-call`）和 `flowx-runtime` 等都是薄包装，不是空实现；现在没有示例节点插件。
- 工作流输入省略时按 `null` 传入；在 UI 里运行时默认给出 `{}`。
- `flowx-schedule` 默认由根配置启用；它监听 definition 变更（启动时以及 `saveGraph` 之后）并重排 cron 任务。`flowx-workflow-call`、`flowx-node-bash`、`flowx-node-flow`、`flowx-node-human` 也随根配置自动启用。

### 可选插件配置示例

```json
{
  "plugins": {
    "flowx-server": { "host": "0.0.0.0", "port": 8787, "tokenRequired": false },
    "flowx-auth": { "passwordEnv": "FLOWX_PASSWORD" },
    "trigger-webhook": {
      "hooks": [
        { "id": "bugfix", "path": "/hooks/bugfix", "definitionId": "bugfix-demo",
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
- `flowx-auth` 的密码优先用 `passwordEnv`（环境变量名）；`password` 仅用于本地开发。未配密码时插件打印警告并保持不启用；会话在进程重启后失效。
- 用 `flowx-server` 的 `host` / `port` 覆盖顶层 `listen`；默认仍只监听 `127.0.0.1` 并生成启动令牌。

## 第一版的边界

- 一个 SQLite 数据目录只由**一个 host 进程**独占；不做多副本、HA、租户、实例间同步。
- 没有访问控制 UI；`flowx-auth` 提供 API 与 cookie，登录页需要由 UI 插件另行提供。
- blob 只有写和读，没有 GC / 引用计数；删除数据目录就是重置。
- SSE 没有事件回放；`flowx-auth` 的会话在内存中，重启后需要重新登录。
- 类型诊断是开发反馈，不阻止定义登记或运行；运行时 Zod 校验才是门禁。
- 画布图形工作流支持分支（`flow.if` 的 true/false）、按次数循环（`flow.loop` 的 count）、数组迭代（`flow.foreach` 的 items）、合并和普通回边；**不支持并行分支**（只有一个执行游标），也还没有任意表达式/变量赋值语法（复杂条件可用 `bash` 或写 TS 工作流）。`flow.loop` / `flow.foreach` 是解释器控制节点，本身不写 step 事件；body 内的步骤照常进 journal。嵌套循环共用 `loop` 变量（内层覆盖外层），目前不能从内层直接读外层的 `loop.index`。
- 运行历史的步骤时间线来自 `step/*` journal 事件。`flow.loop` / `flow.foreach` 本身不写 step 事件，画布上的循环轮次由循环体步骤的 `graph.loops` 元数据还原（0 轮的循环不会出现在循环体元数据里）；旧版本运行（没有 `graph` 元数据）或 TS 脚本工作流仍可查看步骤时间线和详情，但不会猜测映射到当前画布节点。历史页只读展示等待 payload；提交应答仍在编辑画布的「最近运行」面板或 `/api/waits/:waitId/resume`。
- 插件安装只复制文件，不执行依赖安装或构建脚本，也不热加载；重启 host 才会启用新插件。Git 仓库要求根目录或唯一一级子目录有 `plugin.json`，浏览器文件夹上传上限 16 MB。
- `bash` 节点**没有沙箱**，以 host 进程权限执行任意 shell 命令；只适合可信工作流。没有内建 HTTP / 日志节点：天气这类 HTTP 场景由 `bash` + `curl` 完成；需要结构化 HTTP、JSON 变换/数据映射时写独立节点插件或 TS 工作流。`human.confirm` 是系统节点，基于已有的 `suspend/resume`；`demo.*` 等示例节点已全部删除。
- 图形中的 `flow.if` 只支持有限的比较运算（truthy/falsy/eq/ne/gt/gte/lt/lte/contains）；`flow.loop` / `flow.foreach` 没有 `while` 配置，需要条件回边时可用 `flow.if` 往回连（有步数预算），或用 TS/`workflow.call` 递归。
- `workflow.call` 是同步语义：父 run 在子流程结束（包括等待人工确认）前保持 `running` 并占用一个在途 call；它不做跨工作流并行。
- 画布保存只写 definition；外部直接编辑 `workflows/*.ts` 仍要重启 host 才会登记（UI/API 保存会自动重排定时器）。
- 画布保存只能创建/更新图形工作流；对 `graph: null` 的手写 TS 工作流调用 `PUT /api/workflows/:id/graph` 会返回 `NOT_A_GRAPH_WORKFLOW`，不会覆盖源码。
- 同一个 `trigger.schedule` 不会堆叠 run：上次它启动的 run 仍在 `running`/`waiting` 时后续 tick 跳过，直到 run 终态；手动运行和 `workflow.call` 不受此限制。

## 目录速览

```
packages/           内核、sdk、runtime、blobs、triggers、auth、schedule-trigger、workflow-call、node-*、server、api、client-kernel、host
plugins/            系统插件的标准插件文件夹 + trigger-webhook + ui-shell/ui-workbench
examples/basic/     示例工作流（全部使用系统节点或纯 TS；没有示例节点插件）
tests/              kernel / definitions / runtime / blobs / server / sse / triggers / auth / graph / schedule / workflow-call / host 测试
docs/architecture.md
```
