# 应用连接与工作流节点

[系统架构](architecture.md) · [Agent 对话](agent.md) · [插件开发](extensions.md) · [HTTP API](api.md)

## 连接账号

打开 **Apps**，在 **全部应用** 或对应分类中找到要连接的应用，也可以在右侧搜索名称、说明、分类和账户。扫码、令牌、网页授权或本机连接成功后会自动打开应用详情。首次连接多个站点时打开第一个站点。左侧分类下会出现应用或站点入口，断开后入口消失。点击左侧的 **已连接** 可管理现有连接。授权过期或验证失败时，左侧会显示 **需要处理**。

**断开连接会关闭关联画布的定时和消息触发**。Telegram、微信、TMM、Jira 和 TAPD 的所有节点都遵循此规则，包括本地项目和事项查询。确认弹窗列出直接使用该应用、画布自动触发开关已开启的工作流。每个工作流只列一次，同名时附上 ID。没有工作流会被停用时，弹窗省略这部分内容。如果确认前换绑了账号、重新连接或工作流名单发生变化，Apps 会保留当前连接并请你再次确认。

断开后，左侧工作流列表标出「编译错误」，节点卡片提示重新绑定。重新绑定后，相应警告会清除。工作流依赖多个 Apps 或插件时，只有全部恢复且没有编译错误，才会提醒手动开启。例如同一工作流依赖 Jira 和 TAPD，两者都断开后，只重新连接 Jira 不会提醒。再连接 TAPD 后，若检查通过，点击提醒中的名称可进入画布手动开启自动触发。关闭提醒后，左侧列表仍会标出「待手动开启」。可直接在列表中右键选择「开启」或「保持停用」，逐项清除标识。原本手动关闭的工作流只显示「已停用」。检测失败导致应用不可用时会暂停调度，恢复连接后可以继续。微信和 Telegram 正在自动重连时保留可用的绑定。已启动的任务不会因自动触发开关关闭而被取消。

**ChatGPT-Codex** 使用本机 Codex 的现有登录。点 **连接** 只检查登录状态和可用模型，不弹出授权页、不发送聊天消息，Flowx 不保存 Codex 登录凭据。可在 **管理** 中重新检测或断开。主动断开后，本机 Codex 仍保持登录，需点 **连接** 才能再次调用。若「Agent · 调用」节点使用默认的 Codex 或明确选了 Codex，对应的定时工作流会停用。重新连接后需手动开启。仅查询本地会话的节点不受影响。用变量选择 Agent 时，实际连接在运行时检查。

连接后，在 **Apps → AI 助手 → ChatGPT-Codex** 或应用列表的 **详情** 中查看当前账号、订阅方案和额度。进度条表示剩余额度，旁边显示已用比例和本地时间的重置日期。只展示 Codex 实际提供的周期，例如 5 小时或每周。下方列出可用重置次数、积分余额、最近一个有记录日期的 Token 用量，以及登录方式、Codex CLI 版本和运行 host 的机器上的可执行文件路径。

