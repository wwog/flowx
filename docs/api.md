# HTTP API 与事件流

[系统架构](architecture.md) · [运行与恢复](runtime.md) · [插件开发](extensions.md)

默认地址为 `http://127.0.0.1:8787`。有请求体时使用 `Content-Type: application/json`。路径里的 `:id`、`:runId` 和 `:waitId` 需要换成实际值。下表按提供接口的插件分组，停用对应插件会影响接口可用性。

默认可直接访问页面、API 和 SSE，无需提供登录凭据。浏览器对普通路由的写请求应从工作台同源发出。Apps 和 Agent 的特定请求头、OAuth 回调校验及 Webhook 密钥仍由各插件处理。

## 跟踪一次人工确认

1. 在工作台导入[审批示例](approval.flowx.json)。通过 `GET /api/workflows` 查找新分配的工作流 ID。
2. 向 `POST /api/runs` 发送 `{"definitionId":"替换为工作流 ID","input":{}}`。返回 `runId` 代表请求已受理。
3. 用 `GET /api/waits?onlyOpen=1&runId=替换为运行ID` 查询等待项。出现 `human.confirm` 后，取出其 `waitId`。
4. 向 `POST /api/waits/:waitId/resume` 提交 `{"payload":true}`。这里是布尔值。再用 `GET /api/runs/:runId` 读取状态、实际输出和事件。

## 画布与节点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/definitions` | 当前定义列表（id、revision、title…） |
| GET | `/api/workflows` | 画布列表，每项包含 `id/title/description/revision/triggers/triggersEnabled/needsManualEnable/hasExternalTrigger/graph/check` |
| GET | `/api/workflows/:id` | 单个 workflow（含 graph/triggers） |
| GET | `/api/workflows/:id/export` | 下载当前画布 JSON，字段为 `id`、可选的 `title` 和 `description`、`graph: { nodes, edges }` |
| POST | `/api/workflows/:id/export` | body `{ directory }`，携带 `x-flowx-export: 1` 和当前版本的 `If-Match`，保存到主机目录并返回 `{ path }` |
| POST | `/api/workflows/import` | 请求体直接传导出的 JSON 对象，成功返回 `{ ok, workflow }`，包含新 ID |
| POST | `/api/workflows/:id/clone` | 无需请求体。克隆当前已保存的工作流，返回 `{ ok, workflow }`，含副本的新 ID |
| DELETE | `/api/workflows/:id` | 删除画布文件和当前登记，保留版本快照与运行记录，返回 `{ ok: true }`。文件已被外部修改时返回 409 |
| PUT | `/api/workflows/:id/title` | 用 `{ title: string }` 更新工作流显示名称，返回 `{ ok, title }` |
| PUT | `/api/workflows/:id/triggers` | 用 `{ enabled: boolean, expectedEnabled?: boolean, expectedAutoPaused?: boolean }` 设置自动触发。如果传入的预期开关值或自动停用状态与当前记录不一致，返回 409 `TRIGGERS_CHANGED`。对自动停用的工作流写入 `enabled: false` 即保持停用并清除恢复标识。成功返回 `{ ok, enabled }` |
| PUT | `/api/workflows/:id/graph` | 接收 `{ title?, description?, nodes, edges, confirmStop? }`。需要确认停止时返回 409（`TRIGGERS_ENABLED` 或 `RUN_ACTIVE`），用户同意后带 `confirmStop: true` 重提。校验后写入画布文件并返回 `{ ok, workflow }`。允许连线未完成。重复 ID、无效端口或非法连线返回 400 `INVALID_GRAPH`。保存或删除时发现源文件内容已变更，返回 409 `INVALID_STATE`。画布保存、删除和触发开关可带 `If-Match: "当前 revision"`，版本不匹配返回 412 `REVISION_CHANGED`。`If-Match: *` 仅要求工作流存在。带条件且目标不存在返回 412 `DEFINITION_NOT_FOUND` |
| GET | `/api/nodes` | 可用节点的 `name/title/description/effect/builtin/plugin/help/inputSchema/outputSchema`、重试配置 `retrySchema` 和手动、定时及插件触发器的配置 schema。另有 `disabledNodes: [{ name, plugin }]` 标识已停用且当前无可用提供者的类型 |
| GET | `/api/triggers` | 触发器描述列表（没有 triggers 服务时为空数组） |

