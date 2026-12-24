# flowx 系统架构

flowx 由一个 Node.js 主机进程（host）和浏览器里的工作台组成。主机独占一个数据目录，负责加载插件、执行流程和保存记录。浏览器通过 HTTP 操作主机，靠服务器推送的事件（SSE）刷新画面。关闭页面后，主机仍可调度任务、等待应答和继续执行。

读代码时先分清三件事。**内核**决定哪些插件可以工作，**SDK**决定画布下一步走向哪里，**运行时**决定这个步骤应该执行、等待，还是复用上次的结果。

以批量查询为例，节点插件报告限流，运行时根据节点的副作用和重试策略决定何时再试。次数耗尽后，运行时把错误和处理决定写在同一条事件里。SDK 按所属循环的策略停止、跳过或收集该项，继续沿原图执行。工作台通过节点目录获取配置规则，按事件展示失败原因。内核只负责装配和清理插件。详见[单项失败处理](runtime.md#单项失败处理)。

## 组件如何协作

```mermaid
flowchart TB
  subgraph browser["浏览器"]
    client["客户端内核与 ui-shell"] --> views["工作流、Agent、Apps、插件、设置"]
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
    registry --> call["agent.call"] --> agents["agents · 项目队列与会话"]
    agents --> provider["Agent 提供者"]
    weixin["flowx-app-weixin · 微信 ClawBot"] <-->|本人私聊与最终回复| agents
    weixin <-->|绑定期间提供 weixin 服务| wxNodes["flowx-node-weixin"]
    wxNodes -->|注册收发节点| registry
    agents --> git["可选的本地 Git worktree 与合并审批"]
    plugins["脚本、人工确认、子流程、应用节点"] -->|注册| registry
    runtime --> store["runStore · 事件日志"]
    runtime --> blobs["blobs · 大字段"]
  end
  views <-->|HTTP 与 SSE| server
  modules -->|启动清单与模块| client
  defs --> db[("flowx.db")]
  store --> db
  agents --> db
  blobs --> files["blobs/"]
```

图中按调用和数据流画出主要路径。主机里的各项服务由同一个[插件内核](kernel.md)装配。浏览器有独立的内核和服务表，两个环境之间只交换请求、响应、模块和事件。

### 从服务名找到实现

主机插件在 `inject` 中写服务名。例如 `flowx-runtime` 依赖 `nodes`、`definitions` 和 `runStore`，装配后提供 `workflows`。同一插件可以消费和提供多个服务，也可以只注册路由或节点。

| 服务或入口 | 提供方与代码 | 负责什么 |
| --- | --- | --- |
| `hostLifecycle` | [host](../packages/host/src/index.ts) | 报告主机是否已就绪 |
| `desktop` | [托管主机](../packages/host/src/index.ts) | 提供已注册的桌面插件通信通道。独立 CLI 不提供此服务 |
| `definitions` | [flowx-definitions](../packages/runtime/src/definitions.ts) | 读取和保存画布，管理当前版本、历史快照和触发开关 |
| `nodes` | [flowx-nodes](../packages/runtime/src/nodes.ts) | 按类型查找节点定义，记录提供者和内置标记 |
| `workflows` | [flowx-runtime](../packages/runtime/src/workflows.ts) | 启动、驱动、恢复、取消、重试、补录和查询运行 |
| `runStore`、`blobs` | [flowx-run-store-sqlite](../packages/run-store-sqlite/src/index.ts)、[flowx-blobs](../packages/blobs/src/index.ts) | 追加和读取事件，按内容存放大字段 |
| `triggers`、`schedule` | [flowx-triggers](../packages/triggers/src/index.ts)、[flowx-schedule](../packages/schedule-trigger/src/index.ts) | 前者登记触发器描述，后者安排定时任务并提供下次运行时间 |
| `server` | [flowx-server](../packages/server/src/index.ts) | HTTP 路由、静态文件、SSE、来源和访问检查 |
| `/api/workflows`、`/api/runs` 等 | [flowx-api](../packages/api/src/index.ts) | 将请求转交给定义和运行服务，提供节点目录和运行事件 |
| `clientModules`、`pluginDev`、`pluginInstaller` | [flowx-client-modules](../packages/client-modules/src/index.ts)、[flowx-plugins](../packages/plugin-manager/src/index.ts) | 发布前端模块，管理插件目录、安装与更新 |
| `/api/marketplace/repositories` | [flowx-marketplace](../packages/marketplace/src/index.ts) | 管理市场仓库、检测新版、预览并手动安装或更新插件 |
| `apps`、`jira`、`tapd`、`tmm` | [flowx-apps](../packages/apps/src/index.ts) 和各 `flowx-app-*` | 分开管理应用授权与具体平台操作 |
| `projects:jira`、`projects:tapd` | Jira 和 TAPD 连接插件复用[项目库](../packages/projects/src/index.ts) | 同步项目和事项，本地搜索，在线读取详情 |
| `agents` | [flowx-agent](../packages/agent/src/index.ts) | 项目绑定、会话、审批和提供者注册。首方[适配器](../packages/agent-codex/src/index.ts)调用本机 Codex |
| 浏览器 `filePicker` | [flowx-file-picker](../packages/file-picker/src/index.ts) 和[页面组件](../plugins/flowx-file-picker/client.js) | 按需列出主机目录，返回用户选择的文件或文件夹路径 |
| 浏览器 `slots`、`shell` | [客户端内核](../packages/client-kernel/src/kernel.js)、[ui-shell](../plugins/ui-shell) | 管理视图挂载点、导航和页面 |

内核和基础服务都不注册业务节点。`plugins/flowx-node-*` 和 `plugins/flowx-workflow-call` 通过 `ctx.nodes.register` 注册系统节点，并声明 `builtin: true`。外部节点使用同一入口。应用连接也与节点分开，例如 `flowx-app-jira` 提供授权后的接口，`flowx-node-jira` 才把查询、评论等操作放进画布。

所有 [Apps 连接插件](apps.md#连接插件的架构) 必须声明 `category`、`view` 和本地图标 `icon`。host 在注册时校验这三个字段，通过 `GET /api/apps/:id/icon` 提供插件自带的 PNG 或 SVG。Apps 页面在提供绑定入口前检查客户端服务 `apps.view.<view>`。已连接的应用按分类显示，多个站点各有一个入口。微信插件的[分类视图](../plugins/flowx-app-weixin/client.js)通过 `agentChat` 定位绑定的项目和会话。

[Apps 页面插件](../plugins/flowx-apps/client.js)加载时用 `GET /api/apps?local=1` 预读本机列表，不刷新 OAuth 或调用扫码账号的 `profile`。插件只在内存中保留最近一份列表。打开 Apps 时先用已有列表渲染，再通过 `GET /api/apps` 更新连接状态和账号信息。从 Agent 跳转到指定事项时，等实时列表返回再定位站点，避免用过时的绑定判断事项是否可用。

每个应用同时只保留一次扫码或 OAuth 授权。切换方式时，[Apps 服务](../packages/apps/src/index.ts)先使旧票据失效，再释放定时器和扫码或回调资源。新的授权验证通过后才替换原有连接。页面从同一份应用列表生成分类、计数和站点入口，忽略已被更新请求取代的响应。

Apps 在注册时匹配 OAuth 应用凭据。连接插件可以通过 `token.onlyWithoutOAuth` 声明仅在缺少匹配凭据时提供令牌连接。应用列表、绑定和重新检测共用同一判断。[Jira](apps.md#管理连接) 在默认配置下采用这一策略，公开发行包无需携带私有密钥即可提供连接入口。指定 OAuth 实例 `baseUrl` 后，只有显式设置 `allowToken: true` 才允许用户填写令牌目标地址。

[TAPD](apps.md#连接账号) 由同一个连接插件通过 `ctx.get('desktop')` 查询 `tapd` 通道。桌面插件注册后提供企业微信扫码和备用令牌。独立 CLI 或缺少桌面插件的主机不注册 TAPD 扫码，也不会恢复后台页面。主机与客户端的服务表各自独立，页面窗口和更新服务只在客户端可见。复用同一数据目录的主机时，能力取决于先启动的主机。Apps 根据保存的授权类型选择检测方式，扫码、令牌和 OAuth 互相作废尚未完成的绑定尝试。项目库按当前授权选择数据接口，换绑时在同一事务内清理旧目录。

[扫码会话](../packages/app-tapd/src/session.ts) 通过继承的私有双向管道调用[桌面插件](../src-tauri/src/tapd/mod.rs)，只允许取码、轮询、访问指定的 TAPD 接口和关闭会话。每次扫码或恢复创建独立的隐藏窗口、内存会话和工作线程。主窗口只显示二维码和状态。隐藏页保持脚本运行以接收手机确认，等工作区导航提交后卸载登录页，改用无业务脚本的同源页面执行网页请求。主机确认当前用户和参与项目后才替换绑定。只有 TAPD 域的会话数据随绑定在主机加密保存。空闲两分钟后销毁隐藏窗口，下次在线操作时恢复并核对账户。读取 Apps 列表和本地目录不会创建窗口。

[TMM 接入](apps.md#tmm-消息与回复)沿用这项分工。`flowx-app-tmm` 在 Node 进程内按需加载其 `native/` 目录中匹配当前平台和架构的 release 版 SDK，维护扫码会话并查询群名和用户资料。它通过 Apps 的账号视图展示昵称，打开详情时再读取本机会话数量和 TMM 数据根目录。`flowx-node-tmm` 分别注册普通消息、22 型 HTML 卡片和收取消息节点。两个发送节点都在收到发送回执后完成。收取节点通过运行时的持久等待关联回执和可选按钮。

[微信 ClawBot](apps.md#微信-clawbot) 由 [flowx-app-weixin](../packages/app-weixin/src/index.ts) 直接连接微信 iLink。扫码确认后，Apps 在同一 SQLite 事务中保存加密授权并通过 `agents.prepareChannel` 返回的函数创建专属会话。`agent_channels` 标记用途，`agents.attachChannel` 挂接该会话的发送函数。启动时连接插件用 `apps.savedScan` 在运行恢复前同步恢复绑定，主机就绪后开始长轮询。更换绑定、断开、卸载或主动检测失败时中止长轮询和在途轮次。检测失败保留授权、游标和工作流等待，只有最新一次检测可改变连接状态，避免接收节点撤下后把消息误交给 Agent。新授权创建新会话，重启沿用原会话。

连接有效期间，连接插件通过子插件提供 `weixin` 服务。[flowx-node-weixin](../packages/node-weixin/src/index.ts) 注册 `weixin.send` 和 `weixin.receive`，在服务就绪时挂接收发会话。服务撤下时清理监听器，隐藏可添加入口，保留节点声明供已有卡片编辑。节点目录变化通过 `flowx/nodes-changed` 通知工作台。发送节点是 `external`，使用当前绑定的私聊地址和回复凭据。图片按 [iLink 媒体协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#cdn-媒体流程) 加密上传，凭据、上传地址和媒体密钥不写入 journal。

连接插件只轮询一次，校验私聊双方和消息类型后按顺序处理。收取节点用 `exec.suspend` 保存本地会话 ID、起始时间、顺序和筛选条件，重启只恢复同一绑定的未决等待。最早匹配的等待独占一条消息。下载附件和恢复运行前，连接插件在 `weixin_receipts` 中记录会话、消息和等待 ID。重复投递只能完成原等待。图片写入 blobs，运行历史保存附件引用。只有节点插件持有恢复密钥。

通讯会话由 `agent_channels` 标识，在线状态由当前绑定决定。`/api/agent` 分别返回 `channels` 和 `chats`。项目、最近、工作流续聊和归档列表排除通讯会话。断开的记录通过专属历史只读查看，即使项目已隐藏也能查看。

[Codex 适配器](../packages/agent-codex/src/index.ts)根据主机提供的 `Prompt.channel` 选择进程。普通项目、任务、工作流、本机登录检查和额度查询共用一个 app-server。每个通讯记忆目录按需启动一个独立的 app-server。因此微信和 Telegram 即使绑定同一工作目录也使用不同的进程。每轮重新检查登录和模型，独立配置工作目录、权限和 MCP 凭据。同一会话串行，不同线程可并发。RPC 以请求 ID 关联应答，以线程和轮次 ID 路由流式事件、审批与中断，结束时解除线程订阅。断开渠道只取消其会话，同一记忆目录的最后一个绑定离开后关闭对应进程。断开 Codex 或卸载提供者会关闭所有进程。

[通讯项目](../packages/agent-codex/src/channel.ts)以所选目录为根。主机按提供者、渠道、空间名、Flowx 项目 ID 和账号标识计算范围摘要。缺少稳定账号标识时使用会话 ID。Agent 在 `agent_channel_scopes` 中固定会话与范围的对应关系，拒绝跨账号挂接。通讯进程的 `CODEX_HOME` 和 `sqlite_home` 均指向 `<dataDir>/codex/messaging/<空间名>/<范围摘要>`。适配器在登录前核对目录、内存凭据存储、原生记忆生成和读取配置，在新建或恢复持久线程时启用线程记忆。任一检查失败即停止发送。记忆的提取、整理和读取由 Codex 完成。普通 Agent 的 Codex 目录保持不变。

[登录复用](../packages/agent-codex/src/login.ts)由本机 Codex 读取当前登录。主机通过子进程标准输入将访问令牌或 API Key 交给通讯进程，凭据存储固定为 `ephemeral`。ChatGPT 刷新请求由本机 Codex 处理，工作区不符时中止。主机不复制登录文件、续期令牌、全局配置或普通项目记忆。

原生项目 ID、受管线程 ID、最近完成的轮次及计数保存在适配器的主机 `ctx.storage` 中。恢复前核对绑定会话、原生项目、目录、线程状态和最后一轮 ID。新绑定创建新线程。默认每 32 轮换线程，换线程时带入同一 Flowx 会话的近期文本。超过 10 个线程时只归档本项目中已登记的旧空闲线程，保留 Flowx 历史。详见[微信项目的记忆与归档](agent.md#微信项目的记忆与归档)。

未匹配的消息交给 Agent。Agent 在创建轮次的事务中写入 `agent_channel_messages`，按会话和微信消息 ID 去重。连接插件在处理一批消息后保存加密游标。重启遇到已开始的消息时跳过，发送结果不明时不自动重发。

微信插件将通过校验且未重复的私聊文字或图片消息中的 `context_token` 加密保存在当前绑定中。取得凭据前，`sendBlocked` 向 Agent 提供操作提示，主机拒绝直发并将普通提问标记为本轮仅在本地回复。取得凭据后，直发和 Agent 回复使用同一份凭据。直发文字复用单会话的在途限制和历史展示，跳过提供者和模型上下文。专属会话不允许工作流复用。

Agent 登记轮次和消息 ID 后才调用连接插件的 [图片加载函数](../packages/app-weixin/src/images.ts)。下载仅访问微信 CDN 的 HTTPS 地址，不携带机器人凭据，受轮次取消信号和大小限制。插件按微信提供的附件密钥读取图片并识别格式，只把图片数据交给 Agent。服务将附件写入仍在运行的轮次，通知页面重新读取，并把图片传给本轮模型。下载地址和附件密钥不进入会话。读取失败会结束本轮、尝试提示发送人并继续处理下一条消息。

### Telegram 连接

[flowx-telegram](../examples/external-plugins/flowx-telegram/index.mjs) 是默认市场中的热加载外部插件。安装事务提交时即发布 Apps 连接器、`apps.view.telegram`、消息触发器和五个工作流节点。Apps 在主机上用 `getMe` 核验 Bot Token，并检查 Webhook 冲突。Apps 在扫码、令牌、OAuth 和本机连接成功后统一打开对应详情。Telegram 详情自动获取一次性私聊链接。本人点击 Start 确认用户 ID 后使用默认 Flowx 项目创建只读会话，群组另由本机授权。令牌只进入 Apps 加密授权，含令牌的 URL、上游响应和网络异常不进入工作流或浏览器。

每个有效绑定使用一个长轮询。主机 `ctx.storage` 保存绑定标识、群组、游标和消息处理进度。处理完一条更新才推进游标。回调校验用户、聊天、消息、随机标识及当前绑定。等待用 `resumeKey` 限定恢复方，按登记顺序独占匹配消息。插件在下载前固定接收方，附件写入 blobs。匹配触发器的工作流按绑定、聊天、消息和工作流 ID 生成稳定的运行 ID，启动前核对 revision。发送、编辑、删除和发起确认均为 `external`。

未匹配的本人私聊文字和图片可交给 `agents.attachChannel`。专属 Codex 会话使用 `telegram` 空间和按机器人、用户区分的 `spaceOwner`。主机保留尚未处理完的消息，按会话消息 ID 去重。等待本地审批期间仍继续收取工作流消息。失效、停用和断开都会中止轮询与专属会话，重新绑定后旧等待不能接收新消息。详见[连接步骤](apps.md#telegram)。

### 插件市场

内置插件 `flowx-marketplace` 向浏览器提供 `pluginMarketplace` 视图，由 [ui-plugins](../plugins/ui-plugins/client.js) 放入插件侧栏。进入插件页时默认打开市场，从数据管理定位插件时优先打开对应详情。主机把自定义仓库的地址、分支或标签、市场目录写入 `flowx.db` 的 `marketplace_repositories` 表。默认市场指向 `wwog/flowx` 的 `main` 分支和 `examples/external-plugins` 子目录。启动和恢复工作流无需等待市场响应。

添加或刷新仓库时，[市场插件](../packages/marketplace/src/repository.ts) 在临时目录浅克隆仓库，读取 [index.jsonl](extensions.md#插件市场与仓库格式) 和仓库内的缩略图。主机通过 `ctx.storage` 按仓库 ID 将完整列表、来源和 revision 写入 `flowx.db`。添加和移除仓库时，配置和缓存随同一事务提交。移除仓库会取消待处理的刷新，保留已安装的插件。

收到 `flowx/host-ready` 后，[后台检测](../packages/marketplace/src/updates.ts) 从缓存恢复版本信息，再异步刷新全部仓库，最多同时读取三个仓库。同一仓库共用在途请求。索引和缩略图都来自 Git 且提交未变时，直接复用缓存。刷新失败保留上次成功的列表并标记失败。检测期间不检出插件目录或安装插件。主机停止时取消未完成的检测。

仓库索引和安装副本变化时，主机通过 `/flowx/client-events` 发送 `invalidate` 通知。页面从 `/api/marketplace/updates` 读取仓库、revision、检测状态和可更新列表，连接恢复时重新同步。浏览市场时直接读取主机缓存，切换页面、标签或仓库复用已读列表和在途请求。当前仓库的 revision 变化后，页面在后台读取新列表，替换时保留搜索词和仍有效的类型筛选。

[索引解析器](../packages/marketplace/src/catalog.ts)读取每项可选的类型数组 `types` 和推荐文案 `banner`。页面把无类型的项归入「其他」，多类型插件在同一网格只显示一次。浏览页按索引顺序取前三条带文案的项轮播，切换时两张推荐在同一轨道上向左平移。新推荐就位后，白色进度条在 3 秒内从左向右填满，保持右端圆角，动画结束时触发下一次切换。页面不可见时暂停计时。点击横幅将显示名写入搜索框，按索引中的唯一 `name` 筛选，编辑搜索词后恢复普通匹配。搜索、按类型筛选或查看更新时隐藏横幅并停止计时。搜索框右侧的清空按钮同时重置搜索词、精确匹配和类型筛选，保留当前仓库和标签页。插件网格按名称复用控件，悬停或聚焦时显示只读简介。点击图标按当前状态发起安装预览、更新预览或打开本机插件详情。图标中央的进度环覆盖下载、待批准和提交阶段，操作结束时恢复安装标记。更新摘要只附带类型，进入「可更新」时才按来源和 revision 复用或读取相应仓库的缩略图。

主机按插件名比较市场和当前安装副本的版本，仅当市场版本更高时返回 `updateFrom`。版本比较结果不写入列表缓存。主机为每个插件选取可用的最高版本，相同版本按仓库配置顺序选取。两个入口的角标使用同一列表的长度。系统插件和外部目录不参与更新。

预览时按仓库 ID 和插件名重新查索引。若仓库提交已变化，主机直接用本次下载的快照更新缓存并通知页面，按新索引定位插件，返回实际预览的 revision 和来源。后台检测与预览写回前都检查缓存版本，避免覆盖并发请求已保存的列表。默认市场无远端索引时可使用随附索引。若远端缺少对应插件目录，或仓库不可达且没有远端缓存，源码版可展示完整的本地示例。页面标明来源，预览和安装不能在本地与远端文件之间自动切换。

[安装队列](../packages/marketplace/src/index.ts)允许不同插件同时下载。每组用 Git `read-tree -u` 取回选中目录的文件，进入 `pluginInstaller` 后逐个预检和提交。页面按插件名跟踪进度与审批，同名操作不会重复提交。具体交互见[插件目录与详情](workbench.md#插件目录与详情)。

市场、本机路径、文件夹上传和 Git 安装共用[安装审批窗](../plugins/ui-plugins/client.modules/approval.js)。主机在暂存副本上读取清单、静态提取入口中的注册信息，计算涵盖文件内容、路径、模式、本地版本和启用状态的指纹，随即清理暂存目录。预览不执行插件，也不在等待审批时持有安装锁。审批窗展示的注册项可能不完整，不能用于限制插件权限。

批准后，市场按仓库和 revision 分组重新下载。提交变化会使旧审批失效。安装锁内再次核对指纹、本地版本和启用状态。新装拒绝同名覆盖，升级要求目标版本更高。各项独立提交，单项失败不会撤销其他成功项。更新保留停用记录和按插件名分区的存储。

[主机版本控制器](../packages/host/src/hot-plugins.ts)统一维护当前已加载的插件清单。纯页面插件发布、停用和移除时也更新这份清单。`GET /api/plugins` 分别报告运行中的 `active` 和下次启动的 `enabled`。安装、切换、重载和移除成功后，`flowx/plugins-changed` 通知市场刷新。

[停用和移除预览](../packages/plugin-manager/src/workflows.ts)从节点注册表取出该插件实际提供的类型。插件管理与 Apps 断开连接共用[当前画布筛选](../packages/runtime/src/editor.ts)和[确认框名单](../packages/client-modules/src/ui.js)。只列出开关已开启、触发方式符合操作范围且包含匹配节点的工作流。插件管理覆盖定时和外部自动触发，Apps 断开连接影响画布上的自动触发，单独配置的 Webhook 不在范围内。空名单不展示，同名时附上 ID。未结束任务按各自固定的 revision 匹配，单独统计取消数量。

确认指纹绑定插件、操作、节点类型、将停用的画布版本和待取消的运行 ID。主机在变更锁内重新核对，先检查在途请求与服务依赖，再关闭自动触发并取消相关运行。等待这些运行退出后再次检查，期间新增的任务需要另行确认。影响范围变化时，工作台重新拉取预览，请用户再次确认。仅卸载节点提供者时，无关运行可继续。安装、启用或重载主机代码仍须满足全局空闲检查。

`flowx-plugins` 用主机 `ctx.storage` 保存停用时实际注册的节点类型。启动时对已停用的插件读取这些记录，缺少记录时从清单和入口静态提取，不执行插件。已有可用提供者的类型优先。工作流仍引用已停用节点时，主机关闭其自动触发。普通主机插件等待重启卸载期间也立即撤下节点。工作台按 `/api/nodes` 的可用节点和 `disabledNodes` 更新编辑卡片。运行到缺失节点时，运行时记录带原因的 `NODE_NOT_FOUND`，画布顶部显示运行错误，执行历史保留原始结果。

[市场中的外部插件](extensions.md#市场插件的节点和页面)按需注册页面、设置、Apps 连接、HTTP 路由、触发器和节点。主机在[热加载接口](../packages/host/src/hot-contract.ts)提供节点注册表使用的 Zod 和 HTTP 错误类型。普通插件和热加载插件共用[主机存储接口](../packages/host/src/storage.ts)，按插件名分区保存 JSON。`flowx.db` 的 `plugin_storage` 表以插件名和键为联合主键，只有活动 Fiber 可以写入。插件预检使用进程内存库及模拟服务，不发出主机就绪事件。热加载连接器可注册 Apps、触发器和节点，通过受限接口访问自身授权及等待。主机已就绪时仅对提交后仍活动的插件补发就绪通知。客户端完成模块切换后通知 Apps 刷新目录。

RSS 订阅器保存来源、最近的文章和已读状态。GitHub 助手只保存本地关注列表。天气插件按经纬度合并并发请求，成功结果由页面和工作流共享 60 分钟。所选城市经页面存储接口写入主机，预报只在主机缓存，切换城市或重新打开页面不会延长有效期。

## 主机从启动到停止

1. [CLI](../packages/host/src/cli.ts) 调用 [loadHostConfig](../packages/host/src/config.ts)。[仓库配置](../flowx.config.json)使用配置文件旁的 `plugins/` 作为系统插件目录。CLI 启动前[独占数据目录](../packages/host/src/host-lock.ts)，通过 `runtime.lock` 持有与业务数据库独立的进程锁，在 `active-host.json` 发布就绪主机的进程号和地址。第二个入口复用已运行的 `127.0.0.1` 服务，避免重复恢复任务或启动调度器。主机启动时创建 `<dataDir>/workflows/` 和 `<dataDir>/plugins/`。画布目录随数据目录确定，插件参数不能改写它。示例工作流需要手动导入。
2. [加载器](../packages/host/src/loader.ts)扫描系统目录、外部目录和 `<dataDir>/plugins/`，先检查清单与名称冲突，再应用 `enabledPlugins` 和停用、移除记录。主机把浏览器入口交给客户端模块服务。
3. [startHost](../packages/host/src/index.ts) 创建根上下文，按插件名顺序载入普通主机入口。内核按服务是否齐备决定何时调用 `apply`。定义服务读取工作流，节点插件向注册表登记类型。随后主机初始化选择热加载的外部插件。缺依赖的插件保持 `pending`，普通插件初始化报错会使启动失败。
4. 主机等待 HTTP 监听就绪。准备期间 `hostLifecycle.ready` 为假，HTTP 返回 503。就绪后，主机先调用 `workflows.recover()`，再发出 `flowx/host-ready` 启动定时调度。之后保存或删除工作流只重排该 ID 的定时器，保留其他工作流的调度和所有在途记录。这个顺序让恢复逻辑能看到完整的节点注册表，并让调度器识别上次尚未结束的运行。
5. 停机时，主机停止热更新，关闭 HTTP 服务，卸载插件，清理临时版本并关闭数据库。运行时中止在途调用、清除内存计时器，保留可恢复的日志。用户主动取消则会写入不可逆的 `run/cancelled`。

## 跟踪一次审批

以 [版本发布审批](approval.flowx.json) 为例。画布有五个节点，每次完成审批只执行其中三个步骤。手动触发标记不占步骤，两个结果分支只走一个。

| 阶段 | 发生的事 | 留下的记录 |
| --- | --- | --- |
| 导入 | 工作台向 `POST /api/workflows/import` 提交画布。定义服务分配新 ID，校验并保存文件。编辑接口返回本机检查结果 | 当前版本指针和不可变画布快照 |
| 启动 | `POST /api/runs` 提交导入后的 ID。运行时固定该版本，返回 `runId` | `run/created` |
| 等人回答 | `human.confirm` 调用 `exec.suspend`，本轮驱动退出 | 第 1 次调用的 `step/started`、`step/waiting`，含等待 ID 和应答格式 |
| 提交决定 | `POST /api/waits/:waitId/resume` 校验布尔值。驱动从入口重放，直接取这次回答作为第 1 步的输出 | `wait/resolved`、`step/completed` |
| 选路 | `flow.if` 读取 `{{review}}`，解释器按布尔结果选边。选中的 `js` 节点返回通知文字 | 第 2、3 次调用各自的开始与完成事件，随后是 `run/completed` |

**运行时重放**用于继续未结束的运行。它会校对历史调用，复用已完成的输出，再执行剩余步骤。**工作台回放**只读运行时固定的画布和事件，即使点击播放也不会执行脚本。两者共用同一份日志。

### 其他入口和执行边界

- 手动运行、定时触发、[Webhook](../plugins/trigger-webhook/src/index.ts) 和子流程最终都调用 `workflows.start`。触发来源写入运行记录。关闭自动触发仍可手动运行、调用子流程或回答已有等待。
- 手动运行可在 `run/created.target` 固定目标节点和执行范围。SDK 校验完整画布，`only` 直接执行指定步骤，`through` 从入口按实际分支执行到目标并返回其输出。进入无法到达目标的路径前停止，避免执行无关分支。两者沿用原图、固定版本和正常的调用日志，等待恢复及重试时仍遵守原范围。
- 循环最后一轮若无法经完成出口再次到达目标，`through` 会在本轮内重新判断可达性，排除依赖下一轮的路径。
- 单步运行可指定 `target.reuseRunId`。运行时读取同一工作流已结束的日志，SDK 对照来源版本核对入口、沿途步骤类型和实际使用的出口（含进入目标的最后一条边），使用已记录的输出还原目标执行前的变量，不调用上游插件。单步记录没有完整循环帧，不能沿回边推算下一轮。目标仍使用当前保存的配置。新运行把输入和上游快照写入自己的 `run/created`，重启恢复和重试不再读取来源运行。
- 一个运行只有一个驱动器和一个执行游标，同一时刻最多有一个未结束的节点调用。分支可以汇合，也可以沿回边循环。同一运行不支持并行分支或通用 DAG 调度。不同运行可分别推进。
- [子流程](../packages/workflow-call/src/index.ts)有独立运行记录。父步骤等待子流程结束，重放时按稳定 ID 重新关联。禁止直接或间接递归。定时器发现同一触发器还有未结束的运行时会跳过本次触发。
- [SDK](../packages/sdk/src/index.ts) 校验图、解析变量、选择分支并维护循环。普通步骤经运行时校验和调用。`flow.loop` 和 `flow.foreach` 的轮次由解释器维护，循环体内的步骤照常记录。模板仅支持路径读取，复杂计算可交给脚本节点。

### 编辑时如何检查本机配置

创建、预览、导入、克隆、读取和保存画布时，[编辑接口](../packages/api/src/index.ts)与 Agent 共用[工作流检查](../packages/runtime/src/checks.ts)。`check.issues` 按节点 ID 返回插件、输入、本机依赖和图结构问题，可附带字段名。SDK 在原有的入口、可达性和循环检查中定位相关节点。非法的图结构仍会拒绝保存，未完成的画布可以保存和修复。

[节点契约](extensions.md#节点契约)用 `input` 声明固定输入，用 `fieldRules` 描述联动字段。节点用 `requiresApp` 声明应用依赖，Apps 根据本机绑定和连接器配置检查账号及授权范围。同步只读的 `checkConfig` 检查其他本机资源和配置，例如 Agent 项目与会话、子工作流 ID、脚本语法或循环参数。模板字段的实际值留到运行时校验。检查不调用 `execute`，不创建运行，不刷新授权或探测远端。暂不可用的节点通过 `unavailable` 声明原因，注册表保留来源和 schema，供已有卡片编辑。微信会话只在绑定有效时接收消息。

编辑卡片和属性面板共用诊断。输入时先根据声明提示必填项，保存后只合并与当前草稿匹配的检查结果。插件目录或绑定变化时，工作台通过 `GET /api/workflows?checks=1` 批量获取工作流 ID、版本、检查结果和开关状态。左侧列表同步更新所有工作流的「编译错误」标识，保留当前选择、输入和连线。检查结果不写入画布、导出文件或 journal。运行时按实际执行路径校验，失败原因由顶部提示和执行历史展示。历史回放只使用固定版本和运行事件。

HTTP 和 Agent 在开启含定时或插件自动触发器的画布前都重新检查当前版本，存在工作流错误时拒绝开启。首次保存含错误的定时配置时开关保持关闭。加入新的插件触发器类型时默认关闭开关。插件通过节点注册表声明 `trigger.<类型>`，目录将其单独列入 `triggers`，仅从插件事件处理函数启动。运行时检查触发器 ID、出边和当前版本的节点配置。已开启的画布在连线未完成或步骤不可用时暂停调度。调度器在绑定或节点变化后重排定时器，每次触发前复查步骤。已加载文件中各个定时器的 Cron 解析仍独立。关闭开关、手动运行、子流程调用及仅有外部触发器的工作流不受定时启用检查限制。

主机就绪、节点目录或应用绑定变化时，运行时检查当前版本中含画布自动触发器的工作流。若直接引用的节点所需应用已解绑，或节点的 `unavailable()` 返回 `disableSchedule: true`，则持久关闭该工作流的自动触发。恢复连接或重启主机后仍须手动开启。绑定仍在但连接检测失败时只暂停调度。此检查不取消已启动的运行，也不修改运行固定的版本。

[工作流开关存储](../packages/runtime/src/definitions.ts)在同一事务内关闭开关并写入自动停用记录 `workflow_trigger_pauses`，保存最初导致停用的依赖种类和名称。后续其他依赖断开不会替换它。记录独立于画布版本，主机重启后仍有效，不进入工作流导出或运行日志。`workflow_trigger_reminders` 单独记录已领取的弹窗提醒。显式切换开关或删除工作流时，自动停用原因和提醒记录随开关记录一起清除。

插件实际加载或 Apps 重新连接后，[提醒检查](../packages/runtime/src/editor.ts)按当前画布核对触发器，用 `checkWorkflow` 一次收集节点提供方、解析后的 Apps 依赖和全部编译错误。最初导致停用的依赖和本次恢复的依赖都必须仍被引用，两者可以不同。只在全部依赖可用、没有诊断项且画布完整时，通过操作响应的 `workflowsToEnable` 返回名单。每次自动停用只领取一次弹窗提醒。编辑器用同一套检查计算 `needsManualEnable`，左侧列表据此显示「待手动开启」。领取弹窗提醒不影响列表标识和开关。

工作流列表在支持自动触发的条目右侧显示独立开关。开关按所在行的工作流 ID 和版本提交，保留当前画布、选择和列表滚动位置。轮询和保存会原位更新开关。待手动开启的工作流也可在列表右键选择「开启」或「保持停用」。「开启」与列表开关共用定时启用检查和调度更新。「保持停用」复用显式关闭自动触发的写入，不触发启用事件。工作台提交当前开关值 `expectedEnabled`，待手动开启时还校验 `expectedAutoPaused`，避免旧菜单覆盖其他窗口已作出的选择。成功后清除该工作流的自动停用原因和提醒记录。运行概览用 `autoPaused` 区分自动停用和用户停用，其他窗口在轮询时清除已处理的标识。

需要重启的插件在实际加载前不发送提醒。工作台打开、刷新节点状态或修复画布并保存时，使用 `pendingEnable` 中的候选 ID 补查未发送的提醒。普通读取不消耗提醒。可见的编辑器跳过未保存的草稿，通过 `POST /api/workflows/enable-reminders` 让主机复查最新版本并领取名单。点击条目通过 `shell.navigate('main', { definitionId })` 打开画布，保留其他画布草稿。用户主动开启时仍执行原有的定时启用检查。

Apps 断开确认框通过 `disconnect-preview` 获取将被停用的工作流。预览与实际停用共用筛选逻辑，按当前画布、自动触发开关和节点的 `requiresApp` 声明匹配。每个工作流只返回一次，使用最新显示名称，不返回节点配置。列表为空时省略工作流提示。提交时主机重新检查应用和列表指纹，若有变化则保留连接并刷新确认框。

Telegram、微信、TMM、Jira 和 TAPD 节点声明固定的应用 ID，包括项目目录节点。`agent.call` 按提供者声明解析依赖，默认使用 Codex。本机 Codex 沿用已有登录，仅在 Apps 中主动断开才视作解绑。提供者需要运行时变量才能确定时保留运行时检查。`agent.sessions` 只读本机会话，不依赖应用连接。

### 工作流和插件的传输

- `GET /api/workflows/:id/export` 返回 `*.flowx.json`。画布仍使用 `id`、`title`、`description` 和 `graph`。有外部依赖时，传输层增加 `plugins` 数组。[插件管理器](../packages/plugin-manager/src/index.ts)按节点所有者和已知的停用记录找出外部插件，按主机服务注入关系先收集提供方，相同插件只打包一次。系统插件不打包。缺失且无法确定来源的节点保留原配置，接收方检查本机可用性。
- `GET /api/plugins/:name/export` 单独下载 `*.flowx-plugin.json`。每个插件包包含 `name`、`version` 和 `files`，文件项包含相对路径 `path` 和 `contentBase64`。热加载主机插件使用生效中的快照，其他插件读取插件目录。跳过点开头的隐藏项，拒绝链接及特殊文件。每个插件上限为 4000 个文件和 16 MiB 原始内容。
- 工作流与插件详情共用目录选择器，可选浏览器下载。保存到主机时，工作台向对应的 `POST /api/workflows/:id/export` 或 `POST /api/plugins/:name/export` 提交 `directory`，携带 `x-flowx-export: 1`，工作流另带当前版本的 `If-Match`。主机生成内容和文件名，通过[共用保存逻辑](../packages/server/src/export.ts)在已有目录排他创建文件，重名时编号。工作流禁止直接写入受管的画布目录，插件包禁止写入自身目录、运行快照及两者的子目录。
- 工作台按内容识别拖入或多选的文件，插件目录递归读取。预览将画布交给 `POST /api/workflows/preview` 校验和检查本机配置，将插件文件交给 `POST /api/plugins/preview/local` 静态审核。预览不执行候选插件，不保存工作流。相同指纹合并，同名不同内容须先选定一个版本。
- 单项确认只提交所选项。批量确认先按顺序用原文件和预审指纹调用 `POST /api/plugins/install/local`，再调用 `POST /api/workflows/import`。每项单独显示结果，成功项不重复执行。画布接口剥离传输层插件，不能借工作流导入安装代码。插件安装后重新检查关联画布，诊断和插件包都不进入工作流版本。

## 工作流如何交给 Agent

`agent.call` 和 `agent.sessions` 的 `project` 可省略。未绑定会话以空项目键单独排队，按会话使用 `<dataDir>/agent-workspaces/<chatId>/`，不注入项目绑定。空键只用于会话和任务记录，不出现在可选项目列表。项目留空时，查询、复用和续聊只匹配未绑定会话。关联事项和独立 worktree 必须指定本地项目。

`agent.call` 是外部调用。运行时在 `run/created` 中记录启动时的工作流显示名称，节点从运行记录取得这个名称、工作流标识、运行 ID、调用序号和尝试次数。[Agent 服务](../packages/agent/src/index.ts)在同一个 SQLite 事务中登记会话、轮次、`agent_workflow_turns` 和 `agent_tasks`。任务状态取自轮次。任务键用于复用会话，结构化事项按应用、站点、项目、类别和编号匹配，入队和执行前核对本地绑定。执行历史按 `runId`、`callIndex`、`attempt` 回到原轮次，后续的手动续聊和撤回不会替换原调用。

[轮次队列](../packages/agent/src/turns.ts)按本地项目和入队顺序调度，排队即占用会话。任务获得执行名额后才读取当前项目绑定和已完成的会话消息。入队和结束时只调度本项目，修改并发上限后重查所有排队项目。不同运行可以使用不同 worktree，同一事项串行，直接使用项目目录的工作流任务独占该项目的队列。审批和提问仍占执行名额。每个运行依然只有一个在途调用。取消会停止对应轮次，重启将排队和执行中的轮次标为中断，未完成的外部调用须人工核实后重试。

启用 [worktree](../packages/agent/src/worktree.ts) 时，主机从项目当前提交创建独立工作区。变更形成候选提交，若目标分支已前进，先尝试整合，再展示相对最新提交的差异。单次批准绑定具体提交。主机按仓库互斥，复查分支、提交和工作区后仅快进合并。拒绝、冲突或审批过期会保留工作区。合并结果不明时保留记录供核实。撤回从原分支最新提交发起新任务，关联原运行并重新审批。

Agent 侧栏的会话右键菜单提供置顶、重命名和归档操作。命令使用打开菜单时的会话 ID，悬停不增加行内按钮。通讯会话只提供置顶或取消置顶，排队和运行中的项目会话禁用重命名和归档。

`agent_chat_pins` 按会话 ID 保存置顶关系。列表先按置顶顺序倒序，再按最近活动时间倒序。重复置顶不会重新排序。置顶和取消置顶均不修改会话活动时间，通过 Agent 的 `refresh` 事件同步各窗口。

Agent 以首轮来源确定会话的默认标题和工作流标识。「置顶」、项目列表、「最近」和归档列表通过 `workflowRun` 取得首轮的工作流 ID 和运行 ID。图标使用独立按钮打开该次执行历史，不触发会话选择或恢复。后续任务和手动改名不改变跳转目标。SQLite 临时视图 `agent_named_chats` 通过会话索引找到首轮，若该轮来自工作流并且标题仍是默认输入摘要，就用该轮的工作流名称和任务创建时间生成显示标题。项目列表、最近、归档、任务和 `agent.sessions` 共用这一规则。后续轮次和 `updated` 的变化不影响标题。

[归档扫描](../packages/agent/src/tasks.ts)在启动、保存设置及每分钟执行。只归档首轮由工作流发起、未置顶且没有排队或运行轮次的空闲会话。归档更新直接排除 `agent_chat_pins` 中的会话，取消置顶后下次扫描按原活动时间检查。默认期限为 3 天，恢复会话后重新计时。`agent_settings` 在当前数据目录共享归档期限和并发上限。

[Codex 适配器](../packages/agent-codex/src/rpc.ts)为每个 `codex app-server` 子进程复制主机环境，补充 `127.0.0.1`、`localhost` 和 `::1` 的代理例外，让 [运行时 MCP](agent.md#运行时-mcp-和插件指引) 的临时端口走本机直连。`NO_PROXY` 和 `no_proxy` 分别继承各自的规则，缺少一项时沿用另一项。全局直连时，大写变量仍显式列出回环地址，供 Codex 匹配 IP。小写变量单独保留 `*`，让优先读取它的 `curl` 继续直连。主机环境和代理地址保持不变。

[Agent 侧栏](../plugins/flowx-agent/client.modules/projects.js)在「新聊天」上方常驻搜索框，在客户端按项目名和会话标题筛选列表。列表底部保留「已归档对话」，有已断开的通讯会话时还会显示「通讯会话历史」。

[项目存储](../packages/agent/src/store.ts) 用规范化后的真实目录标记默认项目 `self`。开发环境以配置文件目录为准，指定应用数据目录时使用 `<dataDir>/plugin-dev`。Agent 客户端根据 `self` 隐藏默认项目的三点按钮和所有「项目设置」入口。手动对话中，只有默认项目展开插件指令并接入 Flowx 运行时 MCP。其他项目把提问交给提供者在所选目录内处理。工作流发起的调用和通讯会话仍按各自规则获取摘要工具。

默认项目的手动对话中，查询节点参数和保存工作流共用 `flowx_workflow`。为避免查询也被当作写操作，[适配器](../packages/agent-codex/src/index.ts)仅对本轮 `flowx_runtime` 列出的工具将审批交给 Flowx。[管理工具](../packages/agent/src/management.ts)按 `action` 校验权限，修改工作流、改变运行状态、测试或发布插件前通过 `sink.ask` 等待一次确认。Codex 另行发出的 MCP 工具确认也交给当前会话逐次处理。其他 MCP 服务的配置和命令审批策略保持不变。

## 数据放在哪里

| 位置 | 内容与生命周期 |
| --- | --- |
| `<dataDir>/workflows/*.flowx.json` | 可编辑的工作流文件。工作台或 API 保存后立即登记，直接修改后保存和删除会检查原文件哈希，重启主机可重新扫描 |
| `<dataDir>/flowx.db` | `definitions` 保存版本，`definition_current` 指向当前版本。`run_events` 按 `(run_id, seq)` 存放追加式日志。显示名称、触发开关、应用绑定、项目摘要、Agent 会话和 `plugin_storage` 键值数据也使用此库 |
| `<dataDir>/blobs/` | 启用 blob 服务后，超出阈值的大字段单独存放。历史详情和恢复可能需要这些文件，目前没有自动回收 |
| `<dataDir>/plugins/`、`plugin-state.json` | 安装副本、停用和移除记录。系统及外部插件源码仍在其配置目录 |
| `<dataDir>/apps.key` | 应用连接的本地密钥，恢复已保存的远端连接需要一并保留 |

**设置 → 数据管理** 通过 `GET /api/storage/usage` 读取[存储用量](../packages/api/src/storage.ts)。主机将当前 `dataDir` 注入 `flowx-api`。进入页面或手动刷新时，接口异步遍历普通文件，按文件逻辑大小汇总，跳过符号链接，并发请求共用正在进行的统计。工作流按源文件路径关联当前 ID 和显示名，插件按安装目录定位。数据库及其 WAL、共享内存和日志文件统一计入共享数据库。统计不读取文件正文，也不回收附件或历史。启用文件选择器时，`browseDirectory` 复用主机目录列表提供只读浏览。

[SQLite 层](../packages/sqlite/src/index.ts)按数据目录缓存同步连接，文件数据库采用 WAL。各插件在初始化时创建自己的表和索引。[RunJournal](../packages/runtime/src/journal.ts) 统一处理大字段、摘要和条件写入。每轮驱动按日志顺序建立调用与等待索引，记住末尾序号。驱动、应答、取消和重试写事件时，[存储插件](../packages/run-store-sqlite/src/index.ts)在一条 SQL 语句里检查序号并写入下一条事件。等待外部调用期间不持有事务。若用户已取消运行，日志序号就会改变，迟到的结果无法覆盖终态。该机制依赖单进程独占数据目录，不支持多副本共享写入。

画板与 SDK 使用相同的节点 ID 保留规则。触发器出边省略 `fromPort`，条件和循环出边必须指定出口。SDK 校验图时建立节点和出边索引，解释器沿索引逐步执行。每条步骤事件都带有节点 ID、所在循环的轮次和尝试次数。重放前检查调用编号从 1 开始连续递增，再逐次核对节点、输入哈希和图中位置，结束时检查全部历史调用已被消费。人工重试只授权指定 `callIndex` 和 `attempt` 的下一次执行。

每次运行固定画布版本，**节点插件代码没有随版本封存**。已完成步骤沿用日志，未完成步骤可能使用更新后的插件。若外部写入的结果未知，运行会中断，需先核实再决定补录或重试。详见[运行与恢复](runtime.md)。

## 浏览器如何同步

首页从启用的客户端模块快照中选取一个[开屏入口](extensions.md#开屏动画)，按插件名升序取第一个。选中时，HTML 预载同一 revision 的动画模块，随清单下发该插件页面分区的 `splash` 值。页面直接输出深色背景和独立于 `#flowx-root` 的不透明开屏层。工作台在背后正常布局，保持不可见和不可交互。没有开屏入口时直接按工作台主题显示。

[客户端内核](../packages/client-kernel/src/kernel.js)同时开始播放和装配客户端插件。动画结束、跳过、出错或超过 7 秒后，仍需等普通插件挂载完成才会淡出开屏层并恢复交互。启动失败立即撤下开屏层并显示错误。安装、热更新和切换页面均不会重播。新窗口先隐藏，背景与开屏层一致，等待开屏内容或工作台首次绘制后显示。隐藏时若帧回调暂停，页面会在内容挂载 100 毫秒后请求显示。窗口创建 5 秒仍未收到请求时也会显示，以便查看启动异常。

[客户端模块服务](../packages/client-modules/src/index.ts)返回 HTML、模块清单和共享库映射。单文件入口和多文件目录都从已发布的快照读取。热更新沿服务和插槽依赖找出受影响的插件，按启动清单顺序装配这些插件。每次挂载的视图独立清理。`ui-shell` 提供导航，`ui-workbench` 实现画布。工作流的编辑、执行和历史查询都经过主机接口。工作台用当前 revision 限定自动保存、删除、触发开关和手动运行。主机在异步准备保存前后各检查一次版本，冲突时返回 412，不写图也不停止运行。冲突草稿可经导入接口另存为新工作流。节点目录分别描述调用前的输入和校验后的输出，画板据此区分必填项与可省略的默认值。

客户端内核在插件热重载失败时直接显示错误和「重启」按钮，即使界面插件失效也可操作。连续失败复用同一提示，更新成功后移除。点击时，浏览器重新加载当前页面，桌面版通过 `desktop.restart()` 请求原生进程重启，并沿用退出时的主机清理和已下载更新安装流程。重启请求失败时保留原始错误，允许重试。

工作流编辑页让导航和编辑操作共用一行。窄屏用 CSS 子网格对齐标题栏，保留原有的导航按钮、改名输入框和画布。编辑操作区可用宽度不超过 560px 时，「执行历史」和「手动运行」只显示图标，保留悬停提示和无障碍名称。

[标题滚动](../plugins/ui-shell/client.modules/title-scroll.js)通过事件委托处理工作流和 Agent 顶栏、侧栏的标题。Agent 顶栏只展示会话标题，宽度上限取 20em 和可用宽度的 75% 中的较小值。文字溢出时，Web Animations API 以每秒 40px 的速度平移文字层，保留行和滚动容器的位置。到达末尾后停止，移出或开始改名时复位。

侧栏通过 `titleDetails` 按需提供详情，悬停或键盘聚焦 400ms 后，外壳在整行右边缘外 8px 显示一个不接收指针事件的提示，离开时取消请求。箭头指向该行可见部分的中心。宽屏下只在箭头仍对准该行的范围内避让主区控件和画布节点，窄屏下提示位于侧栏遮罩之上。提示无法避开草稿、审批请求等重要内容时隐藏。菜单和对话框优先显示。

[工作台](workbench.md#实时运行画布)按 `runId` 跟踪手动运行。详情接口只读一次日志，状态、步骤、等待和终端提示符对应同一批事件。[画板运行快照](../plugins/ui-workbench/client.modules/model/trace.js)按调用序号合并尝试记录，并按节点和所属循环索引步骤。详情请求成功后，面板、终端和变量提示一起使用新快照。历史回放按播放进度选择可见步骤。画布取自运行固定的 revision。编辑和回放的权限边界见[画板连线规则](canvas-connections.md)。

[共享界面模块](../packages/client-modules/src/ui.js)提供工作台、插件管理、导航和 Apps 使用的 DOM 工具及 JSON 请求函数。工作台、插件管理、插件市场和 Agent 通过 [共享弹窗模块](../packages/client-modules/src/modal.js) 展示确认、输入和手动复制界面。`ui-shell` 提供主题样式。弹窗挂在页面顶层，视图刷新时保留输入，发起操作的视图卸载时取消操作。工作台等待确认时仍可接收更新，删除前按原工作流重新定位列表项，编辑前检查草稿是否仍是同一份。Apps 的 [OAuth 授权](apps.md#连接方式和凭据存储) 在桌面端由本机主机唤起默认浏览器。浏览器先访问一次性回环地址，取得回调校验所需的临时 Cookie，再跳转到服务商。网页版在新标签页授权。两端均保留工作台页面，通过独立的票据查询授权结果。

`ui-shell` 用页面 `ctx.storage` 分别保存界面字体 `uiFont` 和代码字体 `codeFont`。客户端模块服务在启动清单和偏好事件中下发这两项。工作台校验单个字体名称后更新根元素上的 `--fx-sans` 和 `--fx-mono`，保留默认字体作为后备。恢复默认时删除对应键，切换字体无需重新挂载视图。

`ui-shell` 在设置、Apps、插件管理、工作台侧栏和历史列表等滚动区域统一使用 `scrollbar-gutter: stable`，切换长短内容时保持可用宽度。插件自有的纵向滚动容器可加 `fx-scroll` 类复用此规则。侧栏和弹窗内有独立滚动区时，外层不重复留位。

同页操作遵守[滚动与布局稳定性](workbench.md#滚动与布局稳定性)。设置分区、Apps 分类和账号、插件详情与市场重复选中时复用当前视图。节日横幅为插图、标题和日期预留空间，保存和同步时原位更新。数据管理刷新时在挂载前填充已展开的明细，并分别保留外层和各明细列表的滚动位置。

[HTTP 服务](../packages/server/src/index.ts)按真实路径限制静态文件的访问范围，指向目录外的链接返回 404。每条通知路由共享一个心跳计时器，最后一个订阅者断开后停止心跳。Bash 的输出流按运行单独管理。

| 事件流 | 用途 |
| --- | --- |
| `/api/events` | 通知运行变化和节点目录变化。没有历史事件补发，重连后重新查询快照 |
| `/api/runs/:runId/terminal` | Bash 节点通过 `flowx/terminal-output` 报告输出。API 在内存中按运行、调用和尝试保留有限的末尾内容，向订阅该运行的卡片和右侧面板推送。画布放置节点时为终端预留空间。终端按命令行数分配可滚动的输出区域，增量更新文本，结束时保留该区域。调用结束释放缓冲，输出片段不进入 journal，历史从步骤结果读取 stdout 和 stderr |
| `/flowx/client-events` | 推送模块清单、页面存储变动、工作台偏好及数据刷新通知，重连时重新发送清单和偏好 |
| `/api/agent/events` | 更新 Agent 对话、工具活动和待确认请求 |

运行详情按 Bash 的 `step/started` 记录生成 `run.terminalPrompts`。提示符使用当前主机的用户名、短主机名和步骤工作目录的末级名称，主目录显示为 `~`。相对目录和省略的目录以主机当前工作目录为基准。提示符仅用于展示，不进入 journal、节点输出或下游变量。在 POSIX 系统上，命令独占进程组。取消、超时或输出超限时，即使 Shell 已退出，主机仍向进程组发送终止信号，清理持有输出管道的后台任务。

`ui-shell` 统一控制宽窄布局。窗口跨过 760px 断点后短暂等待，确认仍在另一侧才切换。过渡期间主内容覆盖在左栏上方，只动画平移和透明度，避免逐帧调整列宽。窄屏样式和导航挂载位置随同一个布局状态切换，保持页面实例和侧栏列表。首次挂载和开启“减少动态效果”时直接应用目标布局。

`ui-shell` 统一绘制[内置导航图标](../plugins/ui-shell/client.modules/icons.js)。Agent、Apps 和默认市场的城市天气、RSS、GitHub 按注册插件名和页面 ID 共同识别。其他页面沿用插件提供的静态图标。切换页面或重复点击时，先取消上一次图标动画，再按系统的动态效果偏好播放。重复点击只重播图标动画，保留已挂载的页面。

每次启动由 `ui-shell` 根据窗口指定的页面和主机下发的偏好选择首页。`navOrder` 保存页面 ID 顺序，暂时卸载的插件保留原有位置，卸载当前页会回到工作流。页面通过 `navigate` 传递一次性的运行、事项或会话定位信息。插件通过 `registerSettings` 注册设置页。参见[全局设置](workbench.md#设置与全局外观)、[工作流列表操作](workbench.md#工作流列表操作)和[桌面窗口约定](extensions.md#桌面窗口)。

### 节日氛围

内置插件 `flowx-festivals` 的[主机模块](../packages/festivals/src/index.ts)以本地公历日期为基准，从后天向前查到前天，取首个匹配的节日。同日按固定公历日期、清明节气、除夕、农历月日的顺序匹配。`lunar-typescript` 离线计算农历和节气，跳过闰月中的重复节日。除夕用次日是否为正月初一判定。跨年时使用节日所属的实际日期，下一次刷新按主机本地午夜计算。

[页面插件](../plugins/flowx-festivals/client.js)在启动、跨日、重新可见或收到存储变动时读取[日历接口](api.md#节日氛围)和本插件页面分区的偏好。主机以源码或发行包入口判定开发模式。仅开发模式解释 `preview`。两种模式共用总开关 `enabled`。标题角标关闭本次氛围时写入 `dismissed.<id>`，桌面窗饰单独收起时写入 `hiddenDecoration.<id>`。两项都按节日对应的公历日期生效，非当期的开发预览记录 `preview`。恢复时分别删除对应记录。单独收起或恢复窗饰保留已挂载的场景及动画进度。插件通过 `festivals.current()` 和 `festivals/change` 公开当前可见的节日或空值，Agent 更新新聊天插图和输入提示，保留已有组件、焦点和草稿。

窗口可见且开屏结束后，页面申请播放节日动画。主机插件在内存中同步检查并记录已播放的节日日期，同一次运行中每个节日只允许一个窗口自动播放。主机重启后记录清空，氛围和窗饰的关闭偏好保留。开发版启动时恢复的预览使用独立的播放记录，手动预览和重播由当前窗口控制。每次播放三轮，结束后释放动画对象、粒子与播放监听器。

主机路由与发行包共用[图集清单](../packages/festivals/src/artwork.ts)。桌面服务按节日标识选择预定义透明视图并跟随主窗口，关闭动作交还所属工作台写入页面偏好。节日结束、关闭或热卸载时同步清理所有装饰。见[视觉与交互规范](workbench.md#节日氛围)。

## 独立 CLI 和 macOS 工作台

`pnpm build:cli` 用 [构建脚本](../scripts/build-cli.ts)生成可移动的 `dist/cli/`。各系统插件按清单加载，工作区包共享同一份运行时服务。包内包含 Node、JS 工作线程、插件检查子进程和工作台资源。构建不复制开发数据或插件目录中的私有 OAuth 凭据。

根目录的 [macOS 工程](../src-tauri/tauri.conf.json)独立管理应用生命周期。安装 Node.js 26 或更高版本、pnpm、Rust 和 Xcode 命令行工具，首次运行前执行 `pnpm install`。

- **开发** 在仓库根目录执行 `pnpm dev` 或 `pnpm tauri dev`。如果 PATH 中已有 Tauri CLI，也可直接运行 `tauri dev`。开发版使用本机 Node 执行 `packages/host/src/cli.ts`，读取根目录配置和插件源码，无需预先构建 CLI 或另起 Web 服务。终端会显示访问地址、配置文件和数据目录。默认与 `pnpm flowx` 共用仓库的 `data/`。客户端插件文件变更会热更新，修改主机 TS 或插件清单后需重新运行命令。
- **打包** `pnpm build:mac` 先运行 `pnpm build:cli`，再将完整分发目录打包进 `src-tauri/target/release/bundle/macos/Flowx.app`。本机构建使用临时签名，未公证。
- **正式发布** [普通 CI](../.github/workflows/ci.yml) 只做检查和测试。推送数字版本标签后，[发布流程](../.github/workflows/release.yml) 在同一台 Mac 上校验版本，独立构建 CLI 的 `tar.gz` 并解压运行测试，再打包带有更新公钥的应用。发布前，独立 CLI、DMG 和更新包均须通过[首次启动和 Jira 令牌绑定测试](release.md#ci-与交付)。三份产物随同一份 SHA-256 校验清单发布。RC 只写在发布标题和说明中，标签和更新清单沿用同一组数字版本号。

桌面端绑定 [ui-update](../src-tauri/plugins/ui-update)，向 `ui-shell` 的 `desktop-actions` 插槽和「设置 → 软件更新」注册界面。客户端内核在主机推送模块清单时保留桌面插件。浏览器和独立 CLI 不提供桌面更新入口。开发版及未启用签名更新的本地构建在首次打开设置项时读取公开清单，仅提供手动检查和下载页链接，原生端拒绝应用内下载和重启安装命令。

当前版本取自桌面进程的应用信息。原生端通过固定的 GitHub Latest 地址读取版本和日志，检查失败时保留上次成功结果并标明状态。页面以文本展示日志，只为标题、列表、粗体和行内代码添加格式，项目仓库和发布记录使用固定链接。发行版将同一份清单交给 Tauri 的 `restore_update` 判断版本和目标平台。最新发布信息与待安装包分开记录，后续检查不会把旧下载的版本或签名替换为新版本的元数据。

发行版工作台就绪后，[更新器](../src-tauri/src/update.rs)在后台检查一次，之后每 6 小时检查。自动和手动检查共用任务，每轮失败最多重试 3 次。窗口共享原生进程中的进度与已验证的更新包。页面只能请求检查、下载已公布的版本或重启，不能指定下载地址、签名或安装文件。原生进程依据 GitHub Release 正文、`latest.json` 和应用数据根目录的 `minimum-version` 判断强制更新，验证更新包签名和版本。普通更新等到用户重启或正常退出时安装，强制更新覆盖所有桌面工作台窗口，下载成功后自动安装并重启。详见[发布和更新](release.md)。

桌面端锁定应用数据目录后，以 `--managed` 启动或复用主机。正式版与独立 CLI 默认共用 `~/Library/Application Support/Flowx-App/data/`。新启动的托管主机仅监听 `127.0.0.1`，优先复用上次的端口。首次启动或端口已占用时由系统分配端口。应用等待子进程发出 `FLOWX_READY`，所有窗口共用该地址和同一份工作台。最先启动的入口负责主机生命周期。关闭复用该主机的窗口不会停止原主机。客户端可通过[窗口服务](extensions.md#桌面窗口)打开指定页面和调整窗口。

主窗口收到关闭请求时默认最小化，其他工作台窗口仍可独立关闭。Dock 和[菜单栏](../src-tauri/src/tray.rs)可恢复主窗口。右键菜单的「检查更新」打开软件更新设置并共用已有检查任务。「退出 Flowx」与系统退出共用待安装更新的处理逻辑。最小化保留托管主机和运行状态。

关闭工作台窗口或正常退出应用时，桌面端按窗口标识将非全屏窗口的位置和尺寸以逻辑像素保存到应用数据根目录的 `window-state.json`。下次创建同名窗口时，在首次显示前恢复。如果原屏幕已断开或标题栏无法拖动，窗口会在可用屏幕上居中。菜单栏面板、装饰窗口和隐藏登录窗口不参与保存。

[状态面板](../src-tauri/src/status.js)使用同源的 `/flowx/status` 空白文档和独立的透明窗口。macOS 按点击所在屏幕的缩放比例定位到图标下方，由系统提供背景模糊，网页绘制圆角、半透明色层和展开动画。失焦或按 Esc 收起。隐藏期间继续订阅 `/api/status/events`。运行时在恢复时建立未结束运行的状态索引，日志条件写成功后按尾事件更新计数。工作流总数在定义变化时刷新。macOS 菜单栏使用独立的[单色飞鸟模板](../src-tauri/icons/trayTemplate.png)，由系统按菜单栏外观着色，Dock 保留彩色应用图标。菜单栏平时仅显示图标，运行时显示执行数，断线显示离线。

点击面板的「已中断」时，桌面端恢复主窗口并通知工作台打开执行历史。工作台通过 `GET /api/runs?status=interrupted&page=1&pageSize=10` 跨工作流分页查询，选中记录后按运行 ID 读取固定版本的详情。面板仍只接收计数。工作流列表和编辑页顶栏使用 `overview` 中按工作流汇总的 `interrupted` 数量，点击提醒时限定查询的 `definitionId`。计数在分页前计算，与 `status` 和 `activeRuns` 分开，已有中断不会触发自动进入实时画布。

菜单栏和 Apps 详情按连接共享[订阅缓存](../packages/apps/src/subscription.ts)。主机按需调用 `Connector.aiSubscription(signal)`，从查询开始计时，同一绑定 30 秒内只发起一次，手动刷新、跨窗口读取和失败重试共用这个限制。可见的面板和详情按主机返回的 `X-Flowx-Next-Read` 安排下一次静默刷新。收起面板、离开详情或隐藏主窗口时各自清除定时器，再次显示时按缓存剩余时间恢复，已过期则立即刷新。并发请求共用任务，关闭某个视图不取消其他视图的查询。首次读取等待结果，过期后先返回上次快照，后台更新完成后替换。查询上限为 8 秒，失败保留上次成功结果并标记过期。断开、换绑、验证失败或卸载清除内存缓存并取消在途查询。

Codex 通过同一个进程读取订阅周期和每日用量。`POST /api/apps/:id/details` 返回本机应用的详情。`POST /api/apps/quotas` 并发汇总已连接的提供方，只返回方案、余额和额度周期。面板统一换算剩余比例，不接收邮箱、工作区、凭据或原始错误。

[桌面页面脚本](../src-tauri/src/desktop.js)将外部网页、邮件和电话链接交给[原生窗口命令](../src-tauri/src/main.rs)。原生端复核协议和来源后调用系统默认应用。同源链接和带有 `download` 属性的链接由页面处理。

## 部署与备份

默认监听 `127.0.0.1:8787`，页面和 API 无需登录。浏览器来源检查不能识别用户身份。Bash、JavaScript 和主机插件拥有宿主权限，工作流文件和运行历史也可能含敏感信息。仅允许可信用户访问。远程使用时在前面部署带身份验证的 HTTPS 反向代理，限制直连端口，并配置 `plugins.flowx-server.publicOrigin`。

备份时先停止主机，保存完整数据目录、配置和另行加载的插件。工作流导出包含画布和外部插件文件，不包含运行历史、主机配置或插件存储。设置绝对路径 `FLOWX_APP_DATA_DIR` 后，CLI 仅把 `dataDir` 改为相对此目录解析，其他路径仍按配置文件定位。

## 继续阅读

- 扩展系统时先读[内核与插件生命周期](kernel.md)和[插件开发与安装](extensions.md)。
- 排查运行问题时查[工作流执行与恢复](runtime.md)、[HTTP API](api.md)和[画板连线规则](canvas-connections.md)。
- 界面和业务插件分别见[工作台](workbench.md)、[应用连接](apps.md)和 [Agent](agent.md)。