详情页下方的 **Codex 原生记忆** 可以分别配置 Personal Agent 和普通 Agent。个人会话默认开启，普通项目默认跟随本机 Codex，也可明确开启或关闭。变更在下一轮生效。Flowx 的 [Personal Agent 运行时 Wiki](agent.md#个人记忆与归档) 始终启用，可在 **设置 → Personal Agent** 中查看和编辑。

工作台的 **用量** 圆环在 **设置** 旁边。悬停查看剩余比例，点击查看套餐、限额和积分余额。菜单优先展示 Codex 提供的标题、行顺序和悬停说明。仅有每周限额时显示整环，同时有 5 小时和每周限额时分别显示在上弧和下弧。剩余不足 15% 的弧段变红。**管理用量** 直接打开 ChatGPT-Codex 详情。断开连接或使用 API Key 时隐藏入口。

订阅和用量属于整个账号。工作台的用量圆环与 Apps 详情共享一次查询，只在各自可见时刷新。Codex 根据已用比例每 5–30 秒更新，临近重置、收到额度变更或对话结束时可提前复查。重复打开或点击 **刷新** 会复用仍有效的结果。缓存过期时先显示上次结果，在后台更新。「更新于」表示实际取得数据的时间。未提供的数值不会按零处理。查看用量不会发起聊天。

**TAPD** 在 **Apps → 项目管理 → TAPD** 点 **连接**。绑定后打开账户，点 **同步项目** 获取参与的项目，再进入项目同步事项。

- **macOS 桌面版** 默认显示企业微信二维码。扫码并在手机上确认即可同步项目、查询缺陷、评论、指派和流转。无需填写访问令牌或配置 OAuth。二维码过期可以刷新，登录失效时点 **管理 → 重新绑定**。
- **个人令牌** 支持需求、任务和缺陷。独立 CLI 直接显示令牌表单，扫码窗口中也可点 **改用个人令牌**。点 **获取 TAPD 个人令牌**，粘贴到访问令牌栏后点 **验证并绑定**。
- 同一数据目录只保留一个绑定。桌面版和 CLI 共用主机时，以先启动的主机为准。独立 CLI 保留已有扫码绑定并提示暂不可用。要继续使用扫码，退出独立 CLI 后启动桌面版。若改绑令牌，验证成功后会替换扫码绑定并清空旧目录，需要重新同步项目。

**Jira** 在 **Apps → 项目管理 → Jira** 点 **连接**。

- 公开发行版默认显示令牌表单。填写可信的 HTTPS 站点地址，如 `https://team.atlassian.net`。Jira Cloud 用户填写账号邮箱和 [API Token](https://id.atlassian.com/manage-profile/security/api-tokens)。自建 Jira 使用个人访问令牌时，账号留空。点 **验证并绑定**，验证通过后连接会加密保存在本机。
- 主机已配置匹配的 OAuth 应用凭据时，桌面版会自动用系统默认浏览器打开 Jira 授权页。网页版点 **前往授权** 后在新标签页打开。登录并确认后，Apps 自动刷新连接状态。等待期间可点 **取消授权**。

连接后，在 **Apps → 项目管理** 下点击 **Jira - 站点名 · 用户名** 或 **TAPD - 账户名**，选择项目即可浏览事项。两端都显示编号、标题、类型、状态、处理人和更新时间。TAPD 使用个人令牌时将需求、任务和缺陷合并展示，保留项目自定义状态。有单项权限限制时会单独提示。Jira 站点缺少写入权限时需要重新授权。

- 列表只读本机 SQLite。首次使用时点击 **同步项目**，进入项目后点击 **增量同步**。首次同步会拉取全部事项，后续按修改时间更新。需要清理已删除、移出项目的记录时，点击 **完整同步**。Apps 不会定时或在打开页面时自动核对。
- 每页 30 条，支持类型筛选和跨页搜索。连接仍有效时，网络异常也可浏览已有摘要。打开详情会在线读取最新内容并更新摘要。Jira 支持输入完整事项键直达详情。
- 项目名、事项标题、状态和处理人等列表字段以明文保存在本机 `flowx.db`。列表缓存不保存事项描述或令牌。断开连接或成功替换授权会清空对应缓存。

## GitHub

在 **Apps → 开发工具 → GitHub** 点击 **连接**，也可从[插件投稿](extensions.md#向默认市场投稿)直接连接。Flowx 会自动打开 [GitHub 设备授权页](https://github.com/login/device)。点击一次性代码或 **复制代码**，在 GitHub 页面粘贴代码，核对应用名 **Flowx Marketplace** 和账号后授权。不要使用他人发送的代码。Flowx 会自动检测结果，过期或取消后可以重新连接。

内置 `flowx-app-github` 固定申请 [`public_repo`](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)，允许读写账号有权限的公开仓库，范围涵盖默认市场以外的公开仓库。Flowx 提交前会单独展示公开内容并要求确认。只让可信人员访问工作台。同一主机共用一个连接，令牌由 Apps 加密保存并自动续期。**断开连接** 删除本机凭据，彻底撤销请到 [GitHub 已授权的应用](https://github.com/settings/applications) 操作。

启用插件白名单时，连接需要 `flowx-server`、`flowx-apps`、`flowx-app-github`，投稿还需要 `flowx-marketplace` 和插件管理。内置应用使用 [OAuth Device Flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow)，发行包只包含公开 Client ID。应用图标使用随包分发的 [GitHub 官网 SVG](https://github.githubassets.com/favicons/favicon.svg)。

## Telegram

1. 在 **插件 → 插件市场** 安装 [Telegram](https://github.com/wwog/flowx-marketplace/tree/main/flowx-telegram)，安装后立即出现在 **Apps → 即时通讯**。启用插件白名单时加入 `flowx-telegram`、Apps、服务器和工作流基础插件。收取附件需要 `flowx-blobs`，连接 Codex 需要 `flowx-agent` 和 `flowx-agent-codex`。
2. 在 [@BotFather](https://t.me/BotFather) 发送 `/newbot`，创建专用机器人。在 Apps 中点击 **Telegram → 连接**，粘贴 Bot Token 并验证。令牌由 Apps 加密保存在本机。不要把令牌填入工作流。每个数据目录连接一个机器人。
3. 验证成功后详情页会自动生成私聊绑定链接。用本人账号点 **打开 Telegram → Start**。也可复制页面中的完整 `/start` 指令，私发给机器人。链接在 5 分钟内有效，重新生成会让旧链接失效。持有链接的人可以绑定账号，请勿转发。核对页面显示的用户和 ID。
4. 如需群组，将机器人加入群组，用本人账号发送页面提示的 `/flowx@机器人名`，回到 Apps 核对群名和 ID 并点击 **授权**。默认只接收绑定本人发来的消息和按钮选择。群内其他成员能看到机器人发到群里的内容。开启群隐私模式时建议用明确发给机器人的命令或回复。

主机需要能访问 `api.telegram.org`，浏览器可以关闭。插件通过 [Bot API 长轮询](https://core.telegram.org/bots/api#getupdates) 接收新消息，无需公网回调地址。请勿与其他轮询程序共用机器人。已设置 Webhook 时绑定会被拒绝，插件不会移除它。Telegram 将未消费的更新最多保留 24 小时。插件不登录个人账号或导入聊天历史。

### 在工作流中使用

在画布搜索 Telegram。所有聊天 ID 均为字符串，留空指本人私聊，群组填写 Apps 显示的负数 ID。收取和触发输出 `chatId`、`userId`、`messageId`、`messageType`、`text`，以及 `attachmentId`、`filename`、`mime`、`size` 和 `attachmentError`。正文、文件名等会进入运行记录。仅把可信数据传给有本机权限的节点。

| 类型 | 用法 |
| --- | --- |
| `trigger.telegram` | 输入消息前缀和类型，连到首步骤，保存后手动开启自动触发。例如前缀填 `/report`，连接发送节点，文字填 `收到 {{input.text}}`。同一条消息在每个匹配的工作流中最多启动一次。运行记录暂时写入失败时按原目标重试 |
| `telegram.receive` | 等待本步骤开始后收到的匹配消息。可按类型及包含文字筛选，最早的匹配等待独占消息 |
| `telegram.send` | 发送文字、JPEG/PNG 图片或文件。可使用主机绝对路径或本机附件 ID。图片和文件限 8 MB，说明最多 1024 字符。长文字每 4096 字符分段，返回首条 `messageId` 和全部 `messageIds` |
| `telegram.edit`、`telegram.delete` | 填聊天 ID 和消息 ID，修改机器人发出的文字或删除消息。删除受机器人权限和 Telegram 时限限制 |
| `telegram.confirm` | 发出问题，等待本人点击确认或拒绝。在下一步用 `{{prev.approved}}` 取得布尔值。取消运行会让按钮失效 |

Telegram 插件 1.5.0 起与微信使用相同的[私聊审批规则](agent.md#私聊审批与提问)。有待审批请求时，本人直接发送的完整口令优先交给当前请求，收取节点和消息触发器不会截走口令。即使触发器未设置前缀，审批也不会再次启动工作流。转发、附件说明和群消息不能批准 Agent 请求。

Telegram 插件 1.6.0 配合支持连接诊断的主机使用。网络临时中断或「重新检测」暂时失败时，收信会自动重试，进行中的任务和审批继续保留。机器人改名后可用「重新检测」更新名称，同一机器人无需重新配对。只有两次检测都收到明确的认证拒绝或机器人身份变化时，才会暂停使用原授权。

首次收信故障会尝试向已绑定的本人私聊发送一次提醒。断网或限流时提醒可能延迟。回复或故障提醒未确认送达时，恢复收信后会提示核对会话，不自动重发原文。最近 20 条脱敏故障可在[连接诊断接口](api.md#apps-与应用插件)查看。

### 与 Codex 对话

用本人账号完成私聊绑定后，点击 **打开会话**，或在 Agent 侧栏进入 [Personal Agent](agent.md#personal-agent)。如果未启用 Codex 或默认项目不可用，仍可使用工作流。恢复后重新打开详情页即可自动连接。未被等待或触发器接收的本人私聊文字和图片交给 Codex。群消息和普通文件不会交给模型。1.4.0 版起，可在个人会话实时查看[私聊中的工作流收发记录](agent.md#工作流消息)，点击来源可查看对应运行。新会话默认「帮我批准」，可在[权限菜单](agent.md#通讯会话权限)切换模式。Telegram、微信和电脑共用一份个人记忆。Telegram 发起的任务会将[长任务进度](agent.md#私聊进度提醒)和最终回复发到本人私聊，也可从 Agent 直发文字。从插件 1.3.0 版起，可直接在[本人私聊审批和回答问题](agent.md#私聊审批与提问)。请留意回复可能包含项目内容。

重启后沿用原会话、接收进度和等待。已绑定 Personal Agent 时，Agent 暂时无法接收的私聊保留在本机，恢复后按消息顺序投递。已登记的轮次不会自动重发。断开后，个人会话仍可在电脑使用。断开或重新绑定机器人会清除本机配对、群组和接收进度，新绑定无法处理旧等待，可在执行历史中取消旧任务。发送结果不明时先核对聊天记录，再决定是否人工重试。

## 微信 ClawBot

1. 在 **Apps → AI 助手 → ChatGPT-Codex** 检测本机登录，确认默认 Flowx 项目可用。
2. 打开 **Apps → 即时通讯 → 微信 → 连接**，使用默认项目，再用本人微信扫码并确认。若手机显示数字验证码，在弹窗中输入。只在本人可控的设备上操作，勿转发二维码。
3. 绑定后，点左侧 **即时通讯** 下的 **微信 - ClawBot · 项目名**，可以查看项目目录、管理连接或点 **打开会话**。应用列表和 Agent 侧栏的 **Personal Agent** 也可以打开同一个会话。
4. 先在手机微信里给 ClawBot 发文字或图片。Flowx 从这条私聊获取回复凭据，随后可直发微信或按设置同步本地回复。之前的本地回复不会补发。收发时主机需要在线，浏览器可以关闭。

微信与 Telegram 接入同一个 [Personal Agent](agent.md#personal-agent)，共用默认 Flowx 项目、专用 Codex 进程和[个人记忆](agent.md#个人记忆与归档)。请只绑定本人控制的账号。新会话默认「帮我批准」，可在 Agent 中[调整权限和批准市场安装](agent.md#通讯会话权限)。

Personal Agent 实时显示[工作流在微信收发的消息](agent.md#工作流消息)，点击工作流名称可查看对应运行。微信发起任务的[长任务进度](agent.md#私聊进度提醒)和最终文字回复会发到微信。点击 **直发微信** 可将输入框的文字直接发到手机，跳过模型。进度优先显示 Agent 的中途说明，工具原始输出留在本机。审批提示可能包含命令、目录和权限范围。可在[本人私聊审批和回答问题](agent.md#私聊审批与提问)，私密输入只在 Flowx 处理。回复可能包含项目内容，请留意所选目录和发送的资料。

断开、换绑或登录失效后，个人会话和历史仍保留，旧绑定停止收发。

**微信发图** 支持 PNG、JPEG、WebP 和 GIF。每条消息最多 6 张，单张不超过 8 MB，合计不超过 16 MB。仅发图片时，Agent 会结合对话简要说明图片内容。同一条消息里的文字和图片一起交给当前模型。图片保存在本机对话记录中，下一轮  Flowx 只带入近期文本。若图片读取失败，请按提示重发。模型不支持图片时，请在个人会话里选用支持图片的模型并发送一条消息保存选择。**直发微信** 和 Agent 回传到微信的内容仍限文字。

每个数据目录只连接一个微信账号。仅处理扫码账号与 ClawBot 的私聊文字和图片，忽略群聊、其他发送人、语音、视频和文件。Flowx 直接使用腾讯公布的 [微信 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)，无需另启 OpenClaw Gateway，也不会导入其他实例的聊天历史。使用插件白名单时启用 `flowx-server`、`flowx-apps`、`flowx-agent`、`flowx-agent-codex` 和 `flowx-app-weixin`。

在 **管理** 中可重新检测、重新授权或断开连接。网络中断、超时或微信服务暂不可用时，Flowx 保留绑定、进行中的 Agent 任务、审批和工作流等待。收信会从上次进度自动重试，间隔从 1 秒逐步增加到 30 秒。重连期间可在应用列表查看原因，临时检测失败也无需扫码。微信报告登录失效时会再验证一次，只有两次都确认失效才暂停收发。原绑定仍保留，可先重新检测。重新扫码成功后沿用个人会话，旧的工作流等待不会转移给新绑定。断开连接会移除本地授权、收取游标和回复令牌。若提示发送结果无法确认，先检查手机上的会话，再决定是否直发，避免重复。

有回复凭据时，Flowx 在首次收信失败时立即尝试通知绑定的微信本人。同一次故障不会反复提醒。智能体执行失败时也会向发起私聊发送简短提示。若微信消息或故障提醒未确认送达，收信恢复后会尝试提醒你核对结果，避免重复执行。断网或授权失效期间手机可能收不到通知。换绑后不会把旧提醒发给新账号。

### 微信工作流节点

微信连接有效时，在画布的节点列表里搜索「微信」。断开或登录失效后，两个节点会从列表移除，已有画布和运行记录保留。启用工作流运行时后，`flowx-app-weixin` 会一并注册收发节点。收取图片还需 `flowx-blobs`。

- **微信 · 发送消息**（`weixin.send`）直接发到扫码账号和 ClawBot 的私聊。先从手机发一条消息取得回复凭据。选择「文字」可填写模板，长消息每 2,000 个字符分段。选择「图片」可填写主机上的绝对路径或图片附件 ID，支持 PNG、JPEG、WebP 和 GIF，单张最多 8 MB。接口接受全部分段后继续，输出本地会话 `chatId`、首条消息的客户端 `messageId` 和发送时间 `sentAt`。回执不代表手机已读。
- **微信 · 收取消息**（`weixin.receive`）等待步骤开始后的下一条匹配私聊。可选全部、文字或图片。「包含文字」区分大小写，匹配正文或随图文字。图文消息归为图片。输出 `text`、`messageType`、`chatId`、`messageId`、`images` 和 `imageError`。每张图片包含附件 ID、字节数和 MIME 类型。图片读取失败时检查 `imageError`，成功时可用 `{{prev.images.0.id}}` 引用第一张图片。

微信当前有 Agent 审批提示时，单独发送的「允许此次」「拒绝此次」「允许此次对话」「帮我审批」优先交给该请求。其他消息仍由最早匹配的收取节点接收。工作流中的 Agent 可在[节点权限设置](agent.md#在工作流里调用-agent)选用本人私聊审批。

例如先发送「请回复 报表确认」，再接一个收取节点，将「包含文字」设为「报表确认」。流程进入等待后，在手机上直接回复即可。下游可读 `{{prev.text}}`。微信节点不提供卡片、按钮、群聊或引用回执匹配。

多个等待条件同时满足时，只有最早开始等待的运行收到这条消息。匹配的内容进入运行历史，图片存入本机附件库，Agent 不会再回复。其他私聊仍由 Agent 处理。重启会恢复同一绑定的等待。重新扫码后，原等待不会接收新绑定的消息，可以取消旧运行。

## TMM 消息与回复

在 Apple 芯片的 Mac 上，从 **插件 → 插件市场** 安装 **TMM**（`flowx-tmm`）。账号连接、会话选择器和三个工作流节点随插件一起启用。启用插件白名单时加入 `flowx-apps`、`flowx-tmm`，并保留工作流和 HTTP 基础插件。

在 **Apps → 即时通讯 → TMM** 点 **连接**，选择生产或开发环境，用 TMM 手机端扫码确认。首次使用市场版需要重新扫码。**管理** 中可重新检测、重新扫码或断开。

连接后，点击左栏 **即时通讯 → TMM - 昵称**，可以查看登录用户、环境、本机群聊和单聊数量。**数据目录** 显示运行主机上 TMM 的数据根目录，点 **复制** 可复制完整路径。点 **刷新** 重新检测连接并更新昵称和会话数量。昵称暂时无法获取时，入口会显示「TMM - 昵称暂不可用」。

在工作流节点中点击 **会话**，按群名或联系人姓名搜索并选择。列表按最近会话排序，区分群聊与单聊。首次连接后可能需要等几秒再点 **刷新列表**。暂时缺少名称的会话会被隐藏，无需手填 ID。

- **TMM · 发送消息**（`tmm.send`）可以发文本、图片或 @ 成员。文本中的 HTML 按原文发送。图片使用运行主机上的 PNG 或 JPEG 绝对路径。@ 成员时从列表选择成员，正文可留空。
- **TMM · 发送卡片**（`tmm.card`）使用 22 型自定义消息。设置标题、主题和 HTML 正文，如 `<p>请确认 <strong>{{input.name}}</strong></p>`。支持段落、列表、表格和 HTTPS 链接等。正文中的变量按文本转义。可添加最多四个操作按钮，填写按钮文字即可。按钮有效期为 24 小时。
- **TMM · 收取消息**（`tmm.receive`）负责等待。两个发送节点在收到发送成功回执后都会继续。要等回复，在收取节点的 **关联发送** 中选上游消息或卡片。普通消息和无按钮卡片等待引用回复。带按钮的卡片可选「任意按钮」或某个按钮，如「通过」。选定「通过」后，其他点击不会唤醒流程。选择「任意按钮」时，下游可按 `{{prev.label}}` 的按钮文字分支。

收取节点也能独立使用。条件全空时，任意会话中下一条收到的新消息都会匹配。可按名称选择会话和发送人，也可填写「包含文字」（`filter`，区分大小写的子串），多个条件须同时满足。关联发送时自动使用原会话，仍可筛选发送人和正文或按钮文字。输出含 `label`、`action`、`text`、`sender`、`chatId`、`messageId` 和消息类型 `type`。等待会在重启后恢复，未匹配时可取消运行。卡片过期不会自动通过。匹配的消息内容会进入运行历史。

**原生模块** 随 [TMM 市场插件](https://github.com/wwog/flowx-marketplace/tree/main/flowx-tmm)提供。首次扫码或恢复会话时，插件在本次运行的版本快照中解压并加载签名模块，随后移除临时文件。无需另装 SDK 或配置路径。SDK 在 `<dataDir>/tmm` 保存登录和消息缓存，请保护该目录。断开连接会关闭 SDK 并删除 Apps 绑定，保留 SDK 缓存。

## Jira 和 TAPD 的同步与本地查询

Apps 管理连接和授权。项目浏览由 `ui-projects` 提供，`flowx-app-jira` 和 `flowx-app-tapd` 分别注册自己的连接和节点。直接在节点列表搜索对应平台，无需再次选择应用。单站点 Jira 可省略站点，TAPD 无站点字段。同步事项和本地查询使用本地项目选项，也可传入变量。

| Jira | TAPD | 用法 |
| --- | --- | --- |
| `jira.syncProjects` | `tapd.syncProjects` | 同步项目清单，清理不再可见的项目及其本地事项 |
| `jira.syncIssues` | `tapd.syncIssues` | 按项目增量同步事项，勾选 `full` 执行完整核对 |
| `jira.projects` | `tapd.projects` | 按关键词查询本地项目，返回 `items`，项目键为 `key` |
| `jira.issues` | `tapd.issues` | 按项目、关键词和类型查询本地事项，返回 `items` |

同步节点等待完成后返回总数 `total`、同步时间 `syncedAt` 和警告 `warnings`。所有类别都失败时节点报错。查询节点每次默认返回 30 条，最多 100 条。`hasMore` 为真时，把 `next` 传入下一次查询的 `offset`。

例如把「同步项目 → 查询本地项目 → 数组迭代 → 同步事项」接起来。迭代输入选查询节点的 `items`，循环体内的项目用 `{{loop.item.key}}`，将同步事项节点连回迭代节点。需要周期执行时再添加定时触发器。Jira 写入后需要更新列表时，可接一个同步事项节点。

启用 Agent 后，在项目的事项列表点 **Agent** 可以查看关联的工作流任务，打开执行历史、恢复原会话或对已合并的修复发起撤回。工作流需要将 `tapd.get` 或 `jira.get` 的完整输出传给 Agent 节点的「关联事项」。详见[任务队列与事项关联](agent.md#任务队列与事项关联)。

## TAPD 工作流节点

启用 `flowx-apps` 和 `flowx-app-tapd`。以下节点在线访问 TAPD。选择项目和事项类别后可直接选择事项，也可以从前序列表传入 `kind`（需求 `story`、任务 `task`、缺陷 `bug`）和 `id`（传给 `issue`）。扫码绑定只提供缺陷，写入受当前账户的项目权限和工作流限制。个人令牌按已授予权限读写，OAuth 仅支持读取。

| 节点 | 输入与用途 |
| --- | --- |
| `tapd.list` | 按项目和类别分页读取，传入上一页的 `next` 作为 `cursor` |
| `tapd.get` | 读取详情、处理人和候选目标状态 `transitions`。工作流配置无法读取时返回 `warnings` |
| `tapd.transition` | 选择目标状态，或传入标识、唯一名称。执行时重新检查，权限和必填字段由 TAPD 校验 |
| `tapd.comment` | 以绑定账户的昵称提交评论正文 `body` |
| `tapd.assign` | 选择一位项目成员或传入昵称 `assignee`，替换原有处理人 |

查询缺陷时，`tapd.list` 和 `tapd.get` 会按 TAPD 实际返回的内容提供修复人列表 `fixers`、解决时间原值 `resolvedAt` 和解决方式 `resolution`。`fixerMatchesAccount` 仅表示修复人中有与连接显示名完全相同的名字。别名、同名和共享账号需要另行核实。缺字段时可查详情，完整流转历史需要额外数据。统计实际修复量时要排除重复、无效等解决方式，并检查来源时区和分页。

若 TAPD 要求填写额外的流转字段，请在 TAPD 完成该次流转。写入中断时请先核实结果，避免重复操作。

## Jira 工作流节点

启用 `flowx-apps` 和 `flowx-app-jira` 后，在工作流的节点列表搜索 Jira。节点沿用 Apps 连接。点「选择」依次选择站点、项目和事项，可按名称搜索和加载更多事项。流转节点显示当前事项允许的目标状态与动作，指派节点可按姓名搜索处理人。选项显示名称，工作流保存对应的键或 ID。更改上级选择会清除依赖它的固定值，保留变量。只有一个站点时 `site` 可留空，直接传事项键时也可以省略项目。指定项目后，运行时会校验事项归属。

每个字段都可以直接输入或点「添加变量」。如果站点、项目或事项要到运行时才能确定，后续依赖它的选项无法在编辑时查询，可直接传变量或固定值。Cloud 和 Data Center 都以当前授权用户在项目中的实际权限为限。

| 节点 | 输入与用途 |
|---|---|
| `jira.list` | 输入项目键 `project`，按更新时间倒序返回 `items`。把 `next` 传入下一次的 `cursor` 继续翻页 |
| `jira.get` | 输入事项键 `issue`，如 `APP-123`，读取标题、描述、状态、处理人 ID 和可用流转 `transitions` |
| `jira.transition` | 输入 `issue` 和 `transition`，可填流转 ID、流转名称或唯一的目标状态。重名时用流转 ID |
| `jira.comment` | 输入 `issue` 和评论正文 `body`，按项目默认可见范围发布 |
| `jira.assign` | 输入 `issue` 和 `assignee`，Cloud 使用 accountId，Data Center 使用用户名 |

若读取事项的节点 ID 为 `task`，后续节点可以将 `issue` 设为 `{{task.id}}`，在条件节点用 `{{task.status}}` 判断当前状态后再流转。写操作会立即修改 Jira。若运行中断或请求超时，请先在 Jira 核实结果，避免重复评论。工作流输入和输出会进入本机运行记录。

## 管理连接

每个数据目录为每个应用保留一份绑定。Jira 按需刷新授权，TAPD 扫码会话或个人令牌失效后点 **管理 → 重新绑定**。授权失败或取消会保留原绑定。网页或设备授权期间，页面关闭授权弹窗或轮询出错时会尝试撤销待处理的票据。若主机断网，请在重试前核对连接状态。**断开连接** 删除本地用户授权并保留插件分发的应用凭据，若要撤销平台授权请前往服务商的账户设置。

已有绑定仍可使用，验证成功后才会替换。`plugins.flowx-app-jira.allowToken` 默认为未设置，此时仅在未指定 `baseUrl` 且缺少匹配的 OAuth 应用凭据时提供令牌表单。设为 `true` 可始终提供令牌绑定和重新检测，设为 `false` 则仅允许网页授权。TAPD 设置 `"allowToken": true` 后额外显示 API 用户名输入框，设为 `false` 时关闭令牌表单并启用 OAuth 配置，桌面扫码仍可用。

请妥善保管 SQLite 数据库和 `<dataDir>/apps.key`，恢复备份需要两者。只允许可信用户使用 host，工作流中的 Bash 和 JavaScript 可访问宿主环境变量和文件。

## 私有发行包中的 OAuth 应用

TAPD 扫码和个人令牌连接可跳过此节。有用户态 OAuth 接入权限时，设置 `plugins.flowx-app-tapd.allowOAuth` 为 `true` 可额外启用网页授权。

`flowx-apps` 负责分发应用凭据。发布方在平台登记应用、完整回调地址和下表权限，将签发的凭据交给私有发布流水线。以下步骤只在发布时执行。

1. 流水线从密钥存储读取 `FLOWX_APPS_OAUTH_CLIENTS`，内容是 JSON 数组。每条记录包含 `plugin`（例如 `flowx-app-tapd` 或 `flowx-app-jira`）、`id`（`tapd` 或 `jira`）、`clientId` 和 `clientSecret`。自建 Jira 还要提供与 `baseUrl` 一致且末尾不带斜杠的 `issuer`。
2. 在干净的发布目录执行 `pnpm bundle:apps`。用生成的 `dist/plugins/flowx-apps` 替换发行版中的 `plugins/flowx-apps`，再按正常流程安装工作区依赖。使用插件白名单时加入 `flowx-apps` 和需要的连接插件，页面依赖 `ui-shell`。

**只向可信的自托管环境分发**。插件目录中的 `oauth-clients.json` 仅供 host 读取，持有发行包或能读取主机文件的人可以取得应用密钥。不要提交到 Git 或公开发布。源码仓库不含真实密钥。测试或隔离部署可以设置 `plugins.flowx-apps.useBundledClients` 为 `false`，跳过读取发行包内的凭据。插件没有匹配凭据时会检查下表的 host 环境变量。若只允许 OAuth 且两处都没有匹配的凭据，页面显示「暂不可用」。

| 连接插件 | 兼容的 host 环境变量 | 默认本机回调地址 | 权限 |
|---|---|---|---|
| [flowx-app-tapd](https://open.tapd.cn/document/api-doc/API文档/授权凭证/用户态.html) | `FLOWX_TAPD_CLIENT_ID`、`FLOWX_TAPD_CLIENT_SECRET` | `http://127.0.0.1:18781/api/apps/tapd/callback` | `story#read bug#read` |
| [flowx-app-jira](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) | `FLOWX_JIRA_CLIENT_ID`、`FLOWX_JIRA_CLIENT_SECRET` | `http://127.0.0.1:18782/api/apps/jira/callback` | Cloud 使用 `read:jira-work read:jira-user write:jira-work offline_access`，Data Center 使用 `WRITE` |

在 [Atlassian 控制台](https://developer.atlassian.com/console/myapps/) 注册 Jira Cloud 的 OAuth 2.0 集成时，选 Account-level 可访问用户已授权的多个站点，选 Resource-level 可限制到用户选择的站点。添加 Jira API 的 `read:jira-work`、`read:jira-user` 和 `write:jira-work` 权限，插件在授权链接中附加 `offline_access` 以刷新授权。未开启分享的应用仅限应用所有者和贡献者安装。其他用户使用前需由发布方在 Distribution 填写发布信息并启用分享。

本机开发可将上述 JSON 数组直接保存到 `plugins/flowx-apps/oauth-clients.json`，仅允许当前用户读写，并重启 host 使其生效。此文件已加入 Git 忽略列表。

**本机运行** 时浏览器和 host 在同一台电脑上。请使用启动时打印的地址，保持主机名一致。两个插件的回调端口独立于主界面端口，仅在授权期间监听本机。端口被占用时可在 `flowx.config.json` 的 `plugins.flowx-app-tapd.callbackPort` 或 `plugins.flowx-app-jira.callbackPort` 中改为其他固定端口，同时更新服务商登记的地址。

**内网部署** 时，如果浏览器和 host 不在同一台机器，或服务商要求 HTTPS，请通过带访问控制的 HTTPS 反向代理访问 flowx，并将 `plugins.flowx-apps.publicOrigin` 设为浏览器访问的源。此时回调使用这个源和原路径，不另开回调端口。例如以下配置对应 `https://flowx.example.org/api/apps/jira/callback`。

```json
{
  "plugins": {
    "flowx-apps": { "publicOrigin": "https://flowx.example.org" },
    "flowx-app-jira": { "baseUrl": "https://jira.example.org/jira" }
  }
}
```

**自建 Jira** 请填写可信的 `baseUrl`，在 [Jira Data Center](https://confluence.atlassian.com/adminjiraserver101/jira-oauth-2-0-provider-api-1455427907.html) 创建入站 OAuth 应用。生产环境使用 HTTPS 回调。省略 `baseUrl` 时连接 Jira Cloud。切换 Jira 实例后需要重新授权。

## 连接插件的架构

`GET /api/apps` 每个应用的 `plugin` 字段标识注册连接的插件。工作台按该字段选择[应用的双语词典](i18n.md#节点触发器和应用)，分类筛选仍使用原始分类值。已挂载的详情视图可以实现 `translate(app)` 就地更新提示和字段名称。

`flowx-apps` 是独立的 host + client 插件。host 注入 `server`，提供 `ctx.apps` 和应用 API。浏览器入口通过 `shell.registerPage` 添加「应用」导航，左栏使用 `GET /api/apps` 元数据显示全部应用、已连接和各分类的数量，右侧搜索当前范围内的应用。尚未连接的应用计入全部应用及所属分类。存在过期、未通过检测或读取失败的连接时，左栏显示「需要处理」及其数量。应用名、图标、权限范围和服务商协议归各连接插件所有。

新增连接插件需要同时注册连接器和分类视图。

1. host 插件注入 `apps`，在 `apply` 中调用 `ctx.apps.register(connector)`。按 [Connector 接口](../packages/apps/src/index.ts) 提供唯一 ID、展示信息、非空分类 `category`、视图名 `view` 和连接方式。视图名以小写字母开头，可含小写字母、数字、下划线和连字符。本机工具声明 `local` 检测函数，远端应用可同时声明 `qr`、`token` 和 `oauth`。有扫码入口时优先显示二维码，其他方式可在弹窗中切换。
2. 在 `plugin.json` 声明客户端入口，或启用提供共享视图的插件。客户端用 `ctx.provide('apps.view.<view>', render)` 注册渲染函数，返回 `{ node, dispose }`。Apps 负责挂载和移除 `node`。本机应用的详情若已显示连接状态，可以同时返回 `showsConnectionStatus: true`。连接或重新检测成功且对应详情正在展示时，Apps 省略顶部的重复成功文案，保留错误和断开通知。插件在 `dispose()` 中清理定时器、事件监听和在途请求。没有这些资源时可返回空的 `dispose()`。例如[微信视图](../plugins/flowx-app-weixin/client.js)用 `app` 读取项目，用 `openChat` 和 `manage` 打开会话或管理连接。缺少渲染函数时，Apps 提示缺失的服务并暂停提供绑定入口，已保存的连接仍可管理和断开。
3. 已连接的本机应用以应用名显示。远端应用可用 `workspaces(grant)` 返回站点列表，Apps 为每个站点创建一个入口并把对应的 `space` 交给渲染函数。没有站点时，Apps 使用连接的展示名称创建一个账号入口。

省略 `icon` 时，Flowx 会显示默认图标。要使用自定义图标，请将 PNG 或 SVG 随连接插件一起打包，用 `icon: new URL('./icon.png', import.meta.url)` 指向本地文件。列表、侧栏和详情页共用该图标。Jira 取自 [Atlassian 官网](https://www.atlassian.com/software/jira)的矢量标志，TAPD 使用[官网彩色标志](https://www.tapd.cn/img/new_home/tapd-logo.svg)，TMM、微信和 ChatGPT 使用各自 macOS 应用包里的图标。

Apps 负责绑定、检测、刷新和解绑。注册跟随调用方 fiber，卸载时移除列表项，保留已有绑定。凭据被替换或移除时，在同一个事务内调用插件的 `onReset` 清理绑定相关数据。

Jira 和 TAPD 额外注入 `server`，分别用 [registerProjects](../packages/projects/src/index.ts) 注册自己的 `projects:<id>` 服务和具体 HTTP 路由。它们共用目录实现、SQLite 表结构及 `ui-projects` 浏览视图。普通连接插件无需依赖项目库、提供事项接口或注册工作流节点。主机提供 `nodes` 时，两个产品插件各自注册同步、本地查询和在线操作节点。

### 项目目录与在线查询

**站点与项目浏览** 由连接插件的 `workspaces(grant)` 和 `ProjectConnector.issues` 提供。Apps 在分类下为每个已连接站点渲染一行，站点 ID 与应用 ID 共同识别该入口。Jira 通过 accessible-resources 读取站点名，通过该站点的 myself 接口获取显示名。浏览器仅拿到站点和账户展示信息，未取得新权限的旧连接可继续浏览并提示重新授权。

- 节点输入 schema 用 `appOptions` 声明连接插件、依赖字段和远端搜索能力。工作台按需请求 `POST /api/apps/:id/options`，由对应的连接插件检查授权并调用 `ProjectConnector.options`。连接插件返回 `{ items: [{ value, label, description? }], next? }`。Jira 按站点列出项目，按项目分页读取事项，核实事项后查询流转和可指派用户。切换上级字段会丢弃旧请求结果，清除依赖的静态选项，保留变量。执行值存入 config，显示名称存入节点的 `fieldLabels`，后者不参与模板解析和节点调用。
- 浏览器经 `POST /api/apps/:id/catalog` 从本机读取项目或事项，`mode` 支持 `local`（默认，仅查询）、`sync`（主动同步）和 `full`（完整核对）。请求返回分页摘要、筛选后的总数、类型、同步时间、进行中标志和分项警告。搜索、筛选和翻页都在 SQLite 执行。打开页面、翻页和搜索不触发同步。只有同步进行中才轮询本地进度，结束后停止。同一连接、站点、项目的并发同步共享任务，增量同步期间请求完整同步会提示稍后重试。
- `/api/apps/:id/projects`、`/issues` 和 `/issue` 仍可在线查询。各端点校验来源和 `X-Flowx-Apps`。host 核对站点、项目和事项的归属，异步读取后再次检查连接。查看详情时刷新已有摘要。Agent 引用和 Jira 工作流仍走实时接口，流转前核实可用动作。写入操作不隐式触发列表同步。

**项目和事项归一化** 由连接插件实现。项目目录按 `ProjectConnector.streams` 分别调用 `issues`，没有声明时按单一来源同步。各来源须按最后修改时间降序分页。保留各项目的状态名称，工作流按源系统的规则判断合法流转。

| 展示字段 | Jira | TAPD |
| --- | --- | --- |
| 站点和项目 | 授权站点、项目键和名称 | 扫码读取当前用户的项目列表，个人令牌用当前昵称查询[参与项目](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/user_participant_projects.html)，OAuth 限授权工作区 |
| 编号和类型 | 事项键、issuetype.name | [需求](https://open.tapd.cn/document/api-doc/API文档/api_reference/story/get_stories.html)、[任务](https://open.tapd.cn/document/api-doc/API文档/api_reference/task/get_tasks.html)、[缺陷](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/get_bugs.html) 分别用 story、task、bug 和原始 ID 区分 |
| 标题和处理人 | summary、assignee.displayName | 需求和任务用 name、owner，缺陷用 title、current_owner |
| 状态 | status.name | 需求和缺陷按[工作流映射](https://open.tapd.cn/document/api-doc/API文档/api_reference/workflow/get_workflow_status_map.html)解析，任务按内置状态解析，未知值保留原文 |
| 最后修改 | updated | modified |

### 缓存与增量同步

**本地同步** 使用同一数据目录的 `flowx.db`。表 `app_catalog` 按连接所有者、站点、项目、来源和原始编号保存明文摘要和搜索文本。描述和凭据不进入此表。`app_catalog_sync` 分来源记录检查、成功同步、完整核对时间、最后修改时间和警告。替换或断开连接在同一事务内清空对应缓存，取消旧任务的写入资格。卸载连接插件时停止同步并保留缓存。

- 项目清单每次重新枚举，仅写入差异并清理移除项目的事项。用户手动或通过工作流首次同步项目事项时遍历全部记录，每页请求 100 条，逐页提交。[Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v2/api-group-issue-search/) 使用固定项目的 JQL 和 nextPageToken，Data Center 使用 startAt。TAPD 使用项目编号和页号。
- 后续从最新一页开始，读到比上次成功同步的最新修改时间早 5 分钟的记录后停止。重叠窗口用于处理同一时间戳和[搜索索引延迟](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/)。没有可用时间戳时重新全量读取。首次同步后，只有显式请求完整同步且完整遍历成功才清理未再出现的事项。同步仅由用户或工作流发起。
- 网络失败保留已有数据和原同步进度。上游明确拒绝读取时清除对应范围的缓存，TAPD 单一类型受限不影响其他类型。列表只反映最近一次同步的状态。

### TAPD 扫码连接

macOS 桌面版内置 TAPD 登录插件，无需另外安装工具。主机通过上下文获取桌面插件提供的专用通道。缺少该通道时仅提供已配置的其他连接方式，单独传入 `--managed` 不会开启扫码。

每次扫码创建独立的隐藏窗口，通过私有管道与主机通信。窗口在临时 Chromium 会话中加载 TAPD 登录页，返回企业微信二维码图片。主窗口不加载外部网页。扫码成功后使用 TAPD 网页接口读取账户和项目，核对后写入 Apps 加密存储。页面结构或网页接口变化可能使扫码不可用，此时可以改用个人令牌。

扫码连接只同步缺陷，沿用相同的项目目录、工作流节点和 Agent 关联。状态、可用流转、流转表单和处理人来自网页接口，缺少必填值时需前往 TAPD 操作。取消、过期、断开和卸载会销毁对应的隐藏窗口。重绑时新旧会话隔离，失败不影响原绑定。

### 消息会话与等待

**TMM 扫码连接** 由 `flowx-tmm` 注册。Apps 通过 `POST /api/apps/:id/scan` 启动扫码或使用 ticket 查询进度，检查来源和 `X-Flowx-Apps`。每个应用只接受最近一次未过期的扫码。改用 OAuth 或提交令牌绑定会使先前的扫码票据失效，迟到的扫码结果不会覆盖新连接。刷新、取消、解绑和卸载使在途结果失效。浏览器仅接收二维码和状态。插件用一次性授权码初始化 `im-ffi-node`，成功后才替换 Apps 加密绑定。SDK 按环境、账号和设备使用独立缓存目录。扫码成功后保持 SDK 在线同步，重启后按需恢复。会话选择接口和节点共享插件内部的 SDK 会话，按 SDK 会话列表分批调用 `getGroups` 和 `getUserListInfo` 补齐名称。切换连接时关闭旧 SDK。

**TMM 账号视图** 由 `apps.view.tmm` 提供。Apps 通过 `qr.profile` 读取登录账号的昵称，插件只在当前绑定有效期间缓存昵称。读取失败时隐藏账号编号。打开视图后，`POST /api/apps/tmm/profile` 检查请求来源和当前连接，返回昵称、环境、TMM 数据根目录和本机会话数量。SDK 暂时不可用时省略数量。切换账号或断开后丢弃在途结果。

**TMM 等待** 由 `flowx-tmm` 通过 `ctx.workflows.listWaits()` 查询。主机就绪或热加载完成时恢复本插件的开放等待，收取节点挂起后立即安排一次检查。关联配置例如 `{"replyTo":{"message":"{{notify}}","action":"approve"}}`，模板解析为本次发送的完整回执，省略 action 表示任意按钮。SDK 的 `messagesUpsert` 通知触发查询，定时补查本机历史。独立收取从开始等待算起，关联回复从发送算起，包含先于挂起到达的回复。匹配校验环境、账号、原消息、会话和消息顺序。普通消息和无按钮卡片要求引用原消息，带按钮卡片按 `workflow-response` 的 taskId、cardId、按钮 ID 和文字校验，拒绝转发和过期回复。多个等待独立匹配，已取消和已解决的等待移出监听列表。

### 连接方式和凭据存储

**本机客户端授权** 适用于在当前电脑上直接打开应用确认的设备 OAuth 连接器。设置 `device.nativeHint` 作为等待提示，在 `start(signal, previous)` 内校验目标并启动客户端，返回有效秒数 `expires` 和等待用户授权的 `wait()`。仅允许从本机连接。主机保管设备码和 `deviceFields` 中的私有凭据。页面通过票据查询或取消，无需跳转浏览器或展示一次性代码。重新授权失败或取消会保留旧连接。

**本机应用** 自行管理登录。用户点击连接或重新检测时，Apps 校验请求后调用 `connector.local()`，成功返回 `{ ok: true }`，不创建授权窗口、回调监听器或凭据。列表读取不启动本机进程。注册方还可以用 `ctx.apps.checkLocal(connector, check, signal)` 复用实际调用时的检测结果。Apps 只接受已注册的同一连接器实例。首次调用可直接检测，取消调用不标记检测失败。断开或卸载后，迟到的检测结果失效。

`flowx-apps` 通过 `@flowx/sqlite` 管理 `app_local_connections`，按注册插件名和应用 ID 只保存启用或主动断开的标记。主动断开后阻止新的调用，直到用户重新连接成功。断开不会退出本机应用。最近一次检测失败的状态 `unverified` 只在当前 host 内保留。本机连接不创建密钥文件，`ctx.apps.connection(id)` 不返回本机登录信息。

已连接的本机应用也可以从列表点击「详情」。列表只提供入口元数据。需要额外读取本机信息时，连接器可声明 `localDetails()`。打开或刷新详情时，`POST /api/apps/:id/details` 校验来源和 `X-Flowx-Apps`，仅为已连接的应用调用该方法。断开、重新连接、验证失败或卸载后丢弃在途结果。响应禁止缓存，详情不进入 Apps 连接表或工作流 journal。

AI 连接器可实现 `aiSubscription(signal)`，一次返回 `{ quota, details, refreshAfterMs }`。`quota` 包含 `windows` 数组及可选的 `plan`、`balance`、`allowed` 和纯文本菜单 `menu`。每个周期用 `used` 表示已用百分比，可选 `minutes` 和 `resetAt` 分别表示周期分钟数和重置时间戳（毫秒）。不支持订阅的登录方式省略 `quota`。本机应用的详情页优先使用同次查询返回的 `details`。主机按绑定在内存中缓存，默认 30 秒，连接器可用 `refreshAfterMs` 建议 5–30 秒的间隔。

**OAuth 网页授权** 在 Jira 主机配置了匹配凭据时优先使用。TAPD 设置 `allowOAuth: true` 可额外开启 OAuth，`allowToken: false` 会关闭令牌表单并启用 OAuth 配置。连接插件声明 `oauth.callbackPort`（TAPD 为 18781，Jira 为 18782）、`authorize`、`exchange` 和可选的 `refresh`。连接插件配置可以覆盖端口。

- 发布方通过 [bundle:apps](../scripts/bundle-apps.ts) 将 OAuth 应用凭据放入私有 `flowx-apps` 插件目录。host 入口相对自身读取 `oauth-clients.json`。设置 `useBundledClients: false` 后跳过该文件，测试 host 默认使用此选项。Apps 按注册方插件名、应用 ID 和可选的签发实例精确匹配，匹配失败时兼容连接插件声明的环境变量对。新增应用沿用同一分发结构。用户界面没有应用密钥的读写入口，客户端模块只发布浏览器入口和其专用模块目录。分发文件包含明文密钥，发行包和宿主机均须可信。未分发有效凭据且没有其他连接方式时显示「暂不可用」。
- `POST /api/apps/:id/connect` 通过访问检查后，Apps 在回环地址启动[临时 HTTP 监听器](../packages/apps/src/callback.ts)，只接受目标端口和路径上的 GET 请求。监听成功后才生成授权地址。端口冲突返回 409，不自动改用其他端口。插件未声明独立端口、端口与主服务相同或显式配置 `publicOrigin` 时，通过主服务接收回调。代理部署使用固定 HTTPS 源，不从请求头推断跳转目标。
- 每个应用只保留最新的一次尝试，有效期 10 分钟。`GET /api/apps/:id/callback` 检查一次性 state 和仅限回调路径的 HttpOnly、SameSite=Lax 随机 cookie。收到有效回调后立即停止监听，再用原回调地址交换授权码。成功后才替换旧绑定。超时、取消、解绑、重新发起、插件卸载均释放端口并阻止旧请求写回。
- 桌面端请求 `openBrowser: true` 时，主机在系统默认浏览器中打开带一次性 `start` 参数的本机回调地址。浏览器首次访问时取得回调 Cookie 并跳转到插件生成的 HTTPS 授权地址。授权链接不包含启动参数。网页版通过带 `noopener noreferrer` 的链接在新标签页打开服务商页面。
- 主机生成与 OAuth state 和启动参数相互独立的随机 `ticket`，只返回给发起页。Apps 凭该值轮询 `POST /api/apps/:id/authorization`，也可取消匹配的尝试。主机仅在内存保存每个应用最近一次结果。回调页显示结果并尝试关闭，Apps 按主机返回的结果刷新连接列表。
- 打开默认浏览器的操作仅适用于监听回环地址且未设置 `publicOrigin` 的主机。桌面端点击获取令牌的链接时，主机只打开连接插件预先声明的 HTTPS 帮助地址。两种操作均不接受页面提供的目标网址。
- Jira Cloud 申请 `read:jira-work`、`read:jira-user`、`write:jira-work` 和 `offline_access`，Data Center 申请 `WRITE`。可写站点随授权加密持久化。旧 OAuth 授权缺少可写站点记录时拒绝写入。
- Jira 未设置 `baseUrl` 时使用 Atlassian Cloud 的 3LO 和站点列表。配置了可信 HTTPS `baseUrl` 时，Data Center 插件逻辑在该实例上完成授权、凭据刷新和项目读取。持久化的授权记录包含签发实例与原回调地址，切换实例后旧授权不会发往新实例。Jira 刷新请求按应用合并，TAPD OAuth 到期需重新授权。

**令牌连接** 由插件通过 [TokenMethod](../packages/apps/src/token.ts) 声明附加字段、提示、获取令牌的链接和 `verify`。设置 `token.onlyWithoutOAuth: true` 时，Apps 仅在注册时未匹配到 OAuth 应用凭据的情况下开放令牌表单、绑定和检测。网页授权失败不会切换到令牌方式。Apps 渲染通用表单，添加只写的令牌输入框。客户端 POST 到 `/api/apps/:id/bind`，host 只读取声明的字段，验证成功后才覆盖绑定。账号留空时用 Bearer，否则用 Basic。TAPD 检查当前账户，兼容旧 API 用户已绑定项目的验证。Jira 向用户指定的 HTTPS 服务请求 `/rest/api/2/myself`。验证请求禁止跟随重定向，错误信息不转发上游响应。

令牌方式的 `POST /api/apps/:id/probe` 只使用保存的令牌和原目标地址，不接受地址覆盖。失败时保留原绑定，当前 host 在列表中标记 `unverified`，重新检测成功后清除。列表读取不触发令牌检测，连接状态表示最近的验证结果。

**远端凭据持久化** 使用 `app_connections` 表，按插件名和应用 ID 保留一份绑定。凭据和连接参数使用 AES-256-GCM 加密，首次保存时创建权限为 0600 的 `<dataDir>/apps.key`。加密仅保护单独泄露的数据库。列表只返回展示信息，凭据不进 journal。可信 host 插件通过 `await ctx.apps.connection(id)` 读取连接。扫码绑定包含 `method: 'qr'`、独立的 `sessionId` 和仅主机可读的 `fields`。令牌绑定包含 `method: 'token'`、`accessToken` 与 `fields`。断开此类连接会删除记录并作废在途验证、回调与刷新写入。
