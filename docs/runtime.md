# 工作流执行与恢复

[系统架构](architecture.md) · [插件开发](extensions.md) · [工作台操作](workbench.md) · [画板连线规则](canvas-connections.md)

[定义服务](../packages/runtime/src/definitions.ts)保存画布版本。[图解释器](../packages/sdk/src/index.ts)根据上一步的结果决定下一步。[运行时](../packages/runtime/src/workflows.ts)负责节点调用、日志、等待和恢复。[foldRun](../packages/runtime/src/fold.ts)按顺序读取事件，推导出当前状态。

| 标识 | 回答的问题 |
| --- | --- |
| `definitionId` 和 `revision` | 哪个工作流的哪一版画布？ |
| `runId` 和 `seq` | 哪一次运行的第几条事件？ |
| `graph.nodeId` | 画布上的哪张卡片？ |
| `callIndex` | 本次运行的第几次调用？从 1 开始。循环再次进入同一张卡片会领取新序号 |
| `attempt` | 这次调用已经尝试几次？从 1 开始。重试增加次数，保留调用序号和幂等键 |
| `waitId` | 这次回答对应哪个等待？只能成功应答一次 |

## 工作流定义与版本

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
- `revision` 为整个画布文件内容经过 `canonicalJson` 规范化后的 SHA-256。SQLite 以 `artifact` 字段保存这份 JSON，读取时用相同的图规则校验。节点插件按宿主配置加载，不打包到快照中。

### 文件与数据库如何同步

1. `flowx-definitions` 只扫描 `<dataDir>/workflows/` 下的 `*.flowx.json` 文件。逐个解析并校验画布，同一目录中 ID 重复的文件都不登记。一个文件出错不影响其他有效文件。
2. 保存原始文件的 `sourceHash` 和规范化内容的 `revision`。同一内容对应同一版本，修改内容生成新版本。SQLite 的 `definition_current` 保存当前指针，旧快照用于重放和运行历史。启动扫描后，源路径位于该目录之外的版本只保留历史快照，不能继续调度或写回外部文件。
3. `PUT /api/workflows/:id/graph` 调用 `SqliteDefinitions.saveGraph`。先校验节点、已有连线和 JSON，允许尚未连完的图。写回或删除前确认路径指向普通文件并核对 `sourceHash`，符号链接或内容不一致时返回 409。更新时先在同目录写完临时文件，再替换原文件。新建时独占创建 `<dataDir>/workflows/<id>.flowx.json`，不覆盖同名文件。保存和删除共用 `commitSource`。先在事务内更新 SQLite，再改动文件。提交失败时恢复原文件或撤回新文件，成功后才发出带工作流 ID 的 `flowx/definitions-changed`。
4. `POST /api/workflows/:id/clone` 调用 `SqliteDefinitions.cloneGraph`，用当前显示名称加「（副本）」命名，重名时追加序号。副本使用新的 `workflow-<UUID>`，保留说明及整张图，复用保存流程的校验、文件写入和版本登记。含非手动触发节点时，在登记事务里同时关闭副本的自动触发。源工作流的运行记录和按 ID 配置的外部入口仍归原 ID。
5. `GET /api/workflows/:id/export` 返回单个 `*.flowx.json` 附件。使用当前记录的 `id`、可选的 `title`（含显示名称覆盖）和 `description`、已登记版本的 `graph`。文件不包含路径、版本、派生触发器、开关、执行历史或外部依赖。节点配置原样保留，包括脚本和子工作流 ID。
6. `POST /api/workflows/import` 将请求体直接交给 `SqliteDefinitions.importGraph`。用 SDK 的 `parseWorkflowCanvas` 校验完整文件，允许未完成的图。通过后复用克隆的写入流程，始终生成新的 `workflow-<UUID>`，不使用上传文件名或原 ID 作为路径。名称取文件标题或原 ID，重名时加「（导入）」「（导入 2）」等后缀。含非手动触发节点时在登记事务中关闭自动触发。返回 `{ ok, workflow }`，包含新工作流的编辑视图。
7. `DELETE /api/workflows/:id` 调用 `SqliteDefinitions.deleteGraph`。按登记路径删除画布文件，并在 SQLite 事务中清除 `definition_current`、`workflow_titles` 和 `disabled_workflow_triggers` 中该 ID 的记录。若文件在工作流目录以外或内容与登记的 `sourceHash` 不符，返回 409。保留 `definitions` 中的版本与 journal，已有运行仍可按固定版本恢复、继续和回放。后续按已删除的 ID 启动、克隆或再次删除均返回 404。
8. 只有画布文件对应的数据快照可列出、读取和执行。缺少固定版本时只展示运行记录，不用当前图代替。

`workflow_instances` 用外键关联 `definition_current`。首次登记时生成实例标识，保存新版本或重启扫描时保留，删除时级联清除。运行启动时固定该标识，重放时从日志恢复。即使重新创建的工作流具有相同 ID 和相同 `revision`，也会获得新的实例标识。

`PUT /api/workflows/:id/title` 接受非空 `title`，在 SQLite 的 `workflow_titles` 按工作流 ID 保存显示名称。当前定义查询优先显示该名称，指定 revision 的查询保留历史标题。改名不会改写画布文件或重排定时器。下一次保存画布时，文件写入新名称并清除覆盖记录。

### 图解释器与变量