列表（含 `?checks=1`）、单个工作流和画布保存响应中的 `needsManualEnable` 表示该工作流因插件或 Apps 自动停用，仍依赖原停用来源，且当前检查通过，可以手动开启。领取提醒后该值仍为 `true`。主动切换开关后该值为 `false`。

读取工作流列表（含 `?checks=1`）或保存画布时，响应可带 `pendingEnable` 数组，仅含尚未领取弹窗提醒的候选工作流 ID。工作台在打开、刷新或保存后，通过 `POST /api/workflows/enable-reminders` 提交 `{ ids: string[] }`。主机重新检查当前版本，返回 `{ workflowsToEnable: [{ id, title }] }`，只消费实际返回的提醒，保留关闭的自动触发开关。

导入、克隆、读取和保存返回的工作流含 `check.issues`。每项包含 `nodeId`、`kind`、`message` 和可选的 `field`。其中 `plugin` 表示插件不可用，`input` 表示固定输入不符合要求，`local` 表示节点的本机检查发现问题。未完成画布另有 `check.incompleteReason`。本机问题不阻止导入和保存，非法连线等结构错误仍返回 400。导出文件和运行快照不包含 `check`。

## 运行与等待

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/events` | SSE 流：`hello`、`run-event`、`nodes-changed`、`workflows-changed`。15s 注释心跳 |
| GET | `/api/status/events` | SSE 首次连接和重连发 `hello`，数量变化发 `status`。完整快照含 `workflows`、`running`、`waiting`、`retry_wait` 和 `interrupted` 计数，不含运行内容。`bindings-changed` 通知面板清除订阅显示缓存 |
| POST | `/api/runs` | body `{ definitionId, revision?, input?, target? }` → `{ runId }`。手动执行，跳过触发器。指定 revision 时仅允许启动匹配的当前版本，版本已变更或删除返回 412 |
| GET | `/api/runs/:runId/terminal` | 当前 Bash 调用的 SSE 流。连接时和输出更新时发送 `terminal` 快照，字段为 `runId, callIndex, attempt, chunks`。每个片段含 `stream`（stdout 或 stderr）和 `chunk` 文本。最多保留 64 段、8192 个 UTF-16 码元。调用结束发送 `end` 并关闭，无在途 Bash 调用返回 204 |
| GET | `/api/runs?status=&definitionId=` | run 快照列表。指定 `definitionId` 且不按状态筛选时，加 `overview=1` 可同时获取所有工作流的版本 `revision`、显示名 `title`、启用状态、在途状态、当前中断数量 `interrupted` 和下次定时时间。因依赖问题自动停用的工作流另带 `autoPaused: true`，是否已可开启以 `needsManualEnable` 为准 |
| GET | `/api/runs?definitionId=demo&page=1&pageSize=10` | 提供任一分页参数即返回运行摘要和 `total`、`page`、`pageSize`。页码从 1 开始，每页默认 10 条，最多 100 条。可选 `status`、`trigger`（如 `manual`、`schedule`、`workflow`、`webhook`）和 `q`（运行 ID 片段，忽略大小写）。分页时 `overview=1` 还返回当前工作流的在途运行 `activeRuns` |
| GET | `/api/runs/:runId` | 返回 `{ run, events, workflow }`，其中 `workflow` 包含运行固定版本的 `id/title/description/revision/triggers/graph`，快照缺失时为 `null`。包含 Bash 调用时，`run.terminalPrompts` 按 `callIndex` 提供只读提示符，主机信息不可用时省略 |
| POST | `/api/runs/:runId/cancel` | body `{ reason? }` |
| POST | `/api/runs/:runId/retry` | 仅 `interrupted` 可用。必须传 `{ callIndex, attempt }`，两者均为正整数。缺失或格式错误返回 400，目标已变化返回 409。 |
| POST | `/api/runs/:runId/confirm` | `{ callIndex, attempt, output }`。用已核实的外部结果继续，参数取自运行详情中的 `interruption`，要求 `canConfirm` 为真。 |
| GET | `/api/waits?onlyOpen=1&runId=` | wait 列表 |
| GET | `/api/waits/:waitId` | 单个 wait |
| POST | `/api/waits/:waitId/resume` | body `{ payload }`，插件托管的等待（`managed: true`）不接受手动应答 |

省略 `target` 会运行整个工作流。指定 `"target":{"mode":"through","nodeId":"build"}` 会从入口执行到 build，包含该步骤。指定 `mode: "only"` 仅执行 build，默认上下文只有输入和空的 `prev`。两种方式都要求完整可运行的画布。未知节点、触发器、单独运行循环控制节点或无效模式返回 400 `INVALID_TARGET`。分支无法到达目标时，运行以 `TARGET_NOT_REACHED` 失败。运行详情和摘要均包含本次指定的 `target`。

单步执行可传 `"target":{"mode":"only","nodeId":"build","reuseRunId":"来源运行ID"}`。来源须是同一工作流已结束的运行。主机恢复 build 执行前的上游变量，省略 `input` 时沿用来源输入，显式传入则覆盖输入。来源不可用或路径不匹配时返回 400 `UPSTREAM_UNAVAILABLE`，不启动新运行。`through` 携带 `reuseRunId` 返回 400 `INVALID_TARGET`。

`GET /api/nodes` 的 `inputSchema` 描述解析前的输入，有默认值的可省略字段不列入 `required`。`outputSchema` 描述解析后的输出。顶层 `retrySchema` 提供重试参数的默认值和范围。保存画布时把 `retry` 放在步骤的 `config` 同级。循环节点使用 `config.onError`，取值 `fail`、`skip` 或 `collect`。无效策略返回 400。已处理的 `step/failed` 带 `handled`，运行仍可能完成。详见[单项失败处理](runtime.md#单项失败处理)。

`/api/events`、`/flowx/client-events` 和 `/api/agent/events` 每 15 秒发送一次注释心跳。保存、删除、改名和切换自动触发会发送 `workflows-changed`，客户端可通过 `overview=1` 核对版本。变化通知不补发，重连后应重新查询快照。`GET /api/runs/:runId` 从同一份日志生成运行状态和事件列表。微信绑定状态变化触发 `nodes-changed`，重新查询 `GET /api/nodes` 可获取当前可用的[微信节点](apps.md#微信工作流节点)。普通等待用 `resume` 应答，微信收取节点的等待只由插件处理。外部结果未知的中断用 `confirm` 补录已核实的结果，或经人工判断后用 `retry` 重试。详见[运行时状态与事件](runtime.md)。

## 主机存储用量

`flowx-api` 提供只读的 `GET /api/storage/usage`。统计范围固定为主机数据目录，不接受路径参数。返回 `dataDir`、总字节数 `total` 和各类字节数 `bytes`。分类为工作流文件 `workflows`、插件安装目录 `plugins`、共享数据库 `database`、运行附件 `blobs`、Agent 文件 `agent` 和其他文件 `other`。跳过符号链接。部分条目读取失败时返回 `partial: true`。

顶层 `workflows` 明细含 `name`、`bytes` 和已登记工作流的 `id`，`plugins` 明细含目录名 `name`、目录路径 `dir` 和 `bytes`。两组均按字节数降序排列。

## 页面插件存储

页面通过 [`ctx.storage`](extensions.md#插件存储) 访问当前已发布的页面插件分区。键须按 URL 查询参数编码。插件主机端的私有键不通过此接口提供。

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/flowx/storage/:plugin` | 返回 `{ entries: [[key, value], ...] }` |
| GET | `/flowx/storage/:plugin?key=...` | 返回 `{ value }`，键不存在则返回 `{}` |
| PUT | `/flowx/storage/:plugin?key=...` | 传入 `{ value }`，覆盖当前值 |
| DELETE | `/flowx/storage/:plugin?key=...` | 删除指定键 |

