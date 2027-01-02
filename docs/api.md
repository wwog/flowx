# HTTP API 与事件流

[系统架构](architecture.md) · [运行与恢复](runtime.md) · [插件开发](extensions.md)

默认地址为 `http://127.0.0.1:8787`。有请求体时使用 `Content-Type: application/json`。路径里的 `:id`、`:runId` 和 `:waitId` 需要换成实际值。下表按提供接口的插件分组，停用对应插件会影响接口可用性。

默认可直接访问页面、API 和 SSE，无需提供登录凭据。浏览器对普通路由的写请求应从工作台同源发出。Apps 和 Agent 的特定请求头、OAuth 回调校验及 Webhook 密钥仍由各插件处理。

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
| PUT | `/api/workflows/:id/graph` | 接收 `{ title?, description?, nodes, edges, confirmStop? }`。需要确认停止时返回 409（`TRIGGERS_ENABLED` 或 `RUN_ACTIVE`），用户同意后带 `confirmStop: true` 重提。校验后写入画布文件并返回 `{ ok, workflow }`。允许连线未完成。重复 ID、无效端口或非法连线返回 400 `INVALID_GRAPH`。保存或删除时发现源文件内容已变更，返回 409 `INVALID_STATE`。保存、删除、克隆、导出和切换触发开关可带 `If-Match: "当前 revision"`，版本不匹配返回 412 `REVISION_CHANGED`。`If-Match: *` 仅要求工作流存在。带条件且目标不存在返回 412 `DEFINITION_NOT_FOUND` |
| GET | `/api/nodes` | 可用节点的 `name/title/description/effect/builtin/plugin/help/inputSchema/outputSchema`、重试配置 `retrySchema` 和手动、定时及插件触发器的配置 schema。另有 `disabledNodes: [{ name, plugin }]` 标识已停用且当前无可用提供者的类型 |
| GET | `/api/triggers` | 触发器描述列表（没有 triggers 服务时为空数组） |

列表（含 `?checks=1`）、单个工作流和画布保存响应中的 `needsManualEnable` 表示该工作流因插件或 Apps 自动停用，仍依赖原停用来源，且当前检查通过，可以手动开启。领取提醒后该值仍为 `true`。主动切换开关后该值为 `false`。

读取工作流列表（含 `?checks=1`）或保存画布时，响应可带 `pendingEnable` 数组，仅含尚未领取弹窗提醒的候选工作流 ID。工作台在打开、刷新或保存后，通过 `POST /api/workflows/enable-reminders` 提交 `{ ids: string[] }`。主机重新检查当前版本，返回 `{ workflowsToEnable: [{ id, title }] }`，只消费实际返回的提醒，保留关闭的自动触发开关。

导入、克隆、读取和保存返回的工作流含 `check.issues`。每项包含 `nodeId`、`kind`、`message` 和可选的 `field`。其中 `plugin` 表示插件不可用，`input` 表示固定输入不符合要求，`local` 表示节点的本机检查发现问题。未完成画布另有 `check.incompleteReason`。本机问题不阻止导入和保存，非法连线等结构错误仍返回 400。导出文件和运行快照不包含 `check`。