`parseWorkflowCanvas` 允许保存未接完的草稿。`defineGraphWorkflow` 和 `analyzeWorkflowGraph` 还要求画布可运行。触发器有连线时，连线指向共同的首步骤。否则由唯一没有步骤入边的节点开始。所有步骤须从入口可达。详见[画板连线规则](canvas-connections.md)。

普通节点沿唯一出边前进，`flow.if` 根据返回的 `result` 选择 `true` 或 `false` 出口。循环体外遇到没有后续连线的出口时，当前结果即为工作流输出。解释器对执行步数设置 100000 的上限，超限报 `GRAPH_STEP_LIMIT`。单个循环还会检查 `maxIterations`，超限报 `GRAPH_CONFIG_ERROR`。

- 工作台从连线反查上游步骤，结合输出 JSON Schema 的 description、最近运行的字段和脚本声明的输出说明生成变量选择列表。以首元素展示数组路径，迭代体可选当前元素。选择器只提供编辑提示。分支是否执行和变量是否存在由实际路径决定。
- 节点声明 `graphContext: true` 时，解释器传入字面配置的副本，并通过第四个调用参数传入独立的作用域快照。runtime 将快照放在 `exec.graphContext`，按 `canonicalJson({ input: rawInput, context })` 计算 inputHash。`step/started` 记录 `graphContext: true` 和步骤配置，重放时从已记录的步骤结果重建上下文，避免重复保存整份快照。重放已完成和已挂起的调用时以历史标志选择模板模式，不依赖当前插件是否存在或是否更改声明。
- 模板提供受限的 `{{path}}` 占位符插值（只读 `input`、`prev`、已完成节点 id 的输出，以及循环内的 `loop.index` / `loop.item` / `loop.results`），不支持函数调用、运算或任意表达式。整串占位符保留原类型，对象和数组按值复制，避免节点改写工作流输入、上游结果或循环数据。嵌在字符串里的值转成字符串/JSON。模板只读取对象自有属性（`hasOwnProperty`），`{{constructor}}` / `{{__proto__.x}}` 等原型链路径按缺失路径报 `GRAPH_TEMPLATE_ERROR`。节点 id 不允许 `input` / `prev` / `loop` 或 `Object.prototype` 上的名字。

### 循环体与变量作用域

SDK 从唯一入口跟踪循环体归属。`body` 进入新区域，返回所属循环结束一轮，内层 `done` 属于外层路径。反向可达性校验拒绝没有返回路径的闭环。循环内的条件必须接齐两条边，不能跨越循环边界。未闭合的图仍然保存，`incompleteReason` 阻止新运行。循环外允许无出边结束。解释器禁止仍有活动循环帧时静默完成。

每轮保留循环入口前的上游输出和 `prev`，清除前一轮在本循环及其子循环写入的节点输出。`loop.results` 按顺序提供此前成功轮次的结果。最后一轮成功时，`done` 路径可以读取该轮实际执行的节点输出。此时 `prev` 和循环节点输出均为下表所示的汇总对象。汇合后读取本轮未走分支的模板会抛 `GRAPH_TEMPLATE_ERROR`。详见[画板连线规则](canvas-connections.md)。

## 单项失败处理

`flow.loop` 和 `flow.foreach` 通过 `config.onError` 指定策略。运行时先处理节点重试，再由最内层循环决定如何处理已经确定的执行失败。外层不会接管内层的失败策略。

| 策略 | 遇到失败时 | 循环输出 |
| --- | --- | --- |
| `fail`（默认） | 终止运行 | 成功结束才有 `count`、`results` |
| `skip` | 跳过本轮余下步骤，继续下一轮 | `count` 包含失败项，`results` 只按顺序保留成功结果，另有 `failedCount` |
| `collect` | 跳过并保留错误详情 | 在 `skip` 的基础上增加 `errors`，含原始下标、数组元素（如有）、节点、调用序号、尝试次数和错误 |

例如输入 `["A", "B", "C"]`，节点 `query` 在 B 上连续两次遇到限流。使用 `config.onError: "collect"`，且 `query.retry.maxAttempts` 为 2 时，循环的汇总输出如下。`index` 从 0 开始，`callIndex` 从 1 开始。`flow.loop` 按次数执行，错误记录中没有 `item`。

```json
{
  "count": 3,
  "failedCount": 1,
  "results": ["A", "C"],
  "errors": [
    {
      "index": 1,
      "item": "B",
      "nodeId": "query",
      "node": "sample.query",
      "callIndex": 2,
      "attempt": 2,
      "error": { "name": "FlowxError", "code": "BUSY", "message": "限流", "kind": "transient" }
    }
  ]
}
```

符合单项处理条件的执行错误在 `step/failed` 中标记 `itemFailure: true`。如果循环选择继续，同一条事件还会记录 `handled`。如果运行因此失败，`run/failed` 的 `failedCallIndex` 让父流程区分子流程的业务失败和内部错误。重放时核对处理方式和图定位信息，复用已记录的失败，避免重复执行或重复计数。`skip` 和 `collect` 模式可以读取此前的 `loop.failedCount`，收集模式下还可以读取 `loop.errors`。最后一项失败时清除该轮不完整的步骤输出。