`/flowx/client-events` 的 `storage` 事件携带 `plugin`、`key`。工作台偏好随 `hello` 和 `ui-shell` 的变更一并发送。其他页面数据由订阅方按需读取。

## 节日氛围

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/api/festivals` | 返回 `{ development, active, refreshAfterMs }`。没有节日时 `active` 为 `null`，否则为 `{ id, date }`，其中 `date` 为节日当天的公历日期 `YYYY-MM-DD`。刷新间隔为距主机下一次本地午夜的毫秒数 |
| POST | `/api/festivals/intro` | 传入自动日历的 `{ id, date }`。每次主机启动后，每个节日仅首次匹配当前日历的请求返回 `{ play: true }`。开发版恢复预览时可传 `{ preview: true }`，仅在本次启动尚未播放时获准，保留自动模式的播放机会。其余请求返回 `{ play: false }` |
| GET | `/api/festivals/<file>.webp` | 读取[图集清单](../packages/festivals/src/artwork.ts)中的两张云朵图集和两张装饰图集 |
| GET | `/api/festivals/decoration/:view` | 返回透明窗饰的独立 HTML。允许的视图包括 `spring-left`、`spring-right`、`spring-top`、`new-year`、`labour`、`national` 和 `christmas`，其他名称返回 404 |

开关、单次关闭状态和预览保存在 `flowx-festivals` 的页面分区。日历接口始终返回主机日期对应的节日，独立于预览选择和关闭状态。

## 插件管理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/plugins` | `{ plugins, installedDir }`，含来源（system / external / installed）、版本、描述、目录、入口、修改时间、启用和加载状态。已加载的主机插件另有 `host`，含状态、提供与依赖的服务名、直接依赖方 |
| GET | `/api/plugins/:name/export` | 下载外部插件的 `*.flowx-plugin.json`，含 `name`、`version` 和 `files` |
| POST | `/api/plugins/:name/export` | body `{ directory }`，携带 `x-flowx-export: 1`，保存同一插件包到主机已有目录并返回 `{ path }`。需提供绝对路径，重名自动编号 |
| POST | `/api/plugins/preview/stop` | body `{ name, remove: boolean }`，停用传 `false`，删除或移除传 `true`。只读返回 `{ nodes, workflows, runCount, fingerprint }`。`workflows` 只含将关闭自动触发的工作流，每项含 `id/title/revision`。`runCount` 单独统计将取消的运行 |
| POST | `/api/plugins/enabled` | body `{ name, enabled: boolean, confirmation? }`，返回插件状态、`restartRequired` 和 `hotReloaded` |
| POST | `/api/plugins/reload` | body `{ name }`，从已启用的外部目录或安装副本重新加载主机插件。忙时返回 409，预检失败返回 400 |
| POST | `/api/plugins/remove` | body `{ name, confirmation? }`，删除安装副本或移除外部引用，返回 `restartRequired` |
| POST | `/api/plugins/preview/local`、`/api/plugins/preview/git` | 与对应安装接口使用相同来源参数。返回 `{ plugin, currentVersion?, registrations, fingerprint }`，不执行或发布插件。页面批准后将 `fingerprint` 加入安装请求，内容或本地状态变化返回 409 |
| POST | `/api/plugins/install/local` | body `{ path }`（host 本机文件夹）或 `{ files: [{ path, contentBase64 }] }`（浏览器选择的文件夹）。复制到 `<dataDir>/plugins/<name>`。返回 `restartRequired` / `hotReloaded` |
| POST | `/api/plugins/install/git` | body `{ url, ref? }`。`git clone --depth 1` 后校验并复制到 `<dataDir>/plugins/<name>`。返回 `restartRequired` / `hotReloaded` |

