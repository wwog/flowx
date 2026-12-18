# flowx

flowx 是一个可插拔的工作流平台：插件提供节点和 UI，用户用 TypeScript 写工作流，host 用 append-only journal 负责执行、等待、恢复和重放。

架构见 [docs/architecture.md](docs/architecture.md)。本文件记录**已经落地的是什么、怎么运行、还差什么**。

## 快速开始

要求 Node.js 26+ 和 pnpm。

```bash
pnpm install
pnpm demo
```

`pnpm demo` 用 [examples/basic/flowx.config.json](examples/basic/flowx.config.json) 启动一个 host，并打印类似下面的地址：

```
http://127.0.0.1:8787/?flowx_token=...
```

打开这个地址即可进入工作台。令牌首次使用后变成 HttpOnly cookie；之后也可以在 curl 等工具里用 `Authorization: Bearer <token>` 调 API。

示例工作流在 [examples/basic/workflows](examples/basic/workflows)，示例节点（`demo.echo` / `demo.confirm` / `demo.check`）在 [examples/basic/plugins/demo-nodes](examples/basic/plugins/demo-nodes)。示例数据写到 `.flowx/basic`，删掉这个目录即可重置。

```bash
pnpm test        # node:test，53 个集成/单元测试
pnpm typecheck   # tsc --noEmit
```

## 现在的实现范围

| 包 / 插件 | 内容 |
|---|---|
| `packages/kernel` | 自写的 Context / Service / `ctx.provide` / `inject` / fiber-effect / 事件 / 插件 config 校验；provider 消失时 consumer 卸载，恢复后重新 apply |
| `packages/sdk` | `defineNode`、`defineWorkflow`、Zod 重导出、`NodeCalls` 类型表、`ctx.call` 类型、错误序列化 |
| `packages/runtime` | nodes 注册表、TS → artifact 编译与 revision、Sqlite definitions、类型环境生成 + tsc 诊断、drive/replay、wait/resume、cancel、retry、崩溃恢复、determinism 检查 |
| `packages/run-store-sqlite` | `run_events` append-only journal（条件写由 runtime 串行区 + 事务保证） |
| `packages/blobs` | 内容寻址的本地 blob 存储 `LocalBlobStore`；`flowx-blobs` 插件提供 `ctx.blobs`；runtime 在存在 `ctx.blobs` 时把超过阈值（默认 32 KiB）的顶层事件 payload 外置并透明还原 |
| `packages/triggers` | 触发器描述注册表 `ctx.triggers`（`flowx-triggers` 提供） |
| `packages/auth` | 可选单用户密码认证插件 `flowx-auth`（通过 `ctx.server.addAccessCheck` 钩子工作） |
| `packages/server` | 原生 `node:http` 路由（含 `:param` 和 `*` 通配、静态前缀 `server.static`）、JSON body、HttpResult、SSE `openSse`、访问令牌 + cookie、`tokenRequired`/`trustProxy`、`public` 路由与 access check 钩子 |
| `packages/api` | `/api` JSON 路由、`/api/events` SSE、`/api/triggers`（见下） |
| `packages/client-kernel` | 浏览器 ESM 内核：service/inject、effect、slot registry、启动清单加载 |
| `packages/host` | 配置读取、插件文件夹发现与 `plugin.json` 校验、服务注入、`startHost()` 启动入口、CLI |
| `plugins/flowx-*` | 系统插件的标准文件夹包装（nodes、definitions、runtime、run-store-sqlite、server、client-modules、api、blobs、triggers、auth） |
| `plugins/trigger-webhook` | 把 webhook POST 转成 `workflows.start` / `resume` 的触发器插件 |
| `plugins/ui-shell` / `ui-workbench` | 第一方客户端插件：外壳/slot，和工作台（定义、运行、等待应答、journal、SSE 实时刷新 + 轮询兜底） |
| `examples/basic` | 可直接运行的配置、示例节点插件和 3 个工作流 |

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
- **认证**：`flowx-auth` 是可选的单用户密码插件；配上 `password` 或 `passwordEnv` 后提供 `POST /auth/login`、`POST /auth/logout`、`GET /auth/session`，会话是内存 Map + HttpOnly SameSite=Strict cookie。把 `flowx-server` 配成 `tokenRequired: false` 时由它的 access check（或其它插件）决定是否放行；没有 access check 时等价于信任前置代理。

## HTTP API（第一版）

所有 `/api` 路由都要访问令牌（cookie 或 `Authorization: Bearer`）。`/healthz` 公开。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/definitions` | 当前定义列表（id、revision、title…） |
| GET | `/api/triggers` | 触发器描述列表（没有 triggers 服务时为空数组） |
| GET | `/api/events` | SSE 流：`hello`、`run-event`；15s 注释心跳 |
| POST | `/api/runs` | body `{ definitionId, input? }` → `{ runId }` |
| GET | `/api/runs?status=&definitionId=` | run 快照列表 |
| GET | `/api/runs/:runId` | `{ run, events }` |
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
  "title": "flowx basic",
  "dataDir": "../../.flowx/basic",
  "workflowsDir": "./workflows",
  "pluginDirs": ["../../plugins", "./plugins"],
  "listen": { "host": "127.0.0.1", "port": 8787 }
}
```

- `pluginDirs` 里每个子文件夹如果有 `plugin.json` 就会被发现；`enabledPlugins` 省略时启用全部发现的插件。
- `plugin.json` 需要 `name`、`version`，以及 `entry`（host ESM）和/或 `client`（浏览器 ES module）之一；可有 `types`。
- host 插件的入口导出 `apply(ctx, config)` 和可选 `inject`、`Config`；客户端插件导出 `apply(clientCtx)` 和可选 `inject`。
- 系统插件的实现代码在 `packages/`，标准插件文件夹包装在 `plugins/flowx-*`。工作流作者使用 `@flowx/sdk`；示例节点声明了 `NodeCalls` 类型。
- 工作流输入省略时按 `null` 传入；在 UI 里运行时默认给出 `{}`。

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

## 目录速览

```
packages/           内核、sdk、runtime、blobs、triggers、auth、server、api、store、client-kernel、host
plugins/            系统插件的标准插件文件夹 + trigger-webhook + ui-shell/ui-workbench
examples/basic/     配置、示例节点插件、工作流
tests/              kernel / definitions / runtime / blobs / server / sse / triggers / auth / host 测试
docs/architecture.md
```