结果未知、挂起、取消、节点缺失、模板错误、输入输出校验失败和内部错误均不走跳过路径。详见[单项失败测试](../tests/iteration-errors.test.ts)和[工作台配置示例](workbench.md#迭代出错后如何恢复)。

## 运行状态与事件

每次运行都有一份只追加的事件日志（journal）。运行时负责写入，节点插件通过返回值、异常和挂起报告结果。每条事件的 `seq` 在该次运行内单调递增。

| type | 关键字段 |
|---|---|
| `run/created` | definitionId, workflowInstanceId, revision, input, trigger?, target?, upstream? |
| `step/started` | callIndex, node, effect, input, inputHash, attempt, graph, graphContext? |
| `step/completed` | callIndex, node, attempt, inputHash, output, graph, confirmed? |
| `step/failed` | callIndex, node, attempt, inputHash, error, graph, itemFailure?, handled? |
| `step/waiting` | callIndex, node, attempt, inputHash, waitId, payload, responseSchema, managed?, graph |
| `wait/resolved` | waitId, payload |
| `run/completed` | output |
| `run/failed` | error, failedCallIndex? |
| `run/cancelled` | reason? |
| `run/retry-scheduled` | callIndex, node, attempt, graph, error, retryAt |
| `run/retrying` | callIndex, attempt（到期的上一次尝试） |
| `run/interrupted` | callIndex, error, node?, attempt?, graph? |
| `run/retried` | callIndex, attempt |

`error` 是可序列化的 `{ name, code?, message, kind?, retryAfterMs? }`。`output`、`payload` 是 JSON。同一个 callIndex 可以有多条不同 attempt 的 `step/started`。fold 时取该 callIndex 在 journal 里的最后一条 step 事件（属于最大 attempt）为准。大 payload 以 blob marker 存在时，read 路径负责在 fold 前还原，详见[大字段存储](#大字段存储)。

`graph` 是图形解释器通过 `ctx.call(name, input, graph)` 传入的定位元数据，包含 `{ nodeId, loops?: [{ nodeId, kind: 'loop' | 'foreach', index, total, onError?: 'skip' | 'collect' }] }`（`loops` 从外到内）。runtime 把它写入该调用的所有 step 事件。它独立于 `inputHash`。重放每个调用时均核对节点 ID 和完整循环帧，已处理的失败还须匹配最内层的处理策略。`flow.loop` / `flow.foreach` 本身仍不写 step 事件，历史里的循环状态由循环体步骤的 `loops` 帧还原。

### 从事件推导状态

[日志归并](../packages/runtime/src/fold.ts)按顺序建立调用和等待索引。首条终态记录确定最终结果，此后禁止追加。未结束的运行由日志末条判断状态，刚创建、步骤执行中或已收到应答时均为 `running`。

| 从 | 条件 / 事件 | 到 |
|---|---|---|
| running | 图走到终点，输出为合法 JSON | completed |
| running | 写入带 `handled` 的 `step/failed`，继续下一轮或走 `done` | running |
| running | 未被循环处理的失败或输出不合法 | failed |
| running | 可安全重试的临时错误，写入 `run/retry-scheduled` | retry_wait |
| retry_wait | 到期写入 `run/retrying`，重新检查副作用和次数 | running |
| running | 结果未知、外部临时错误或崩溃后尝试次数已耗尽 | interrupted |
| interrupted | 核实外部结果并写入 `step/completed { confirmed: true, ... }` | running |
| running | 节点 `suspend` → `step/waiting` | waiting |
| waiting | `resume` 合法 → `wait/resolved` | running（等 drive 继续） |
| 任意非终态 | `cancel` | cancelled（等待失效，丢弃迟到的步骤结果） |
| running | 崩溃后恢复，打开的是 `external` step | interrupted（等待人工核实） |
| interrupted | `retry` → `run/retried` | running |
| running | 崩溃后恢复，打开的是可自动重试的 step（见[错误处理](#错误分类退避与人工核实)） | running（自动 attempt+1） |

### 写入与并发

- 每个运行只有一个驱动器、至多一个在途调用和一个开放的等待。`requestDrive` 合并重复唤醒，当前驱动结束后再读最新日志。
- 每轮驱动只读一次历史，按 `callIndex` 和 `waitId` 建索引。[RunJournal](../packages/runtime/src/journal.ts) 通过 [SQLite 存储](../packages/run-store-sqlite/src/index.ts)的 `appendIfSeq` 比对末尾序号，成功后才推进序号。创建运行要求序号为 0。
- 应答、取消、人工核实和重试同步核对状态，按读取时的序号追加。并发应答只有一次能成功。等待节点返回时不持有数据库锁。取消写入终态后，迟到的结果无法继续追加。

### 摘要与详情

SQLite 的 `listSummaries` 读取创建事件、末条事件和最新步骤序号，得到工作流版本、时间、状态和调用总数。自动重试共用原调用序号。查询等待时，`findWaitRun` 通过等待 ID 索引定位运行。启动恢复利用终态不可变的规则，通过仅包含终态事件的 `run_ends` 索引排除已完成、已失败或已取消的运行，保留中断、等待和待重试的运行。详情请求只读取一次日志并还原大字段，状态和事件共用这份快照。参见[长流程与摘要测试](../tests/runtime-scale.test.ts)。

请求 `GET /api/runs` 时，带上 `page` 或 `pageSize` 即可分页。SQLite 的 `summaryPage` 按末条事件时间倒序取本页及相邻的运行 ID，同时统计总数。若相邻记录与页内记录时间相同，再按时间排名并取出跨页的完整同毫秒分组。每页均按原有的 `localeCompare` 顺序处理同毫秒的 ID，再读取本页摘要。精确计数和排序仍需处理匹配的 ID。历史页不会还原输入和输出。带 `overview=1` 的工作流概览按当前实例隔离，另查活跃摘要，避免新完成的记录将仍在执行的任务挤出面板。参见[分页一致性测试](../tests/run-history-api.test.ts)。

`RunStore` 的 `appendIfSeq`、`listSummaries`、`summaryPage`、`findWaitRun` 都是可选能力。未提供分页能力时，运行时对摘要执行相同的筛选、排序和切页。缺少其他能力时，运行时在同一个同步调用中读回日志核对末尾序号再追加，或从事件推导摘要和等待位置。完整日志仍是恢复依据。

普通步骤仅访问当前元素或下标时，解释器不会复制此前的全部结果。显式读取 `loop.results`、`loop.errors` 或请求完整 `graphContext` 快照时，仍需处理相应数据。子流程插件通过运行事件跟踪在途父链和根运行累计调用数，恢复后缺少父链时才从摘要重建。参见[子流程测试](../tests/workflow-call.test.ts)。

### 大字段存储

`BlobStore` 有 `put(data) -> { id, size }`（sha256 内容寻址、相同内容只写一次）、`get(id)`、`getText(id)`、`has(id)`。`flowx-blobs` 把文件放在 `<dataDir>/blobs`。runtime 在有 `ctx.blobs` 时把事件 data 里**顶层**的 `input`、`upstream`、`output`、`payload`、`responseSchema`、`trigger` 和 `error` 字段（序列化后大于 `blobThreshold`，默认 32 KiB）写成 blob，事件里留 `{ "$flowxBlob": id, "$flowxBlobBytes": n }`。详情读取时还原。外置的触发器另存 `triggerSummary` 保留来源和父子关系。业务数据不能直接用这种引用对象充当字段值。工作流输入、触发信息、节点数据和应答须为 JSON，数组不能有空槽。没有 blobs 服务时不做外置。有 marker 但服务不可用时明确报 `BLOB_STORE_UNAVAILABLE` / `BLOB_UNAVAILABLE`。

`plugins.flowx-runtime.blobThreshold` 按 UTF-8 字节计算，设为 0 可关闭新事件的外置。已外置的数据仍需要原文件。

## 驱动、重放与并发

每轮驱动从运行固定版本的入口执行 `runWorkflowGraph`。执行节点前检查日志中的调用编号从 1 开始连续递增，同一调用的多次尝试共用编号。缺号时直接失败，避免把缺失记录当成新调用。

1. 解释器逐次等待 `ctx.call`，重叠调用报 `CONCURRENT_CALL`。运行时按顺序分配 `callIndex` 并计算 `inputHash`。
2. 有历史记录时，核对最新一次尝试的节点名、输入哈希、图中位置和正整数 `attempt`。完成的调用直接返回结果，失败的调用按 `handled` 处理。等待已解决时补写 `step/completed` 并返回应答，仍在等待时停止驱动。只有 `step/started` 时按[崩溃恢复规则](#错误分类退避与人工核实)处理。
3. 新调用先查找节点、校验输入。缺失节点或输入无效时写入 `step/failed`，错误码分别为 `NODE_NOT_FOUND` 和 `SCHEMA_VALIDATION`。通过后写入带 effect 快照的 `step/started`，确认运行未取消、主机未停机，再执行节点。成功后校验输出并写入 `step/completed`，挂起时写入 `step/waiting` 并结束本轮。
4. 图结束或抛错时检查是否消费了全部历史调用。日志缺号、重放比对失败或有未消费的调用都会写入 `run/failed` 并报告 `DETERMINISM_VIOLATION`。其他未处理的确定失败也写入 `run/failed`。成功且输出为合法 JSON 时才写入 `run/completed`。

## 挂起与恢复（人工确认）

1. 节点在 `execute` 里 `exec.suspend(payload)`：追加 `step/waiting {callIndex, node, attempt, waitId, payload, responseSchema}`，run → waiting，结束驱动。`payload` 是给外界看的内容（问题、卡片、待确认缺陷），必须是 JSON。`responseSchema` 是节点 output Zod schema 的 JSON Schema 快照，供等待视图渲染/校验应答。等待视图也能从 `listWaits` / `getWait` 拿到它。
2. `exec.suspend` 用内部控制流信号实现：调用后不返回（类型 `never`），节点不能捕获它。**resume 时不会继续执行节点的 `execute`**。外部提交的 payload 直接作为这次 `ctx.call` 的输出。要么第一次执行时就“发送并 suspend”，要么把“发送”和“等待”拆成两个节点调用。
3. 外部（UI 的等待插件、IM 回调 trigger 插件等）调用 `ctx.workflows.resume(waitId, payload)`：同步确认等待存在、尚未应答且运行仍处于 `waiting`，按 `responseSchema` 校验 payload。通过则追加 `wait/resolved {waitId, payload}`，fold 后状态变 running，唤醒 driver 后立即返回（不等待 run 跑完）。校验不过或 wait 不合法 → 报错，不写事件。
4. 重放到那个 callIndex 时，`ctx.call` 直接返回该 payload 作为输出，补记 `step/completed`，沿出边继续执行。若在 `wait/resolved` 之后、drive 之前崩溃，恢复流程照常从日志继续。
5. `waitId` 一次性、绑定 `(runId, callIndex)`，第一版不过期。cancel 之后失效。重复 resolve、已 cancel、不属于 waiting 状态的 wait 都拒绝。并发 resume 只有第一个能追加成功。
6. 普通等待按 `responseSchema` 快照校验，允许插件卸载后应答。声明 `resumeKey: symbol` 的节点在挂起时持久化 `managed: true`，仅接受持有当前节点注册密钥的插件调用 `resume(waitId, payload, key)`。symbol 只存在于进程内。UI 隐藏手动应答，HTTP 和 Webhook 的普通 resume 调用会被拒绝。

## 错误分类、退避与人工核实

[SDK](../packages/sdk/src/index.ts) 定义 `FlowxError`，允许插件在第三个参数传 `kind` 和 `retryAfterMs`。也接受带相同字段的 Error。序列化后的错误必须含 `kind`，未标记或无法识别的异常按 `permanent` 记录。等待时长只接受非负安全整数。节点插件负责判断操作结果，[runtime](../packages/runtime/src/retry.ts) 结合 effect 决定后续动作。业务层不直接写 journal。

| 执行异常 | 决策 |
|---|---|
| `transient` | `pure`、`idempotent` 在次数内自动退避，次数耗尽后按[单项失败策略](#单项失败处理)处理，默认停止。`external` 暂停核实。 |
| `uncertain` | 操作结果未知，进入 `interrupted`。 |
| `permanent`、`business`、`internal` | 默认停止运行。循环策略可处理确定的业务或永久执行失败，不能跳过内部错误。未标记异常按永久错误处理。业务上需要分支的结果应正常返回。 |
| `cancelled` | 写入 `run/cancelled`。宿主关闭始终保留可恢复日志。 |

工作流步骤可在 `config` 之外声明 `retry: { maxAttempts, initialDelayMs, backoff }`。三个字段各自可选，默认 3、1000、2。次数包含首次，范围 1–20。初始毫秒数为 1–60000 的整数，系数为 1–10。触发器与解释器循环节点不接受策略。策略随画布版本固定，不参与节点输入。纯计算和幂等节点第 n 次执行抛出临时错误时，等待毫秒数为 `max(retryAfterMs, min(60000, ceil(initialDelayMs × backoff^(n-1))))`。超过 2147483647 毫秒的提示转人工核实。

`run/retry-scheduled` 在一个事件里保存该次错误与 UTC 截止时间。该调用保留 `step/started`，暂不写 `step/failed`。正常执行直接用这次写入的序号和截止时间设定计时器，重启时才从日志读取重试计划。driver 退出，计时器不占用在途执行。`waitForIdle()` 只等待活动 driver，不等待未来的定时器。到期时按日志序号和状态条件追加 `run/retrying`，按原版本重放，沿用 `callIndex`、输入哈希与幂等键。取消和停机清除内存计时器。重启按 `retryAt` 恢复，重复恢复不会增加计时器。计时器唤醒不授予外部调用执行权限。

运行详情的 `interruption` 含 `callIndex`、`attempt`、`node` 和 `canConfirm`。`POST /api/runs/:runId/retry` 要求提供 `{ callIndex, attempt }`，工作台和 Agent 都绑定看到的尝试。若已核实外部动作成功，可提交 `POST /api/runs/:runId/confirm`，传入 `{ callIndex, attempt, output }`。只有原始和当前 effect 都为 `external`、当前节点未声明 `resumeKey` 的中断调用可补录。用当前输出 schema 和 JSON 规则校验后，一次条件追加 `step/completed` 并标记 `confirmed: true`，恢复时复用输出。过期决定或重复提交返回 409，输出不合法返回 400。协议不会自动核查第三方系统，也不撤销已发生的动作。

Jira、TAPD 通用读取遇到网络错误或 HTTP 408、429、500、502、503、504 抛出临时错误，支持 Retry-After。写入被服务明确拒绝时报告业务错误。写入响应丢失、Bash 超时或输出超限、JS 超时标记为结果未知。普通 Bash 非零退出仍是数据。默认遇到确定的失败就停止，循环可以显式配置[单项失败处理](#单项失败处理)。测试见[退避与恢复](../tests/runtime-retry.test.ts)和[子流程](../tests/workflow-call.test.ts)。

进程重启后，runtime 根据原始 journal 摘要判断状态，不还原历史输入、输出和等待 payload。缺少历史 blob 不阻止其他运行恢复。读取受影响的详情或实际重放时仍会报告缺失。`retry_wait` 恢复定时器，其他状态按以下规则处理。

- `waiting` 未 resolve 的不动。已 resolve 的按 running 重放。
- `running` 的重新 drive：已完成调用直接复用日志。遇到**打开状态的 `step/started`（该 attempt 有 started 无落点）**：
  - 若日志末条是 `run/retried`，且其 `callIndex` 和 `attempt` 与打开的步骤一致：直接 `attempt+1` 重新执行同一 callIndex，不考察 effect 快照。授权被新的 `step/started` 用掉。
  - 没有授权时：若节点类型此时不存在（无法执行，错误 `NODE_NOT_FOUND`），或 `step/started` 里记的 `effect` 快照与当前节点定义的 effect 只要有一个是 `external`，就追加 `run/interrupted {callIndex, error}` 停下，等待人工核实。
  - 两者都是 `pure` / `idempotent` 且未达次数上限时，`attempt+1`，重新执行同一 callIndex（相同 node、相同 input，相同 idempotencyKey）。新 attempt 的 `step/started` 记当前节点定义的 effect。达到上限时以 `RETRY_LIMIT` 中断，避免反复崩溃后自动无限重做。
- 创建后驱动从未发生的 running run（进程在 create 之后挂了），照常从头 drive。
- `interrupted` 不自动重试。`retry(runId, { callIndex, attempt })` 仅在该状态合法（否则 `INVALID_STATE`）：要求节点类型存在，追加 `run/retried`，唤醒 drive，用**原来的 definition revision** 再执行那个 call 的下一次 attempt。completed 的调用照常复用。`retry` 不换 revision。要使用新的画布版本就 `start` 一个新 run。
- `interrupted` 可以 `cancel`。`failed` / `completed` / `cancelled` 是终态，不可 retry。失败后要再跑就新起 run。

**没有自动的整 run 重跑**。`attempt` 记录同一 call 的初次执行、自动重试与人工重试。下一轮循环调用同一节点会使用新的 callIndex。没有 exactly-once：外部动作可能已发生但日志未落盘。external 节点应使用 `idempotencyKey` 让外部系统去重，人工 retry 前也自行判断。

## 触发器、子流程、取消

`ctx.workflows.startTemporary(graph, input?, restrictions?)` 启动一次无触发器的完整图。主机生成工作流 ID，将图归档至 `definitions`，不写入 `definition_current`、`workflow_instances` 或画布文件。运行通过 `run/created` 固定版本和独立实例标识。等待、取消、中断恢复和历史读取沿用普通运行的接口和规则。

- **定时触发编辑**默认使用「面板选择」，也可切换到「Cron 表达式」。两个标签共用 `trigger.schedule.config.cron`，时区和输入独立保存。面板生成 5 段规则，固定间隔只列出能整除一小时的分钟数或整除一天的小时数。每天、周一至周五、每周多选和每月指定日期（含 `L` 月末）按配置时区执行。面板可回显对应的 5 段规则和秒为 0 的等价 6 段规则，其他表达式保留原文，用户选择新频率后才替换。
- **触发器声明**由 `trigger.schedule`、`trigger.manual` 等画布节点派生。`definition.triggers` 保留每个触发器的 id 和配置，类型去掉 `trigger.` 前缀。这些节点只声明入口，不参与步骤执行。
- **触发器的启动者是 host 插件**。`flowx-schedule` 扫描 definitions 的 `trigger.schedule`，用 Croner 按 `config.cron`（5 段或 6 段，支持 `timezone`）建立任务。到点调用 `ctx.workflows.start(definitionId, config.input ?? null, { trigger: { type:'schedule', definitionId, triggerId } })`。启动和无参数的 `flowx/definitions-changed` 会重建全部定时器。保存、克隆、导入或删除时，事件携带工作流 ID，只替换该工作流的定时器。在途记录按工作流实例标识与触发节点 ID 保留，调整节点顺序不会改变触发身份。`trigger-webhook` 为 host 配置的每个 hook 注册一条 public POST 路由，把请求转成 `start` / `resume`。`trigger-webhook` 和 `flowx-schedule` 都是可选的独立插件。
- **自动触发开关**由 `PUT /api/workflows/:id/triggers` 接收 `{ enabled: boolean, expectedEnabled?: boolean, expectedAutoPaused?: boolean }`。主机写入前核对请求中指定的预期开关值和自动停用状态。右键「开启」与「保持停用」均要求开关关闭且仍有自动停用记录。前者执行正常启用检查，后者全程保持开关关闭。SQLite 表 `disabled_workflow_triggers` 仅记录关闭的工作流 ID。含非手动触发节点的克隆副本和导入工作流默认关闭。首次加入某类插件触发器时也会关闭开关。开关独立于定义版本，修改时不改写画布文件。关闭时保留已有定时计划和在途记录，定时器到点会检查开关并跳过启动。调度服务仍可返回计划时间，工作台概览对已关闭的工作流返回 `nextRunAt: null`。重新开启时只重排该工作流的定时器。运行时在写入 journal 之前拒绝已关闭工作流的新自动启动请求（`INVALID_STATE`）。触发器插件调用 `start` 需提供 `trigger` 元数据。省略该参数的直接调用、`manual`、`workflow` 和已有运行的恢复不受影响。Webhook 的 start 入口关闭时返回 409，resume 仍可用。
- **手动执行和子流程调用跳过触发器**：UI 的“手动运行”和 `POST /api/runs` 直接走 `ctx.workflows.start(..., { trigger: { type:'manual', source:'http' } })`，不会调用任何触发器插件，也不会执行画布里的 `trigger.*` 节点。`workflow.call` 节点同样直接 `start` 子工作流，记录 `trigger: { type:'workflow', parentRunId, parentCallIndex, node:'workflow.call', definitionId }`。子工作流自己声明的 schedule/webhook 触发器不会被激活。正常自动运行则是由触发器插件带着自己的 `trigger` 元数据调用 `start`。
- `run/created.trigger` 记录来源。`RunView.trigger` 原样暴露（run 快照列表/详情/UI 都能看到本次是 manual、schedule、webhook 还是 workflow 调用）。
- `run/created.target` 记录手动运行的 `mode` 和 `nodeId`。重放时沿用原来的起点和停止条件。`only` 从指定步骤开始并结束，`through` 从入口走到目标第一次执行结束。若目标是循环控制节点，先完成循环体各轮，再返回聚合结果。若目标是循环体中的步骤，即使该步骤失败也在该处停止，前置步骤仍遵循所属循环的失败处理策略。
- `only` 可用 `target.reuseRunId` 指定同一工作流已结束的来源运行。运行时取目标最后一次调用前的记录，或恰好停在目标之前的整段记录。SDK 沿实际分支逐步核对调用位置和节点类型，用来源版本的循环配置、已记录的输出和已处理的失败恢复 `prev`、节点输出及循环变量。恢复过程不执行节点。新运行将这些变量固定在 `run/created.upstream`，单步重试与恢复只读取本次快照。未指定来源时仍从空上下文开始。
- **`workflow.call` 子流程节点** 由 `flowx-workflow-call` 插件提供，输入 `{ definitionId, input? }`，返回 `{ runId, status: 'completed', output }`。用父调用的幂等键派生稳定的 `sub-<hash>`，通过 `StartOptions.runId` 创建。重放时重接同一子运行，避免重复启动。插件先监听 `flowx/run-event`，再读取子运行。子运行处于 `running`、`waiting`、`retry_wait` 或 `interrupted` 时父调用继续等待。子运行恢复并成功后父调用正常返回。子运行失败或取消时，父调用分别抛出 `SUBFLOW_FAILED` 或 `SUBFLOW_CANCELLED`。取消正在等待的父运行会取消子运行，关闭宿主保留子运行。
- **子调用边界** 在新建前沿父链检查，禁止直接或间接调用祖先工作流（`WORKFLOW_RECURSION`）。`plugins.flowx-workflow-call.maxDepth` 限制子调用层数，默认 32，范围 1–128。`maxCalls` 限制同一根运行创建的子运行总数，默认 1000，范围 1–100000。统计包含已结束的子运行，重启不重置，重接不重复计数。
- 触发器负责外部事件去重。`flowx-schedule` 按 `(workflowInstanceId, triggerId)` 跟踪在途运行。主机恢复完成后才启动定时器。删除后重建工作流会产生新实例。旧运行仍按固定版本回放，新实例不能在单节点运行时引用旧实例的上游结果，保存节点也不会停止旧实例的任务。定时器在触发和计算下一次执行时间时都读取运行时维护的 `workflows.unfinished()`，无需再次扫描历史。`running`、`waiting`、`retry_wait` 和 `interrupted` 都会阻止下次定时启动。仅在 `completed`、`failed` 或 `cancelled` 后释放。手动运行和子流程调用不占用定时触发名额。
- **取消** `cancel(runId, reason?)`：running / waiting / retry_wait / interrupted 可取消，追加 `run/cancelled` 并向当前节点 `signal.abort()`。终态之后取消是 no-op。run 立即进入终态，正在执行的节点晚到的完成/失败/挂起记录全部丢弃。协作式取消，不撤销已发生的外部副作用。等待中的 run 被取消后 wait 永久失效。

不同运行有独立的驱动器。父运行等待子流程时，子运行可以执行、等待和恢复。一个运行内部只沿一条路径推进。

## 系统节点一览

系统节点由通用节点插件或对应的产品插件实现（实现放 `packages/`，`plugins/flowx-*` 只是标准包装），注册时标记 `builtin: true`，和第三方节点走同一个 `ctx.nodes.register` 入口。每个系统节点有简短的 `description` 和可选的 `help`。属性面板只用统一的 `?` 帮助图标承载长说明，不内联大段文本。

| 节点 | 插件 | 语义与边界 |
|---|---|---|
| `js` | `flowx-node-js` | 独立 Worker 执行异步 JavaScript 函数体。通过 `ctx` 读取上下文，返回 JSON 对象，下游按节点 ID 读取字段。可选 `outputs` 记录返回路径的说明。超时或取消会终止 Worker。无沙箱，使用 host 权限，effect=`external`。 |
| `bash` | `flowx-node-bash` | 以 `bash -lc <command>` 启动子进程（`cwd`/`env`/`timeoutMs` 可配），返回 `{ command, exitCode, signal, stdout, stderr, ok, durationMs }`。非零退出是数据、不抛错。超时 `BASH_TIMEOUT`、中止 `ABORTED`、输出超 2MB `BASH_OUTPUT_LIMIT`。effect=`external`（有任意副作用，崩溃后先人工核实）。**无沙箱**，以 host 权限运行。 |
| `flow.if` | `flowx-node-flow` | 普通步骤节点，输入 `{ left?, operator?, right? }`，输出 `{ result: boolean }`。operator 支持 `truthy/falsy/eq/ne/gt/gte/lt/lte/contains`。数值字符串会按数值比较，对象按递归结构比较。没有任意表达式，复杂判断用 `bash` 或节点插件。 |
| `flow.loop` | `flowx-node-flow` | **按次数循环**的图形解释器控制节点（不写 step 事件）。用 `count` 指定次数，可填数字或 `{{node.path}}` 变量模板（解析后为非负整数，默认 1）。`body` 路径回到本节点算一轮，`done` 走结束。body 内可用 `loop.index` / `loop.results`，结束后 `{{loopId.count}}` / `{{loopId.results}}` 可用。`maxIterations` 默认 1000（上限 100000），超限报 `GRAPH_CONFIG_ERROR`。不接受 `items`（会提示改用 `flow.foreach`）。 |
| `flow.foreach` | `flowx-node-flow` | **按数组迭代**的图形解释器控制节点（不写 step 事件）。用 `items` 指定数组，可填 JSON 数组或 `{{node.path}}` 变量模板。对数组每个元素执行一次 `body` 路径，最后走 `done`。body 内可用 `loop.index` / `loop.item` / `loop.results`，结束后 `{{loopId.count}}` / `{{loopId.results}}` 可用。`maxIterations` 默认 1000（上限 100000）。不接受 `count`。 |
| `delay` | `flowx-node-delay` | 输入与输出均为 `{ durationMs }`，取值为 0 到 2147483647 的整数。effect=`idempotent`。运行保持 `running`，异步定时器响应 `exec.signal`。恢复时按当前 callIndex 的首次 `step/started` 时间戳扣除已过时间，到期立即继续。已完成的调用重放时复用输出。 |
| `jira.syncProjects`、`jira.syncIssues`、`jira.projects`、`jira.issues` | `flowx-app-jira` | 使用 `projects:jira` 同步或分页查询本地列表。同步完成后才返回，部分失败返回警告，全部失败则报错。effect=`idempotent`。 |
| `tapd.syncProjects`、`tapd.syncIssues`、`tapd.projects`、`tapd.issues` | `flowx-app-tapd` | 使用 `projects:tapd` 同步和查询。按需求、任务、缺陷分别记录进度，扫码绑定只同步缺陷。effect=`idempotent`。 |
| `tapd.list`、`tapd.get` | `flowx-app-tapd` | 在线分页和单项读取。扫码绑定从网页接口读取缺陷和可用流转。按项目、类别、编号校验归属。使用[流转规则](https://open.tapd.cn/document/api-doc/API文档/api_reference/workflow/get_workflow_all_transitions.html)筛选需求和缺陷的目标状态，任务按任务状态表处理。effect=`idempotent`。 |
| `tapd.transition`、`tapd.comment`、`tapd.assign` | `flowx-app-tapd` | 扫码绑定使用网页接口写入缺陷，流转前检查权限与表单默认值。个人令牌通过 `ctx.tapd` 校验当前授权、事项和目标状态或[项目成员](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/get_workspace_users.html)，按类型更新[需求](https://open.tapd.cn/document/api-doc/API文档/api_reference/story/update_story.html)、[任务](https://open.tapd.cn/document/api-doc/API文档/api_reference/task/update_task.html)、[缺陷](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/update_bug.html)或[添加评论](https://open.tapd.cn/document/api-doc/API文档/api_reference/comment/add_comment.html)。effect=`external`，中断后先核实再决定补录或人工重试。 |
| `agent.queue` | `flowx-agent` | 为紧接着的 `agent.call` 设置并发数、最多等待数和独立 Git worktree。仅输出调度参数，调用时申请名额。effect=`pure`。 |
| `agent.call` | `flowx-agent` | 以 new、resume 或 reuse 策略启动轮次并等待结果，返回本地会话 ID、轮次 ID、是否复用及回复。effect=`external`。 |
| `agent.sessions` | `flowx-agent` | 查询任务键最近关联的 50 条会话及占用状态，effect=`idempotent`。 |
| `jira.list`、`jira.get` | `flowx-app-jira` | 分页读取事项或获取单项详情及可用流转。effect=`idempotent`。 |
| `jira.transition`、`jira.comment`、`jira.assign` | `flowx-app-jira` | 通过 `ctx.jira` 写入，effect=`external`。写入前核对事项键和连接，流转匹配当前允许的唯一操作。中断后先核实再决定补录或人工重试。应用凭据不进入节点输入、输出或 journal。 |
| `weixin.send`、`weixin.receive` | `flowx-app-weixin` | 通过已绑定的微信私聊收发文字和图片。发送为 `external`，收取为 `idempotent`，等待匹配消息后恢复。详见[微信工作流](apps.md)。 |
| `human.confirm` | `flowx-node-human` | 输入 `{ question }`，调用 `exec.suspend({ question })` 挂起并等待外部 resume 提交 boolean，输出 boolean。effect=`external`。用于人工审批/确认后续流程。 |
| `workflow.call` | `flowx-workflow-call` | 同步调用子工作流、确定性子 run id、崩溃重挂、父取消传播、跳过子流程触发器。 |
| `workflow.disableTriggers` | `flowx-workflow-call` | 只关闭当前工作流的自动触发，无需配置。关闭成功或已经关闭时返回 `{ definitionId, triggersEnabled: false }`。原工作流已删除或同 ID 重建时返回 `{ definitionId, triggersEnabled: null, skipped: true }`，继续执行后续步骤。effect=`idempotent`。 |

[TMM 市场插件](apps.md#tmm-消息与回复) `flowx-tmm` 另提供三个节点。`tmm.send` 和 `tmm.card` 的 effect 为 `external`，发送成功后返回回执。`tmm.receive` 的 effect 为 `idempotent`，挂起等待符合条件的新消息、引用回复或卡片按钮。

更多示例见[应用连接与工作流节点](apps.md)、[Agent](agent.md)和[脚本与变量](workbench.md)。