重新启用插件的响应可另带 `workflowsToEnable: [{ id, title }]`。只列出此前自动停用、仍依赖本次恢复的插件且已通过完整编译检查的工作流。列表为空时省略。若 `restartRequired` 为真，等待重启后再检查。

若停用或移除需要关闭自动触发或取消任务，先展示预览，再把用户确认的 `fingerprint` 作为 `confirmation` 提交。缺少确认或预览已变化时返回 409 `PLUGIN_STOP_REQUIRED`，须重新预览。取消后等待节点退出，清理超过 5 秒返回 409 `PLUGIN_BUSY`。已取消的运行保持终态。缺少节点时，开启工作流自动触发会返回 400 `NODE_NOT_FOUND`。

## 插件市场

内置插件 `flowx-marketplace` 提供下列接口。仓库对象含 `id`、`url`、`ref` 和 `dir`。默认仓库 ID 为 `flowx`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/marketplace/updates` | 返回 `{ count, repositories, plugins, catalogs, checking, failed }`。`count` 是去重后的更新数量，`repositories` 以仓库 ID 为键返回各仓库非零数量，`checking` 表示检测中，`failed` 列出刷新失败的仓库 ID。仅读取已取得的索引和本地版本 |
| POST | `/api/marketplace/updates/refresh` | 异步重新检测全部市场，返回 `{ ok: true }`。检测中重复请求会复用当前检测 |
| GET | `/api/marketplace/repositories` | 返回 `{ repositories }`，只读取仓库配置 |
| POST | `/api/marketplace/repositories` | 提交 `{ url, ref?, dir? }`，验证[市场索引](extensions.md#插件市场与仓库格式)后保存并返回该仓库的插件列表 |
| DELETE | `/api/marketplace/repositories/:id` | 移除自定义仓库及其缓存，保留已安装插件。默认仓库不可移除 |
| GET | `/api/marketplace/repositories/:id/plugins` | 从数据库返回 `{ repository, revision, source, plugins }`。仅在无缓存时等待正在进行的检测，仍无结果时返回 503。索引项可含类型数组 `types` 和推荐文案 `banner`。相对路径图片转为 data URL。高于本地安装副本版本的项带 `updateFrom`（本地版本） |
| POST | `/api/marketplace/repositories/:id/refresh` | 异步刷新指定仓库，返回 `{ ok: true }`。同一仓库复用正在进行的检测 |
| POST | `/api/marketplace/repositories/:id/preview` | 提交 `{ name, revision, updateFrom? }`，新装省略 `updateFrom`。返回本地预览字段及实际预览的 `revision`、`source` |
| POST | `/api/marketplace/repositories/:id/update` | 提交 `{ name, revision, updateFrom, fingerprint }`。只接受版本更高的同名安装副本，返回格式同安装 |
| POST | `/api/marketplace/repositories/:id/install` | 提交 `{ name, revision, fingerprint? }`。成功返回 `{ ok, plugin, installedDir, restartRequired, hotReloaded }`。仓库更新或同名冲突返回 409 |

主机就绪后异步刷新各仓库索引。客户端在连接或重连 `/flowx/client-events` 时读取更新摘要，收到 `invalidate` 事件且 `key` 为 `marketplace` 时重新读取。`catalogs` 按配置顺序列出 `{ repository, revision?, checking, updateFrom }`，无缓存时省略 `revision`。`updateFrom` 以可更新的插件名为键，值为本地版本。刷新失败时沿用上次成功的列表和 revision。客户端可在 revision 变化时重新读取当前仓库的列表。

更新列表 `plugins` 按插件名排序，同名取最高版本，版本相等时按仓库配置顺序选取。每项包含 `name`、`title?`、`description`、`types?`、`updateFrom`、`version`、`repository`、`revision`、`source`。跨市场更新按仓库分组预览，在一次审批中展示所有成功的预览及其来源，再按原仓库和 revision 分组提交更新。

市场预览和更新也接受批量请求 `{ revision, items: [...] }`，每个元素包含单项参数中除 `revision` 外的字段，名称不可重复。批量预览返回 `{ revision, source, results }`，批量更新返回 `{ results }`，按请求顺序逐项返回结果或 `{ name, error: { code, message } }`。

列表的 `source` 表示取用的内容。`git` 表示索引和插件均来自仓库，`local-index` 表示随附索引与远端插件，`local` 表示源码中的本地示例。预览传入列表的 `revision`。若仓库有新提交，主机用本次快照更新缓存并继续预览同名插件。用户批准后，安装和更新须提交**预览返回的** `revision` 和每个插件的 `fingerprint`。若仓库再次变化，主机同步缓存并返回 409 `MARKET_CHANGED`，整组须重新预览。直接调用安装接口可省略指纹，此时调用方自行确认来源。

## 市场插件的接口

下列接口随[对应插件](extensions.md#市场插件的节点和页面)启用。GET 使用查询参数，POST 使用 JSON 请求体。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/rss` | 返回包含来源、文章、已读状态和上次刷新错误的 `{ feeds }` |
| POST | `/api/rss/feeds`、`/api/rss/refresh`、`/api/rss/read` | 分别用 `{ url }` 添加订阅、无参数刷新所有来源、用 `{ ids, read }` 修改阅读状态。返回更新后的 `{ feeds }` |
| DELETE | `/api/rss/feeds/:id` | 移除一个来源，返回 `{ feeds }` |
| GET | `/api/github/repositories` | 返回本地关注列表 `repos` 和主机是否配置令牌 `authenticated` |
| POST、DELETE | `/api/github/repositories` | POST 提交 `{ repo }` 验证并关注仓库，DELETE 传查询参数 `repo` 取消关注。都只修改本地列表 |
| GET | `/api/github/repository`、`/api/github/issues`、`/api/github/pulls`、`/api/github/releases` | 必填 `repo`。列表可传 `limit`，Issue 和 PR 支持 `state`，发布版本支持 `stableOnly` |
| GET | `/api/city-weather/search` | 用 `name` 搜索城市，返回 `{ results }` |
| GET | `/api/city-weather/forecast` | 用 `city` 查询，可同时指定 `latitude` 和 `longitude`。返回当前天气、七天预报和获取时间 |