## 运行与等待

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/events` | SSE 流：`hello`、`run-event`、`nodes-changed`、`workflows-changed`。15s 注释心跳 |
| GET | `/api/status/events` | SSE 首次连接和重连发 `hello`，数量变化发 `status`。完整快照含 `workflows`、`running`、`waiting`、`retry_wait` 和 `interrupted` 计数，不含运行内容。`device-link` 仅通知桌面面板重新读取设备列表，事件不含设备信息 |
| GET | `/api/status/runs` | 导航角标的运行列表 `{ runs }`。仅返回状态为 `running` 的执行，每项含 `runId`、`definitionId`、`title` 和 `createdAt`，同一工作流的多次执行各占一项 |
| POST | `/api/runs` | body `{ definitionId, revision?, input?, target? }` → `{ runId }`。手动执行，跳过触发器。指定 revision 时仅允许启动匹配的当前版本，版本已变更或删除返回 412 |
| GET | `/api/runs/:runId/terminal` | 当前 Bash 调用的 SSE 流。连接时和输出更新时发送 `terminal` 快照，字段为 `runId, callIndex, attempt, chunks`。每个片段含 `stream`（stdout 或 stderr）和 `chunk` 文本。最多保留 64 段、8192 个 UTF-16 码元。调用结束发送 `end` 并关闭，无在途 Bash 调用返回 204 |
| GET | `/api/runs?status=&definitionId=` | run 快照列表。指定 `definitionId` 且不按状态筛选时，加 `overview=1` 可同时获取所有工作流的版本 `revision`、显示名 `title`、启用状态、在途状态、当前中断数量 `interrupted` 和下次定时时间。因依赖问题自动停用的工作流另带 `autoPaused: true`，是否已可开启以 `needsManualEnable` 为准 |
| GET | `/api/runs?definitionId=demo&page=1&pageSize=10` | 提供任一分页参数即返回运行摘要和 `total`、`page`、`pageSize`。页码从 1 开始，每页默认 10 条，最多 100 条。可选 `status`、`trigger`（如 `manual`、`schedule`、`workflow`、`webhook`）和 `q`（运行 ID 片段，忽略大小写）。启用 `overview=1` 时，列表和概览仅统计当前实例，分页时还返回当前实例的在途运行 `activeRuns`。省略概览参数仍可查询同 ID 工作流的全部历史 |
| GET | `/api/runs/:runId` | 返回 `{ run, events, workflow }`，其中 `workflow` 包含运行固定版本的 `id/title/description/revision/triggers/graph`，快照缺失时为 `null`。包含 Bash 调用时，`run.terminalPrompts` 按 `callIndex` 提供只读提示符，主机信息不可用时省略 |
| POST | `/api/runs/:runId/cancel` | body `{ reason? }` |
| POST | `/api/runs/:runId/retry` | 仅 `interrupted` 可用。必须传 `{ callIndex, attempt }`，两者均为正整数。缺失或格式错误返回 400，目标已变化返回 409。 |
| POST | `/api/runs/:runId/confirm` | `{ callIndex, attempt, output }`。用已核实的外部结果继续，参数取自运行详情中的 `interruption`，要求 `canConfirm` 为真。 |
| GET | `/api/waits?onlyOpen=1&runId=` | wait 列表 |
| GET | `/api/waits/:waitId` | 单个 wait |
| POST | `/api/waits/:waitId/resume` | body `{ payload }`，插件托管的等待（`managed: true`）不接受手动应答 |

运行详情和摘要中的 `workflowInstanceId` 标识启动时的工作流实例。保存新版本保留该标识，删除后用相同的 `definitionId` 重建会生成新标识。

省略 `target` 会运行整个工作流。指定 `"target":{"mode":"through","nodeId":"build"}` 会从入口执行到 build，包含该步骤。指定 `mode: "only"` 仅执行 build，默认上下文只有输入和空的 `prev`。两种方式都要求完整可运行的画布。未知节点、触发器、单独运行循环控制节点或无效模式返回 400 `INVALID_TARGET`。分支无法到达目标时，运行以 `TARGET_NOT_REACHED` 失败。运行详情和摘要均包含本次指定的 `target`。

单步执行可传 `"target":{"mode":"only","nodeId":"build","reuseRunId":"来源运行ID"}`。来源须是同一工作流已结束的运行。主机恢复 build 执行前的上游变量，省略 `input` 时沿用来源输入，显式传入则覆盖输入。来源不可用或路径不匹配时返回 400 `UPSTREAM_UNAVAILABLE`，不启动新运行。`through` 携带 `reuseRunId` 返回 400 `INVALID_TARGET`。

`GET /api/nodes` 的 `builtinWorkflow` 标明内置工作流专属节点所属的定义 ID，普通画板不可添加此类节点。

`GET /api/nodes` 的 `inputSchema` 描述解析前的输入，有默认值的可省略字段不列入 `required`。`outputSchema` 描述解析后的输出。顶层 `retrySchema` 提供重试参数的默认值和范围。保存画布时把 `retry` 放在步骤的 `config` 同级。循环节点使用 `config.onError`，取值 `fail`、`skip` 或 `collect`。无效策略返回 400。已处理的 `step/failed` 带 `handled`，运行仍可能完成。详见[单项失败处理](runtime.md#单项失败处理)。

`/api/events`、`/flowx/client-events` 和 `/api/agent/events` 每 15 秒发送一次注释心跳。保存、删除、改名和切换自动触发会发送 `workflows-changed`，客户端可通过 `overview=1` 核对版本。变化通知不补发，重连后应重新查询快照。`GET /api/runs/:runId` 从同一份日志生成运行状态和事件列表。微信绑定状态变化触发 `nodes-changed`，重新查询 `GET /api/nodes` 可获取当前可用的[微信节点](apps.md#微信工作流节点)。普通等待用 `resume` 应答，微信收取节点的等待只由插件处理。外部结果未知的中断用 `confirm` 补录已核实的结果，或经人工判断后用 `retry` 重试。详见[运行时状态与事件](runtime.md)。

## 互联协议

桌面托管主机在原回环端口提供 `GET /api/device-link`、`PUT /api/device-link` 和 `DELETE /api/device-link`，由桌面脚本携带本次启动的管理密钥。PUT 发送 `{ "mode": "lan", "enabled": true }` 切换访问，`mode` 为 `lan` 或 `remote`，`enabled` 为布尔值。也可单独发送 `{ "durationHours": 168 }` 设置新配对有效期，支持 1、24、168、720、2160、4320、8760 小时。三个接口均返回两个入口的当前状态、配对列表和 `durationHours`（默认 720）。本机调试 URL 不受互联协议管控。

- `lan` 关闭时为 `null`，开启后含一次性配对链接 `url` 和二维码数据 URL `image`。找不到可用的局域网地址或无法监听时返回 503 `LAN_UNAVAILABLE`。
- `remote.state` 取值为 `unavailable`（未加载 Cloudflare Tunnel 插件）、`missing`（缺少 cloudflared）、`stopped`、`starting`、`running` 或 `failed`。运行时的 `remote.link` 与 `lan` 结构相同，失败时提供 `remote.error`。启动和配对结果通过 `device-link` 变更通知触发重新读取。
- `devices` 按配对时间升序列出有效的授权。每项含随机 `id`、显示名称 `name`、连接方式 `mode`、配对时间 `pairedAt`、到期时间 `expiresAt`、最后访问时间 `lastSeenAt`（均为 Unix 毫秒）和布尔值 `online`。桌面端可用相同的管理密钥请求 `GET /api/device-link/devices`，单独获取此数组。

DELETE 的 JSON 请求体接受 `{ "id": "…" }` 或 `{ "ids": ["…", "…"] }`。批量解除只撤销所列的授权，重复解除返回当前状态。解除和到期会断开在途响应及事件订阅，仍在读取请求体或等待访问检查的请求不会进入路由。已经执行的操作不会回滚。关闭访问保留有效授权，复用原入口时可恢复。

所有互联入口共用以下流程。

- `GET /pair` 返回配对页，预览不消费配对码。未认证的浏览器访问根页面也显示配对页。
- 同源 `POST /pair` 优先验证已有凭据，成功时返回 204，不消耗新码。首次配对通过 `x-flowx-pair` 提交一次性码，成功返回 204 并通过 Set-Cookie 签发凭据。缺少身份和配对码返回 401，来源错误返回 403，配对码失效或旧授权无效返回 410。配对码只允许一个新设备成功兑换。
- `GET /session` 验证浏览器是否带回有效凭据，成功返回 204。其余页面、资源和 API 均需有效授权。未授权时返回 401 和 `x-flowx-pair: required`。所有写入必须携带与入口完全一致的 Origin。Cookie 仅用于认证，签发后有效期固定。

配对监听接受已认证的同源 `POST /api/device-link/heartbeat`。成功时返回 204，主机只更新当前配对的 `lastSeenAt`。凭据缺失或失效返回 401，来源不匹配返回 403。首次配对时 `lastSeenAt` 等于 `pairedAt`，当前会话中距配对或最后心跳不足 60 秒时 `online` 为真。关闭入口后立即离线。

远程入口的事件接口以长轮询返回 `{ id, events, closed }`。每条事件包含事件名和 JSON 字符串，下一次 GET 在同一路径通过 `x-flowx-events` 传回订阅 ID。订阅失效返回 410，客户端重新请求初始快照。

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
| GET | `/api/festivals` | 返回 `{ active, preview, refreshAfterMs }`。自动日历的 `active` 为 `null` 或 `{ id, date }`，其中 `date` 为节日当天的公历日期 `YYYY-MM-DD`。跟随日期时 `preview` 为 `null`，手动预览时为 `{ id, selectedAt }`，时间为主机的 Unix 毫秒时间戳。刷新间隔为距主机下一次本地午夜的毫秒数 |
| POST | `/api/festivals/preview` | 传入 `{ id }` 手动选择节日并记录本次选择时间，传入 `{ id: null }` 立即恢复跟随日期。成功返回 `{ ok: true }` 并通知各窗口刷新。无效节日返回 400 |
| POST | `/api/festivals/intro` | 传入自动日历的 `{ id, date }`。每次主机启动后，每个节日仅首次匹配当前日历的请求返回 `{ play: true }`。恢复预览时可传 `{ preview: true }`，仅在存在手动选择且本次启动尚未播放时获准，保留自动模式的播放机会。其余请求返回 `{ play: false }` |
| GET | `/api/festivals/<file>.webp` | 读取[图集清单](../packages/festivals/src/artwork.ts)中的两张云朵图集和两张装饰图集 |
| GET | `/api/festivals/decoration/:view` | 返回透明窗饰的独立 HTML。允许的视图包括 `spring-left`、`spring-right`、`spring-top`、`new-year`、`labour`、`national` 和 `christmas`，其他名称返回 404 |

开关和单次关闭状态保存在 `flowx-festivals` 的页面分区。主机分区保存手动选择，仅在主机启动时清除已满 24 小时的预览。日历接口的 `active` 始终按主机日期计算，独立于预览选择和关闭状态。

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

插件信息与市场列表可返回 `platforms` 和 `platformError`。前者是[主机平台](extensions.md#主机平台)目标，后者仅在不兼容时给出原因。不兼容的预览、安装、更新、启用或重载返回 409 `UNSUPPORTED_PLATFORM`，批量操作按项返回错误。市场更新统计会跳过不兼容版本。

浏览器上传插件、导出插件包和市场投稿均限制为每个插件最多 4000 个文件、合计 32 MiB 原始内容。接收插件文件的 JSON 请求体上限为 48 MiB，包含 Base64 编码和文件路径。

重新启用插件的响应可另带 `workflowsToEnable: [{ id, title }]`。只列出此前自动停用、仍依赖本次恢复的插件且已通过完整编译检查的工作流。列表为空时省略。若 `restartRequired` 为真，等待重启后再检查。

若停用或移除需要关闭自动触发或取消任务，先展示预览，再把用户确认的 `fingerprint` 作为 `confirmation` 提交。缺少确认或预览已变化时返回 409 `PLUGIN_STOP_REQUIRED`，须重新预览。取消后等待节点退出，清理超过 5 秒返回 409 `PLUGIN_BUSY`。已取消的运行保持终态。缺少节点时，开启工作流自动触发会返回 400 `NODE_NOT_FOUND`。

## 插件市场

内置插件 `flowx-marketplace` 提供下列接口。仓库对象含 `id`、`url`、`ref` 和 `dir`。默认仓库 ID 为 `flowx`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/marketplace/updates` | 返回 `{ count, repositories, plugins, catalogs, installed, checking, failed, githubConnected }`。`count` 是去重后的更新数量，`repositories` 以仓库 ID 为键返回各仓库非零数量，`installed` 以插件名为键返回本机安装副本的版本，`checking` 表示检测中，`failed` 列出刷新失败的仓库 ID。仅读取已取得的索引和本地版本 |
| POST | `/api/marketplace/updates/refresh` | 异步重新检测全部市场，返回 `{ ok: true }`。检测中重复请求会复用当前检测 |
| GET | `/api/marketplace/repositories` | 返回 `{ repositories }`，只读取仓库配置 |
| POST | `/api/marketplace/repositories` | 提交 `{ url, ref?, dir? }`，验证[市场索引](extensions.md#插件市场与仓库格式)后保存并返回该仓库的插件列表 |
| DELETE | `/api/marketplace/repositories/:id` | 移除自定义仓库及其缓存，保留已安装插件。默认仓库不可移除 |
| GET | `/api/marketplace/repositories/:id/plugins` | 从数据库返回 `{ repository, revision, source, plugins }`。仅在无缓存时等待正在进行的检测，仍无结果时返回 503。索引项可含类型数组 `types` 和推荐文案 `banner`。相对路径图片转为 data URL。高于本地安装副本版本的项带 `updateFrom`（本地版本） |
| POST | `/api/marketplace/repositories/:id/refresh` | 异步刷新指定仓库，返回 `{ ok: true }`。同一仓库复用正在进行的检测 |
| POST | `/api/marketplace/repositories/:id/preview` | 提交 `{ name, revision, updateFrom? }`，新装省略 `updateFrom`。返回本地预览字段及实际预览的 `revision`、`source` |
| POST | `/api/marketplace/repositories/:id/update` | 提交 `{ name, revision, updateFrom, fingerprint }`。只接受版本更高的同名安装副本，返回格式同安装 |
| POST | `/api/marketplace/repositories/:id/install` | 提交 `{ name, revision, fingerprint? }`。成功返回 `{ ok, plugin, installedDir, restartRequired, hotReloaded }`。仓库更新或同名冲突返回 409 |

主机就绪后异步刷新各仓库索引。客户端在连接或重连 `/flowx/client-events` 时读取更新摘要，收到 `invalidate` 事件且 `key` 为 `marketplace` 时重新读取。`catalogs` 按配置顺序列出 `{ repository, revision?, imageCount?, checking, updateFrom }`，`imageCount` 为带图标的条目数，无缓存时省略 `revision` 和 `imageCount`。`updateFrom` 以可更新的插件名为键，值为本地版本。刷新失败时沿用上次成功的列表和 revision。客户端在 revision 或 imageCount 变化时重新读取当前仓库的列表。

更新列表 `plugins` 按插件名排序，同名取最高版本，版本相等时按仓库配置顺序选取。每项包含 `name`、`title?`、`description`、`types?`、`updateFrom`、`version`、`repository`、`revision`、`source`。跨市场更新按仓库分组预览，在一次审批中展示所有成功的预览及其来源，再按原仓库和 revision 分组提交更新。

市场预览和更新也接受批量请求 `{ revision, items: [...] }`，每个元素包含单项参数中除 `revision` 外的字段，名称不可重复。批量预览返回 `{ revision, source, results }`，批量更新返回 `{ results }`，按请求顺序逐项返回结果或 `{ name, error: { code, message } }`。

列表的 `source` 为 `git`，默认市场从 [wwog/flowx-marketplace](https://github.com/wwog/flowx-marketplace) 的 `main` 分支根目录读取索引和插件。预览传入列表的 `revision`。若仓库有新提交，主机用本次快照更新缓存并继续预览同名插件。用户批准后，安装和更新须提交**预览返回的** `revision` 和每个插件的 `fingerprint`。若仓库再次变化，主机同步缓存并返回 409 `MARKET_CHANGED`，整组须重新预览。直接调用安装接口可省略指纹，此时调用方自行确认来源。

### 默认市场投稿

`GET /api/marketplace/submissions` 返回可选源码、草稿、当前连接账号及其投稿记录。`owned` 列出默认市场归该账号所有的插件名称、标题与版本，`categories` 为下架原因选项。下列 POST 均以 `/api/marketplace/submissions` 为前缀，使用 JSON 和 `X-Flowx-Apps: 1`。主机检查请求来源。收到 `invalidate` 的 `submissions` 通知后重新读取本机状态。

| 路径 | 用法 |
| --- | --- |
| `/inspect` | 传入 `source`，选择列表中的 `dev:名称`、`external:名称`、`installed:名称`，或 `folder` 和 `files: [{path, contentBase64}]`，静态读取名称、版本、支持平台、可用图片及注册项，从清单预填 `title`、`description`、`types` 和 `image` |
| `/draft`、`/discard` | 保存来源与投稿信息 `{title, description, types, platforms, image, notes}`，或用 `{name}` 删除草稿 |
| `/preview` | 提交来源和投稿信息。`platforms` 省略时保留源清单，传空数组清除限制，传非空数组指定发布平台。返回文件差异、索引项、PR 标题及正文、账号和一次性 `ticket`。`previous` 为空表示首次投稿，升级时为原版本 |
| `/file` | 带上原输入、`ticket` 和列表中的 `path`，核对后可查看不超过 512 KiB 的文本文件，修改项同时展示原版 |
| `/submit` | 重新提交原输入，增加 `ticket` 和 `confirm: true`。只有取得用户明确授权后才可调用。重复、过期或内容变化须重新确认 |
| `/delist-preview` | 提交 `{ name, version, category, reason }`，返回公开说明、删除文件列表、下架记录路径及一次性 `ticket` |
| `/delist-submit` | 原样提交上一步的申请字段，附 `ticket` 和 `confirm: true`，创建或更新下架 PR |
| `/refresh` | 同步当前账号的 PR、检查、审核意见及合并状态，按需触发默认市场刷新 |

预览和提交均以 GitHub 当前账号及 `wwog/flowx-marketplace:main` 为准。投稿只写插件目录。表单将简介和平台写入投稿副本的 `plugin.json` 顶层，展示名、分类、图标和核验后的署名写入 `marketplace`。更新说明只进入 PR。预览、文件内容、大小和确认票据均按最终副本计算。投稿 PR 禁止改动 `listings/` 和 `index.jsonl`，合并后由 GitHub Actions 自动生成。升级仅限原投稿人，须提高版本并保留已有文件。下架仅限原投稿人，申请不接受客户端指定删除路径。返回记录的 `delist` 字段包含类别和说明。合并后从 `merged` 同步到 `delisted`，关闭未合并则为 `closed`。客户端不能指定投稿人或授权范围。原投稿人缺失、不唯一或与账号不符返回 403 `PLUGIN_AUTHOR_MISMATCH`，版本或文件范围无效返回 400 `INVALID_PUBLICATION`，账号或已确认内容变化须重新预览。

### 默认市场审核

审核接口使用 `/api/marketplace/reviews/<操作>` 和 `X-Flowx-Apps: 1`。摘要使用 GET，其余操作使用 POST 和 JSON。主机逐次核对当前账号与仓库。除摘要外，非所有者访问审核数据返回 403。除 `summary` 和 `list` 外，传入列表中的 `number`、`head`、`base`。PR 关闭或提交发生变化时返回 409，重新获取列表再审核。

| 操作 | 行为 |
| --- | --- |
| `summary` | 市场在本机已连接 GitHub 时读取。返回 `canReview`，核实为仓库所有者时另返回 `count`。计入所有分页中他人提交、非草稿、当前提交尚未批准或要求修改的开放 PR |
| `list` | 列出目标为 main 的开放 PR，待审优先。返回 `items`、`more` 和全量待审数 `count`，`page` 从 1 开始，每页 30 条 |
| `detail` | 返回文件、差异、市场校验、近期本人审核、合并条件和 AI 可用性。差异总计最多 30 万字符，缺失或截断时标记 `incomplete` 和文件级 `partial` |
| `ai` | 传 `confirm: true`，将 PR 说明及差异交给只读 Codex，返回 `suggestion`，不写 GitHub |
| `submit` | 传 `confirm: true`、`event`（`COMMENT`、`REQUEST_CHANGES`、`APPROVE`）和 `body`。只有批准可省略正文 |
| `merge` | 另传 `confirm: true`，核实市场检查通过及当前提交已获所有者批准后合并。所有者本人的 PR 免自批 |

## 市场插件的接口

下列接口随[对应插件](extensions.md#市场插件的节点和页面)启用。GET 使用查询参数，POST 使用 JSON 请求体。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/rss/status` | 只读本机缓存，返回未读总数 `unread`、自动刷新开关 `autoRefresh` 和下次复查缓存的间隔 `checkAfterMs`（毫秒，`null` 表示无需复查） |
| GET | `/api/rss` | 返回上述摘要和 `feeds`，包含来源、文章、已读状态和上次刷新错误。不会请求订阅源 |
| POST | `/api/rss/feeds`、`/api/rss/refresh`、`/api/rss/read` | 分别用 `{ url }` 添加订阅、无参数手动刷新所有来源、用 `{ ids, read }` 修改阅读状态。返回更新后的摘要和 `feeds` |
| POST | `/api/rss/settings` | 用 `{ autoRefresh: boolean }` 设置是否每天在本机零点自动刷新，默认开启。返回更新后的摘要和 `feeds` |
| DELETE | `/api/rss/feeds/:id` | 移除一个来源，返回更新后的摘要和 `feeds` |
| GET | `/api/city-weather/search` | 用 `name` 搜索城市，返回 `{ results }` |
| GET | `/api/city-weather/forecast` | 用 `city` 查询，可同时指定 `latitude` 和 `longitude`。返回当前天气、七天预报和获取时间 |

## 主机文件选择器

`flowx-file-picker` 提供 `POST /api/file-picker/list`，请求头为 `X-Flowx-File-Picker: 1`。JSON 必填 `mode`，取值 `directory` 时只列目录，`file` 时同时列出普通文件。可选的 `path` 是主机上的绝对目录，省略时从主机账号的主目录开始。`hidden` 默认为 `false`，隐藏点开头的名称。`offset` 是从 0 开始的非负整数。

返回真实目录 `cwd`、上级目录 `parent`（根目录时为 `null`）、总数 `total` 和最多 200 项 `entries`。目录在前，每项含 `name`、`path` 和布尔值 `directory`。接口只返回目录项，不返回文件内容。可见范围由主机运行账号的文件系统权限决定，请只向可信用户开放。

## Agent

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agent/mascot.webp` | Agent 新聊天的默认吉祥物头像，透明 WebP，独立于节日插件 |
| GET | `/api/agent/running` | 导航角标的会话列表 `{ chats }`。按当前轮次启动顺序返回 `id`、`title`、`project`、`projectName`、`channel`（非通讯会话为 `null`）和 `workflow`（是否由工作流调用）。不含消息正文、排队和直发任务 |
| GET | `/api/agent/tasks/center` | 任务中心「会话与委托」快照，排除最新轮次为工作流任务的会话。包含 `cursor`、可见会话状态 `chats`、个人调度和关注回执 `dispatches`、持续目标 `goals`。每类最近 30 项及未结束项，附关联会话的定位信息。当前回执可含 `request`，通过 `dispatch-reply` 回复。目标的 `turn` 关联回执的 `turn`，回执的 `current` 指向执行轮次，目标回执另含 `goal` 和 `stage`。不返回手机投递对象、提供者会话密钥或完整对话历史 |
| GET | `/api/agent/tasks/workflows` | 任务中心「工作流调度」快照，含 `cursor`、可筛选的项目 `projects` 和工作流任务 `tasks`。列出全部在途及最近 50 个未归档的已结束任务。按轮次返回 `nodeId`、`runId`、`callIndex`、`attempt`、状态和可选的调度配置 `schedule`（`concurrency`、`maxQueued`、`worktree`） |
| GET | `/api/agent`、`/api/agent/models/:provider` | 前者返回提供者、项目（`self: true` 标记默认的 flowx 项目）、普通会话 `chats`、通讯会话 `channels`和设置。手动会话未命名时，`chats[].title` 优先显示首条消息的单行文字预览，常见凭据已遮盖。`chats` 中未绑定项目的会话以 `project: ""` 标识。`chats` 和 `channels` 的 `pinned` 表示是否置顶。`chats` 中的 `workflowRun` 提供创建会话的首轮 `definitionId` 和 `runId`，手动会话为 `null`。普通会话的 `available` 表示提供者及归属插件匹配，`lastTurn` 和 `lastStatus` 是最新可见轮次及状态，`stalled` 为真表示调度或关注的任务长时间无新进展。`channels[].watches` 列出关注的 `scope`、`target` 和 `title`。Personal Agent 在 `channels` 中只占一项。`connected` 表示可使用个人会话，`targets` 列出当前绑定的 `id`、`name`、`title` 和可选的 `sendBlocked` 原因。工作流 `approvalChat` 指向绑定 ID。模型接口可带 `?channel=<已连接的通讯会话 ID>` 获取该会话的默认模型和推理强度 |
| GET | `/api/agent/chats/:id`、`/api/agent/events` | 对话快照与待确认请求、SSE 更新。未绑定项目的对话快照含主机工作目录 `workspace`，用于解析回复中的相对路径。包含工具操作的成功轮次通过 `turn.durationMs` 返回执行用时（毫秒），从实际启动算起，不含排队时间。个人会话额外返回 `dispatches` 与 `workflowMessages`。可选正整数 `page` 默认 1，返回最近 `40 × page` 轮及相应范围的工作流消息、最近回执和未解决请求。`more: true` 表示仍有历史，同时提供去重的 `children` 子会话索引。调度的 `approved` 记录 PA 代批次数。SSE 的 `dispatch` 按个人会话 `chat` 和任务 `turn`（首次目标轮次）合并回执。`current` 是当前目标轮次，`request` 为可选的当前审批或提问，`finished` 在等待回答时仍为 0。`source` 为来源轮次，界面直接操作时可为 `null`。`watch` 是关注 ID，显式调度时为空。取消关注会对移除的卡片发送 `removed: true`。`target` 为目标会话，`afterTurn` 标记展示位置，尚无个人消息时为 `null`，`status` 和 `summary` 提供状态及结果摘录。`delivery` 记录手机通知状态，取值为 `null`、`pending`、`sending`、`sent`、`skipped` 或 `uncertain`。SSE 的 `workflow-message` 按 `chat`、`id` 新增或替换同一条记录，`direction` 为 `sent` 或 `received`，`afterTurn` 为上一轮次 ID 或 `null`，`runs` 列出关联运行及工作流信息。个人会话运行时只允许回答结构化提问。普通会话 `turn.steerable` 为真时可补充文字和文件，`turn.steerImages` 为真时还可补充图片。`requests` 中异步提问带 `async: true`、`itemId` 和 `questions`，其他请求使用 `reply` |
| POST | `/api/agent/chats/:id/mode` | 需 `X-Flowx-Agent: 1`。仅已连接的通讯会话可提交 `{ previous, mode, confirmed? }`。模式须来自所属提供者。带 `confirmation` 的模式要求额外确认并传 `confirmed: true`。当前值与 `previous` 不符时返回 409。修改后清空会话授权，从下一轮起使用新权限。`GET /api/agent` 中的 `channels[].runningMode` 表示在途轮次的模式，`mode` 表示下一轮模式。不能通过发消息切换权限 |
| POST | `/api/agent/attachments?name=<文件名>` | 携带 `X-Flowx-Agent: 1`、`Content-Type: application/octet-stream` 和 `Content-Length` 上传单个文件的原始字节，返回一次性引用 `{ upload }`。名称不含路径分隔符或控制字符，最长 255 字节。未提交的上传在 30 分钟后或主机重启时清理 |
| GET | `/api/agent/automations` | 独立的 PA 内置工作流列表，每项含 `id,title,description,trigger,node,enabled`，运行时提供 `revision` 和可选最近运行 `latest`。定义不出现在普通工作流列表。 |
| POST | `/api/agent/automations` | 需 `X-Flowx-Agent: 1`，提交 `{ id, enabled }` 切换整类自动执行。返回更新后的列表。不提供删除或编辑内置定义的接口。 |
| GET | `/api/agent/chats/:id/wiki` | 个人会话的 Markdown 目录 `index`、变更记录 `log`、主题页 `pages` 和来源 `sources`。每页含路径、正文、版本、链接、反向链接、缺失目标和内容重复的页面。另含 `stale,expired` 和可选待确认项 `review`。来源的 `body` 是该版本正文。 |
| GET | `/api/agent/chats/:id/organizer` | 个人会话的任务汇总 `summary`、主题 `memories`、定时委托 `schedules`、持续目标 `goals` 和已停用的内置工作流 ID `paused`，不含绑定 ID。 |
| POST | `/api/agent/chats/:id/organizer` | `operation` 取 `remember`（`key,value,revision?`）、`forget`（`key,revision?`）、`schedule` 或 `scheduleControl`。新增页面传 `revision: null`，修改时传读到的版本，过期返回 409。委托使用 `kind: summary` 或 `kind: dispatch`，后者还需 `chat,text`。时间指定带偏移量的 ISO `at` 或五段 `cron`，可选 IANA `timezone`。控制操作传 `id` 和 `action: pause / resume / delete`。早晚简报传 `kind: briefing` 和可选的 `morning,evening,quiet,timezone`，时间用 `HH:mm`，免打扰用 `HH:mm-HH:mm`。 |
| POST | `/api/agent/chats/:id/organizer` | `operation: goal` 提交 `title,steps,verify,repairs?,finalize?,requestId?`。1 到 8 步，首步或切换会话时选 `{chat,text}` 或 `{project,title,text}`，后续步骤可只传 `{text}` 沿用上一会话。同一计划内按项目和名称复用新会话。定向修正 0 到 2 次，默认 1 次。独立验收后才执行 `finalize`。本地请求重试应沿用相同 `requestId`。 |
| POST | `/api/agent/chats/:id/organizer` | `goals` 分页列出目标，`phase` 为 `work / verify / repair / finalize`，`repair.index` 与重新规划时的 `repair.remaining` 均从 0 开始。`checks` 是当前验收轮次的有效检查数。`goalControl` 必传 `id,revision,action`，支持 `pause / resume / retry / cancel / confirm`。仅当 `blocked` 且 `uncertain` 为真时可用 `confirm` 提交 `evidence`，最多 600 字符，确认该步已经完成。修订号不符返回 409。 |
| POST | `/api/agent/chats/:id/organizer` | `restoreMemory` 传 `key,revision,version`，其中 `version` 为旧版本 ID。`resolveMemory` 传 `key,revision,id,accept`，其中 `id` 为待确认项 ID。两项均要求当前版本匹配。 |
| POST | `/api/agent/chats/:id/watch` | 在个人会话中提交 `{ scope, target, enabled }`。`scope` 为 `chat` 或 `project`，`target` 为对应 ID。`enabled` 为布尔值。取消关注不停止任务 |
| POST | `/api/agent/chats/:id/control` | 在个人会话中提交 `{ target, turn, action, text? }`。使用目标普通会话 ID 和最新轮次 ID。操作可选 `stop`、`steer`、`retry` 或 `continue`。追加指令须提供文字，继续执行可选文字。重试仅限失败或中断的轮次。过期轮次返回 409 |
| POST | `/api/agent/chats/:id/dispatch-reply` | 在个人会话提交 `{ target, turn, current, request, accept, scope?, answers? }`。`request` 使用调度卡片的 `request.id`。审批范围和阻塞式提问沿用目标会话的 `reply` 校验。异步提问提交 `accept: true` 和按题目 ID 索引的 `answers`，由主机向原轮次补充消息或续聊。成功返回 `{ ok: true }`，过期或已处理的请求返回 409 |
| POST | `/api/agent/chats/:id/steer` | 提交 `{ turn, text?, images?, files?, request?, answers? }`，`request` 指定异步提问 ID。提供者确认收到后写入本轮 `user` 消息。请求失效、发送冲突或无法确认送达时返回 409，不会自动重发或另开轮次。若提问已成为上一轮的最终消息，可用 `/api/agent/turns` 发送答案并传 `after` 指定上一轮 ID，期间若已有新轮次则返回 409 |
| GET | `/api/agent/chats/:id/summary` | 会话开始时间 `startedAt`、消息条数 `messageCount` 和最后消息时间 `lastMessageAt`。时间为 Unix 毫秒，未记录时为 `null`。不返回消息正文 |
| POST | `/api/agent/chats/:id/activity-order` | 需 `X-Flowx-Agent: 1`。传入已完成的项目轮次 ID `turn`。主机用该轮保存的原生会话位置读取记录，按原生顺序返回本轮已有的 `{ id, action? }` 列表。命令的 `action` 可含子操作 `steps` 和耗时 `durationMs`。不返回消息正文、命令输出或图片。没有可用的原生记录时返回空数组 |
| GET | `/api/agent/chats/:id/history-preview` | `mode=messages` 返回候选文本预算 `used/limit`（UTF-16 代码单元）、`retained/total`（保留轮次/符合条件轮次）、`maxTurns` 及按时间排列的 `turns[{id,units,partial}]`。`provider` 表示提供者或通讯会话管理，`unavailable` 表示提供者缺失或归属变化。无正文，不改变会话 |
| GET | `/api/agent/insights` | `days` 1–90（默认 30），`project`、`day`（YYYY-MM-DD）、`workflow` 可选，`archived` 0 或 1（默认 0），`offset` 默认 0，`limit` 1–100（默认 40）。按主机本地入队日期统计可见项目，排除通讯。返回 `totals`、按日 `days`、工具分类 `tools`、工作流 `workflows`、用量前 50 次运行 `runs`、分页 `chats`、会话数 `count` 和无时间轮次数 `undated`。日期序列忽略单日筛选，工作流列表忽略工作流筛选；人工追问和撤销不归入节点用量 |
| GET | `/api/agent/chats/:id` 的 `turns[]` 与 SSE `turn` | 历史快照新增入队时间 `startedAt`（Unix 毫秒，未知为 `null`）。轮次可带 `usage` 快照：`inputTokens`、`outputTokens`、`totalTokens`；可选 `cachedInputTokens`、`reasoningOutputTokens` 为子项，`lastInputTokens` 为最近请求输入，`modelContextWindow` 为窗口上限。`partial` 表示下界。缺失不等于零。聚合 `measured` 为含用量轮次，`partial` 为其中部分采集的轮次，缓存命中率分母 `cacheInputTokens` 仅计有缓存数据的输入 |
| POST | `/api/agent/chats/:id/file-preview` | 需 `X-Flowx-Agent: 1`。传入轮次 ID `turn` 和 `turn.changes` 中从零开始的序号 `index`。该列表每项包含 `path`、`added`、`removed`。预览返回 `lines`，每行为 `[符号, 行号, 文本]`（符号为加号、减号或空格），省略段为 `["gap", 行数]`。超过行数上限时有 `truncated: true`。序号格式无效返回 400，记录不存在或不属于该会话时返回 404 |
| POST | `/api/agent/chats/:id/tool-details` | 需 `X-Flowx-Agent: 1`。传入轮次 ID `turn` 和调用 ID `item`，返回该调用已有的 `arguments` 和 `result` 文本。有图片时附上已存张数 `imageCount`，有未保存的图片时附上 `omittedImages`。会话、轮次、调用不匹配或未记录详情时返回 404。展开的操作收到新的 `tool.detailsVersion` 后重新读取 |
| POST | `/api/agent/chats/:id/workflow-image` | 需 `X-Flowx-Agent: 1`。传入工作流消息的数字 ID `message` 和从零开始的图片序号 `index`。只返回当前会话中该条消息的本机图片，找不到返回 404 |
| POST | `/api/agent/chats/:id/tool-image` | 需 `X-Flowx-Agent: 1`。传入 `turn`、`item` 和从零开始的图片序号 `index`。生成的图片用 `index: 0`，本地缺图时可按原项目轮次向提供者读取。按原图格式返回二进制，带 `Cache-Control: no-store` 和 `X-Content-Type-Options: nosniff`。传入路径或序号格式无效返回 400，图片不存在或不属于该会话及调用时返回 404 |
| POST | `/api/agent/chats/:id/viewed-image` | 需 `X-Flowx-Agent: 1`。传入 `turn`、`item` 和 `index: 0`，按成功的查看图片记录读取当前本机图片。返回原图二进制，禁止缓存和类型嗅探。传入路径或其他序号返回 400，记录不匹配或文件不可预览返回 404 |
| GET | `/api/agent/sources/:app` | 已连接应用的候选项目 |
| POST | `/api/agent/projects`、`/api/agent/projects/:id/{binding,issue,hide}` | 添加目录、绑定或解除关联、读取工作项、移出列表。Agent 写请求均需 `X-Flowx-Agent: 1` |
| GET | `/api/agent/archive` | 返回已归档对话，包括未绑定项目的会话。标题和首轮运行信息 `workflowRun` 的规则与 `chats` 相同。通讯会话不参与普通改名、归档和恢复 |
| GET、POST | `/api/agent/settings` | 读取或保存完整设置。布尔值 `promptSuggestions` 控制提示词建议，`scrollDate` 控制滚动时的日期浮层，均默认 `true`。`syncReplies` 默认 `false`，开启后将 Personal Agent 电脑提问的最终文字、调度待办和结果提醒同步到发起时可发送的本人私聊。整数 `archiveDays` 为 0 到 3650，默认 3，0 关闭归档 |
| POST | `/api/agent/chats/:id/prompt-suggestion` | 需 `X-Flowx-Agent: 1`。提供者声明 `canSuggestPrompt` 时传入最新轮次 ID `turn`，返回 `{ turn, suggestion }`。无建议、轮次已变化或设置关闭时 `suggestion` 为 `null`。不发送消息 |
| POST | `/api/agent/tasks/issue` | 传 `app`、`site`、`project`、`id` 和 TAPD 的 `kind`，列出对应事项的任务，含已归档会话。TAPD 的 `site` 可省略 |
| POST | `/api/agent/tasks/:id/open`、`/api/agent/tasks/step` | 前者按轮次 ID 传空对象，后者传 `runId`、`callIndex`、`attempt`。必要时恢复原会话，返回 `project`、`chat`、`turn` |
| POST | `/api/agent/tasks/:id/undo` | 以已合并的修复轮次 ID 和空对象创建撤回任务，返回新任务的 `project`、`chat`、`turn`。沿用原工作区任务的调度限制，重复撤回或达到等待上限时返回 409，合并需在会话中另行确认 |
| POST | `/api/agent/chats/:id/sync` | `GET /api/agent` 中 `canSync` 为真的项目会话可提交 `{ view? }`，返回 `{ occupied, added, inProgress? }`。主机按已保存的位置同步已结束的轮次，不使用客户端提供的原生线程 ID。其他应用仍在生成时，当前窗口可在 4 秒后重试。运行中或无法核对位置时返回 409 |
| POST | `/api/agent/chats/:id/view` | 提交 `{ view, visible }` 更新窗口可见状态。`view` 是客户端为本次查看生成的标识，可见时每分钟续期一次。不会获取写入权 |
| POST | `/api/agent/chats/:id/release` | `canRelease` 表示当前持有写入权。提交 `{}` 释放空闲会话并清除会话授权，保留消息和续聊位置。运行期间返回 409 |
| POST | `/api/agent/chats/:id/pin` | 传入布尔字段 `pinned` 置顶或取消置顶。可在运行期间操作。置顶期间不自动归档，取消置顶不改变会话活动时间 |
| POST | `/api/agent/chats/:id/read` | 需 `X-Flowx-Agent: 1`。传入 `{ turn }` 确认已读。轮次 ID 来自 `GET /api/agent` 的 `chats[].unreadTurn` 或 `channels[].unreadTurn`，无未读时为 `null`。重复确认或轮次不匹配均返回 `{ ok: true }`，不会清除其他轮次的未读标记 |
| POST | `/api/agent/chats/:id/branch` | 需 `X-Flowx-Agent: 1`。对话快照的 `canBranch` 表示是否支持分支。会话空闲时提交 `{ turn }`，从该会话中已完成的指定轮次创建同项目、同提供者的新聊天，返回 `{ chat, project, provider }`。不支持时返回 400，运行中或目标轮次失效时返回 409 |
| POST | `/api/agent/turns`、`/api/agent/chats/:id/{interrupt,reply,edit,restore}` | 发消息、停止指定轮次、回复审批或提问、改名、归档或恢复。向 `interrupt` 传入 `{ turn }`，仅停止匹配的在途轮次。若该轮次正在执行或排队等待工作流调用，轮次记为 `interrupted`，对应运行记为 `cancelled`。发送时省略 `project` 或传空字符串表示未绑定项目。续聊时项目必须与原会话一致。个人会话可传 `direct: "<绑定 ID>"` 直发文字给指定渠道。失效或其他会话的绑定返回 400。缺少微信回复凭据时，直发微信返回 409 `CHANNEL_NOT_READY`。有绑定且仅在本地回复时记录 `input.localOnly: true` |

模型接口可带 `?project=<项目 ID>` 查询该目录生效的默认设置。支持速度选择的模型返回 `serviceTiers`（每项包含 `id`、`name`，可含 `kind` 和 `description`）与 `defaultServiceTier`。`POST /api/agent/turns` 的 `serviceTier` 可传档位 ID、`"default"`（固定标准速度）或 `null`（恢复跟随配置）。省略时沿用会话的选择，保存在 `chats[].serviceTier` 或 `channels[].serviceTier`。直发和插话不修改速度。

`GET /api/agent` 的 `chats[].waiting`、`channels[].waiting` 和 `GET /api/agent/tasks/workflows` 的 `tasks[].waiting` 表示当前要处理的请求。`approval` 表示操作审批，`input` 表示需回答后才能继续的提问，`asyncInput` 表示可在运行中或结束后回答的异步提问，无请求时为 `null`。会话是否仍在运行以 `running` 为准，任务状态看 `status`。

任务的 `waiting` 只反映该轮次的请求。同一会话中的其他轮次为 `null`。`POST /api/agent/tasks/issue` 返回的任务和 `GET /api/agent/chats/:id` 的 `turns[].task` 使用相同的字段。

面板提交异步回答时，`steer` 传 `turn` 和 `request`，`turns` 用 `after` 指定刚结束的提问轮次。两者均传 `answers`，不同时传正文或附件。每个问题 ID 都要提供一个值，回答为 1 至 8192 个字符的非空白字符串，跳过为 `null`。至少回答一题。主机只将已回答的题目写入纯文本 `text`，并在本轮用户消息或新轮次的 `input` 中返回按题序排列的 `responses` 数组，每项为 `{ question, answer }`。

普通消息调用 `turns` 与 `steer` 至少提供非空 `text`、图片数组 `images` 或文件数组 `files` 中的一项。`files` 每项使用上传接口返回的 `{ upload }` 或 `{ path }` 指定主机上已有文件的绝对路径。最多 16 个文件，单次上传合计最多 1 GiB。消息快照的 `input.files` 和补充消息的 `files` 返回 `{ name, path, size }` 数组。直发只支持文字。

## Apps 与应用插件

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/apps/codex/agent-memory` | 空请求读取 `{personal,ordinary}`。提交 `{scope,enabled}` 修改指定范围的原生记忆。范围为 `personal` 或 `ordinary`，值为布尔，普通会话还可传 `null` 跟随 Codex。使用 Apps 写入请求头，不能修改运行时 Wiki。 |
| GET | `/api/apps` | 应用、分类 `category`、视图名 `view`、可选站点 `workspaces`、可用连接方式、回调地址及绑定状态，不返回凭据。扫码绑定的 `method` 为 `qr`，`scanner` 指定扫码应用，`scanEnvironment` 控制环境选择。当前主机不提供已保存的扫码方式时状态为 `unavailable`。微信扫码的 `projects` 仅提供 Personal Agent 的默认项目。微信和 Telegram 等已挂接的连接器可返回 `agentChat`，包含共享的 `project` 和 `chat` |
| GET | `/api/apps/:id/icon` | 列表字段 `icon` 指向此同源地址。返回插件的 PNG 或 SVG 图标。插件省略 `icon` 时返回默认 SVG，应用不存在时返回 404 |
| GET | `/api/apps?local=1` | 只读本机绑定和展示信息，供导航预读。跳过 OAuth 刷新和扫码账号资料查询，昵称及连接状态以完整列表为准 |
| POST | `/api/apps/:id/projects`、`/issues`、`/issue`（同一应用前缀） | 按 `site` 查询项目，传 `project` 和可选 `cursor` 分页读取事项，传 `project` 和 `id` 读取详情。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/catalog` | Jira、TAPD 本地目录。`mode` 可选 `local`、`sync` 或 `full`，需要 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/options` | 读取 Jira、TAPD 节点字段候选项，需要 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/scan` | 启用桌面扫码插件的 TAPD 传 `{}`，安装 `flowx-tmm` 后 TMM 传 `{ dev }`，微信（`weixin`）传 `{ project }` 获取二维码、过期时间和 ticket。传 `{ ticket }` 查询状态，0 等待扫码、1 等待手机确认、2 已连接、3 需提交 `{ ticket, pin }`（数字字符串）。附加 `cancel: true` 取消。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/tmm/profile` | `flowx-tmm` 提供。读取当前登录昵称、环境、TMM 数据根目录和本机会话数量，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/tmm/options` | `flowx-tmm` 提供。从已连接账号读取会话选项，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/bind` | 启用令牌方式后，JSON 提交 `token` 和插件声明的表单字段，验证后绑定，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/details` | 按需读取已连接本机应用的详情，内容由插件提供，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/quotas` | 需 `X-Flowx-Apps: 1`。按需返回支持订阅查询的已连接应用数组，可传 `{ "id": "codex" }` 只查询指定应用。每项含 `id`、`name` 及 `quota`，其中 `plan`、`balance`、套餐是否可用的 `allowed` 和本地化用量菜单 `menu` 可选。`windows` 含周期分钟数、已用百分比和重置时间戳（毫秒）。`menu` 只含 `source`、`heading` 和 `rows`（每行有 `label`、`value` 及可选的 `hover`）。登录方式不支持时 `quota` 为 null，提供方失败时返回 `unavailable: true` |
| POST | `/api/apps/:id/probe` | 重新检测本机应用、已绑定的扫码会话或原地址和原凭据对应的令牌，无请求体，需 `X-Flowx-Apps: 1`。扫码或令牌连接器仍在自动重试时可返回 502 `VERIFY_RETRYING`，保留可用的绑定和会话 |
| GET | `/api/apps/:id/diagnostics` | 微信（`weixin`）和 Telegram（`telegram`，插件 1.6.0）提供连接诊断，未提供诊断的应用返回 404。收信是否正在重试 `retrying`、本次连接最近一次成功处理轮询的时间戳 `lastPollAt`（毫秒，尚未成功时为 null）及最近 20 条 `failures`，最新在前。每项含毫秒时间戳 `at`、阶段 `stage`、脱敏原因 `reason`，轮询失败另有连续次数 `attempt` 和计划等待时间 `retryInMs`。不含账号、凭据、消息或上游响应原文 |
| POST | `/api/apps/:id/connect` | 本机应用检测成功返回 `{"ok":true}`。GitHub 设备 OAuth 返回 `url`、`userCode` 和 `ticket`。回调式 OAuth 返回 `url` 和查询用的 `ticket`。本机桌面端传入 `{"openBrowser":true}` 时，由主机自动打开系统默认浏览器，GitHub 返回 `userCode` 和 `ticket`，回调式 OAuth 只返回 `ticket`。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/token-help` | 本机主机打开连接插件声明的 HTTPS 令牌帮助地址，无请求体，需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/authorization` | 传入 `ticket` 获取授权进度，附加 `cancel: true` 可取消，需 `X-Flowx-Apps: 1`。声明 `nativeHint` 的设备连接器只允许本机调用 connect，返回 `ticket`，由主机唤起客户端。授权失败时可返回可展示的 `message` |
| GET | `/api/apps/:id/callback` | 桌面端首次访问携带一次性 `start`，取得临时 Cookie 后跳转到服务商。服务商回调时校验 state 和 Cookie，返回授权结果并尝试关闭页面 |
| POST | `/api/apps/:id/disconnect-preview` | 只读预览将关闭画布自动触发的工作流。返回 `{ workflows: [{ id, title }], fingerprint }`，没有受影响的工作流时返回空列表。需 `X-Flowx-Apps: 1` |
| POST | `/api/apps/:id/disconnect` | 禁用本机应用连接或删除远端绑定，使未完成的连接尝试失效。可传 `{ confirmation: fingerprint }` 核对预览。若列表已变化，返回 409 `APP_WORKFLOWS_CHANGED` 并保留连接。需 `X-Flowx-Apps: 1` |

通过互联协议配对后，浏览器可读取 `quotas` 和 AI 订阅的 `details`。请求需携带 `X-Flowx-Apps: 1`，且 `Origin` 必须与当前配对入口完全一致。

AI 订阅的 `details` 和 `quotas` 按绑定共享缓存，默认 30 秒，Codex 为 5–30 秒。默认不传请求体。响应头 `X-Flowx-Next-Read` 指出下次可查询时间（毫秒时间戳）。收到 `X-Flowx-Refreshing: 1` 时可先展示缓存，再向原接口提交 `{ "wait": true }` 等待当前任务。详情的 `X-Flowx-Updated-At` 是上次成功时间。刷新失败且已有缓存时，详情返回 `X-Flowx-Stale: 1`，额度列表的对应项标记 `stale: true`。

令牌绑定、本机连接、扫码成功（`status: 2`）和 OAuth 授权完成（`status: "connected"`）的响应可另带 `workflowsToEnable: [{ id, title }]`。仅返回此前自动停用、当前仍依赖该应用且所有依赖均已恢复、编译检查通过的工作流。最先引起停用的依赖可以是其他 Apps 或插件。空名单省略。重新检测连接不会触发此提醒。

## 客户端路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/flowx/client-events` | SSE：`hello` 和 `modules` 事件携带当前客户端插件清单 `{ plugins: [{ name, url, rev }] }`。`hello` 和 `activity` 事件携带 `{ activity: { runningChats, runningPersonal?, runningWorkflows } }`。会话总数 `runningChats` 包含个人会话数 `runningPersonal`（为零时省略）。`runningWorkflows` 是运行中的工作流执行数 |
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
