# flowx

flowx 是一个在本机运行的可视化工作流工具。把重复的工作拆成几步，在画布上连起来，就能手动运行、定时执行，或让其他系统通过 Webhook 启动。

比如，发布前先请人确认。审批通过就生成发布通知，否则生成暂缓通知。等待期间即使重启 flowx，也能回来继续审批。

![flowx 工作台中的版本发布审批流程，人工确认后按结果走向两个分支之一](docs/screenshots/release-approval.png)

## 可以用它做什么

- **批量处理任务**。按条件选择下一步，逐条处理列表，或把常用步骤做成可复用的子工作流。
- **处理失败**。查询失败时可以自动重试。批量任务默认遇错停止，也可以[跳过或收集失败项](docs/workbench.md#迭代出错后如何恢复)。外部操作结果未知时需人工核实。通过 [API](docs/api.md) 重试时，必须指定中断的调用序号和尝试次数。
- **连接日常工具**。配置好应用后，可以查询和更新 Jira、TAPD 事项，在 [TMM](docs/apps.md#tmm-消息与回复) 查看登录昵称和数据目录、发送普通消息和 HTML 卡片并等待回复，或让 Agent 在指定项目中处理任务。
- **加入自己的逻辑**。用 JavaScript 整理数据，用 Bash 执行本机命令，也可以安装插件增加节点和页面。
- **查看运行过程**。实时跟踪进度，在执行历史里逐步回放，查看每一步的输入、输出和错误。

## 跑一次示例

准备 Node.js 26 或更高版本和 pnpm，在仓库根目录运行以下命令。

```bash
pnpm install
pnpm flowx
```

1. 打开终端显示的地址，默认是 [http://127.0.0.1:8787](http://127.0.0.1:8787)。
2. 在「工作流」页点击「导入」，选择仓库里的 [docs/approval.flowx.json](docs/approval.flowx.json)。
3. 点击「手动运行」。在应答框里填 `true`（同意）或 `false`（暂缓），点击「提交应答」。
4. 打开「执行历史」，查看走过的分支和生成的通知。示例只生成文字，不会发送消息或执行发布。

编辑工作流文件时，条件节点的出边须用 `fromPort` 指定 `true` 或 `false`。详见[画板连线规则](docs/canvas-connections.md)。

右键点击左侧列表中的工作流，可复制 ID、克隆、导出或删除它。用键盘选中该行后按 Shift+F10 也能打开菜单。

默认配置也会加载[成都天气早报](examples/basic/workflows/daily-weather-0900.flowx.json)，启用后每天北京时间 9 点用 `curl` 查询天气。可以在工作台关闭自动触发。

> 默认页面和 API 无需登录。脚本和主机插件可以使用本机权限，请只运行可信内容，勿将端口直接开放给不可信网络。

## 文档

- [工作台使用指南](docs/workbench.md) · [应用连接](docs/apps.md) · [Agent](docs/agent.md)
- [插件开发与安装](docs/extensions.md) · [HTTP API](docs/api.md)
- [系统架构](docs/architecture.md) · [插件内核](docs/kernel.md) · [工作流执行与恢复](docs/runtime.md) · [画板连线规则](docs/canvas-connections.md)