## 主机文件选择器

`flowx-file-picker` 提供 `POST /api/file-picker/list`，请求头为 `X-Flowx-File-Picker: 1`。JSON 必填 `mode`，取值 `directory` 时只列目录，`file` 时同时列出普通文件。可选的 `path` 是主机上的绝对目录，省略时从主机账号的主目录开始。`hidden` 默认为 `false`，隐藏点开头的名称。`offset` 是从 0 开始的非负整数。

返回真实目录 `cwd`、上级目录 `parent`（根目录时为 `null`）、总数 `total` 和最多 200 项 `entries`。目录在前，每项含 `name`、`path` 和布尔值 `directory`。接口只返回目录项，不返回文件内容。可见范围由主机运行账号的文件系统权限决定，请只向可信用户开放。

## Agent

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agent`、`/api/agent/models/:provider` | 前者返回提供者、项目（`self: true` 标记默认的 flowx 项目）、项目对话 `chats`、通讯会话 `channels`、设置和任务（全部在途及最近 50 个未归档的已结束任务）。`chats` 和 `channels` 的 `pinned` 表示是否置顶。`chats` 中的 `workflowRun` 提供创建会话的首轮 `definitionId` 和 `runId`，手动会话为 `null`。通讯会话带有 `projectName`、`connected` 和在线时可选的 `space`，暂不能发送时由 `sendBlocked` 给出原因。断开后只可查阅历史。模型接口可带 `?channel=<已连接的通讯会话 ID>` 获取该会话的默认模型和推理强度 |
| GET | `/api/agent/chats/:id`、`/api/agent/events` | 对话快照与待确认请求、SSE 更新 |
| GET | `/api/agent/chats/:id/summary` | 会话开始时间 `startedAt`、消息条数 `messageCount` 和最后消息时间 `lastMessageAt`。时间为 Unix 毫秒，未记录时为 `null`。不返回消息正文 |
| GET | `/api/agent/sources/:app` | 已连接应用的候选项目 |
| POST | `/api/agent/projects`、`/api/agent/projects/:id/{binding,issue,hide}` | 添加目录、绑定或解除关联、读取工作项、移出列表。Agent 写请求均需 `X-Flowx-Agent: 1` |
| GET | `/api/agent/archive` | 已归档项目对话，含与 `chats` 相同的首轮运行信息 `workflowRun`。通讯会话不参与普通改名、归档和恢复 |
| GET、POST | `/api/agent/settings` | 读取或保存完整设置。整数 `archiveDays` 为 0 到 3650，默认 3，0 关闭归档。整数 `concurrency` 为 1 到 8，默认 1 |
| POST | `/api/agent/tasks/issue` | 传 `app`、`site`、`project`、`id` 和 TAPD 的 `kind`，列出对应事项的任务，含已归档会话。TAPD 的 `site` 可省略 |
| POST | `/api/agent/tasks/:id/open`、`/api/agent/tasks/step` | 前者按轮次 ID 传空对象，后者传 `runId`、`callIndex`、`attempt`。必要时恢复原会话，返回 `project`、`chat`、`turn` |
| POST | `/api/agent/tasks/:id/undo` | 以已合并的修复轮次 ID 和空对象创建撤回任务，返回新任务的 `project`、`chat`、`turn`。重复撤回返回 409，合并需在会话中另行确认 |
| POST | `/api/agent/chats/:id/pin` | 传入布尔字段 `pinned` 置顶或取消置顶。可在运行期间操作。置顶期间不自动归档，取消置顶不改变会话活动时间 |
| POST | `/api/agent/turns`、`/api/agent/chats/:id/{interrupt,reply,edit,restore}` | 发消息、停止指定轮次、回复审批或提问、改名、归档或恢复。已连接的通讯会话可传 `direct: true` 直发文本给绑定账号。缺少微信回复凭据时，直发返回 409 `CHANNEL_NOT_READY`，普通提问记录 `input.localOnly: true` |

## Apps 与应用插件

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/apps` | 应用、分类 `category`、视图名 `view`、可选站点 `workspaces`、可用连接方式、回调地址及绑定状态，不返回凭据。扫码绑定的 `method` 为 `qr`，`scanner` 指定扫码应用，`scanEnvironment` 控制环境选择。当前主机不提供已保存的扫码方式时状态为 `unavailable`。微信扫码提供可选的 Agent 项目 `projects`。微信和 Telegram 等已挂接专属会话的连接器可返回 `agentChat`，包含 `project` 和 `chat` |
| GET | `/api/apps/:id/icon` | 列表字段 `icon` 指向此同源地址。返回插件的 PNG 或 SVG 图标。插件省略 `icon` 时返回默认 SVG，应用不存在时返回 404 |
| GET | `/api/apps?local=1` | 只读本机绑定和展示信息，供导航预读。跳过 OAuth 刷新和扫码账号资料查询，昵称及连接状态以完整列表为准 |
| POST | `/api/apps/:id/projects`、`/issues`、`/issue`（同一应用前缀） | 按 `site` 查询项目，传 `project` 和可选 `cursor` 分页读取事项，传 `project` 和 `id` 读取详情。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/catalog` | Jira、TAPD 本地目录。`mode` 可选 `local`、`sync` 或 `full`，需要 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/options` | 读取 Jira、TAPD 节点字段候选项，需要 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/scan` | 启用桌面扫码插件的 TAPD 传 `{}`，TMM 传 `{ dev }`，微信（`weixin`）传 `{ project }` 获取二维码、过期时间和 ticket。传 `{ ticket }` 查询状态，0 等待扫码、1 等待手机确认、2 已连接、3 需提交 `{ ticket, pin }`（数字字符串）。附加 `cancel: true` 取消。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/tmm/profile` | 读取当前登录昵称、环境、TMM 数据根目录和本机会话数量，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/tmm/options` | 从已连接账号读取会话选项，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/bind` | 启用令牌方式后，JSON 提交 `token` 和插件声明的表单字段，验证后绑定，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/details` | 按需读取已连接本机应用的详情，内容由插件提供，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/quotas` | 需 `X-Flowx-Apps: 1`。按需返回支持订阅查询的已连接应用数组。每项含 `id`、`name` 及 `quota`，其中 `plan`、`balance` 可选，`windows` 含周期分钟数、已用百分比和重置时间戳（毫秒）。登录方式不支持时 `quota` 为 null，提供方失败时返回 `unavailable: true` |
| POST | `/api/apps/:id/probe` | 重新检测本机应用、已绑定的扫码会话或原地址和原凭据对应的令牌，无请求体，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/connect` | 本机应用检测成功返回 `{"ok":true}`。OAuth 返回 `url` 和查询用的 `ticket`。本机桌面端传入 `{"openBrowser":true}` 时，由主机自动打开系统默认浏览器，只返回 `ticket`。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/token-help` | 本机主机打开连接插件声明的 HTTPS 令牌帮助地址，无请求体，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/authorization` | 传入 `ticket` 获取授权进度，附加 `cancel: true` 可取消，需 `X-Flowx-Apps: 1` |
| GET | `/api/apps/:id/callback` | 桌面端首次访问携带一次性 `start`，取得临时 Cookie 后跳转到服务商。服务商回调时校验 state 和 Cookie，返回授权结果并尝试关闭页面 |
| POST | `/api/apps/:id/disconnect-preview` | 只读预览将关闭画布自动触发的工作流。返回 `{ workflows: [{ id, title }], fingerprint }`，没有受影响的工作流时返回空列表。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/disconnect` | 禁用本机应用连接或删除远端绑定，使未完成的连接尝试失效。可传 `{ confirmation: fingerprint }` 核对预览。若列表已变化，返回 409 `APP_WORKFLOWS_CHANGED` 并保留连接。需 `X-Flowx-Apps: 1` |

