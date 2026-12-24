# flowx 协作约定

## 范围


- 本仓库的目标是把 flowx 框架本身做完整：内核、SDK、runtime、存储、HTTP/API、客户端内核、首方插件、示例和测试。
- 以 [docs/architecture.md](docs/architecture.md) 为设计依据。第一版坚持单 host 进程 + 单 SQLite 数据目录；不做多副本、消息队列、多租户、沙箱隔离。可视化图形工作流支持分支（`flow.if`）、按次数循环（`flow.loop`）、数组迭代（`flow.foreach`）、合并与回边，但**不支持并行分支/通用 DAG**，也没有任意表达式/IR/通用 JSON DSL（复杂条件用 `bash` 或 TS 脚本）。
- 内核和基础服务插件**不注册任何节点**；系统节点由 `plugins/flowx-node-*` / `flowx-workflow-call` 独立插件提供并标记 `builtin: true`。发行版不再有示例节点插件，`examples/basic/` 只保留工作流。
- 自写内核，不引入 Cordis / DSH 的实现库或产品层协议。
- 修改画板、节点端口、连线或图校验前，必须阅读并遵守 [画板连线规则](docs/canvas-connections.md)。新增入口和交互须复用相同的图约束，行为变化须同步更新规则及回归测试。
- 所有页面、侧栏、弹窗和嵌套列表遵守[滚动与布局稳定性](docs/workbench.md#滚动与布局稳定性)。同页点击、保存、刷新和跨窗口同步不得让视图跳动。修改这些交互时补回归测试，涉及布局时用真实浏览器检查中间帧和最终位置。

## 首次发版前的临时约定

- 当前尚未发版。只维护当前实现和数据格式，不为此前的开发版本编写或保留升级、迁移、旧格式读写、旧接口别名或兼容分支。改动格式时直接更新实现、示例、测试和文档。
- 已授权 agent 按需删除本项目数据目录中不兼容的旧开发数据。当前版本仍须支持正常重启、崩溃恢复、按运行固定的工作流 revision 重放及查看历史。
- 首次发版后由仓库负责人亲自删除本节。
- rc版本也不会影响这个策略，仅剔除rc后才会考虑数据的迁移，兼容等

## 插件存储

- 插件的业务数据、配置、偏好、草稿及持久缓存统一由运行时保存。禁止使用 localStorage、sessionStorage、IndexedDB、Cookie、Cache API 等浏览器持久化机制，禁止按浏览器、窗口或端口分库存储。
- 主机插件使用同步 `ctx.storage`，页面插件使用异步 `await ctx.storage.get(key)`、`set(key, value)`、`delete(key)`、`entries()`。值必须是 JSON。两端按插件名分别分区，页面数据对本机客户端可见。凭据和私有状态只在主机管理，共享业务逻辑由主机提供 API。
- 开发默认共用仓库的 `data/`，打包后共用应用目录 `Flowx-App/data/`。不要自行拼接或选择其他数据目录。

## 开发方式

- Node.js ≥26、pnpm（见 `package.json` 的 `packageManager`）。源码直接由 Node 原生 TS 执行，没有编译步骤。
- 安装依赖：`pnpm install`（`.npmrc` 把 store/cache 放在 `.cache/`）。
- 运行：`pnpm flowx`（读取仓库根 `flowx.config.json`），打印可直接访问的 URL。画布工作流可在 UI 里编辑保存；`flowx-schedule` 会在 definition 变化后重排定时器。
- 测试：`pnpm test`；类型检查：`pnpm typecheck`。改完代码至少跑这两条。
- 框架和首方插件用 `node:test`，测试放在 `tests/*.test.ts`。用 `tests/helpers.ts` 的 `makeTempDir()` 准备临时数据和所需工作流，不依赖本地示例工作流，不要留下固定端口占用。
- 外部插件的专属测试只能放在该插件自己的源码目录内，独立运行。框架测试只用测试夹具验证通用插件机制。
- 写进 journal 的数据必须是 JSON；`canonicalJson` 是 inputHash 的依据。
- 重要不变量：每 run 单 driver、单在途 `ctx.call`、条件写/终态不可变、重放必须消费全部已记录 callIndex、`suspend` 不返回且 resume 不重入节点、`external` 崩溃后只人工 retry。
- 插件通过 `plugin.json` 的标准文件夹交付；首方插件实现放 `packages/`，`plugins/flowx-*` 只是标准文件夹包装。
- 系统节点在 `plugins/flowx-node-bash`（`bash`）、`plugins/flowx-node-flow`（`flow.if`/`flow.loop`/`flow.foreach`）、`plugins/flowx-node-human`（`human.confirm`）、`plugins/flowx-workflow-call`（`workflow.call`）；不内建 HTTP / 日志节点（天气等场景用 `bash` + `curl`）。`bash` 无沙箱，属于 `external` effect。节点视图（`/api/nodes` + UI）必须显示 `[built-in]`/`[plugin]` 与提供节点的插件名；节点说明保持简短，长说明放 `help` 并通过标题旁统一的 `?` 图标展示，不在属性面板堆叠文本。
- 生成物（`flowx-env.d.ts`、`tsconfig.flowx.json`）不要手写；它们由 `flowx-definitions` 在工作流目录生成。

## 完成标准

改了框架行为，要同步更新 `docs/architecture.md` 和 `README.md` 里受影响的部分，并补/改测试。不要把“已实现”和“还没做”混着写。