AI 订阅的 `details` 和 `quotas` 按绑定共享 30 秒缓存。默认不传请求体。响应头 `X-Flowx-Next-Read` 指出下次可查询时间（毫秒时间戳）。收到 `X-Flowx-Refreshing: 1` 时可先展示缓存，再向原接口提交 `{ "wait": true }` 等待当前任务。详情的 `X-Flowx-Updated-At` 是上次成功时间。刷新失败且已有缓存时，详情返回 `X-Flowx-Stale: 1`，额度列表的对应项标记 `stale: true`。

令牌绑定、本机连接、扫码成功（`status: 2`）和 OAuth 授权完成（`status: "connected"`）的响应可另带 `workflowsToEnable: [{ id, title }]`。仅返回此前自动停用、当前仍依赖该应用且所有依赖均已恢复、编译检查通过的工作流。最先引起停用的依赖可以是其他 Apps 或插件。空名单省略。重新检测连接不会触发此提醒。

## 客户端路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/flowx/client-events` | SSE：`hello` 和 `modules` 事件携带当前客户端插件清单 `{ plugins: [{ name, url, rev }] }` |
| GET | `/flowx/client/:name.js?rev=...` | 按名称读取当前入口，多文件插件以 307 重定向到带版本的路径 |
| GET | `/flowx/client/:name/:rev/*` | 当前版本的入口及子模块，旧版本或未发布的文件返回 404 |
| GET | `/flowx/vendor/dropdown.js` | 首方视图共用的单选下拉框模块 |
| GET | `/flowx/vendor/modal.js` | 首方视图共用的确认、输入和手动复制弹窗模块 |
| GET | `/flowx/vendor/react.js` | 共享 React 运行时（React + React DOM + JSX runtime，一个 ESM） |

## Webhook

[trigger-webhook](../plugins/trigger-webhook/src/index.ts) 按配置注册独立的 POST 路由。以下片段放在主机配置的 `plugins` 下。先为主机设置 `FLOWX_WEBHOOK_SECRET` 环境变量，并用目标工作流的实际 ID 替换示例值。

```json
{
  "trigger-webhook": {
    "hooks": [
      { "id": "start", "path": "/hooks/start", "definitionId": "your-workflow-id", "secretEnv": "FLOWX_WEBHOOK_SECRET" },
      { "id": "answer", "path": "/hooks/answer", "action": "resume", "secretEnv": "FLOWX_WEBHOOK_SECRET" }
    ]
  }
}
```

这两条路由自行校验 `x-flowx-secret` 请求头。第一条以请求体为运行输入。如果固定 `input` 和请求体都是普通对象，会浅合并并优先使用请求体。第二条接收 `{ waitId, payload }`，仅适用于普通等待。省略密钥配置时插件不会校验密钥，请限制路由的访问范围。
