<p align="center">
  <img src="assets/flowx.png" width="108" alt="Flowx">
</p>

<h1 align="center">Flowx · 你的私人定制 AI 应用</h1>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

![CodeRabbit Pull Request Reviews](https://img.shields.io/coderabbit/prs/github/wwog/flowx-marketplace?utm_source=oss&utm_medium=github&utm_campaign=wwog%2Fflowx-marketplace&labelColor=171717&color=FF570A&link=https%3A%2F%2Fcoderabbit.ai&label=CodeRabbit+Reviews)

<p align="center">
  <strong>想要什么工具，直接告诉 Flowx。</strong><br>
  用你的 Codex 订阅创建本地应用，让重复的工作每天自动完成。
</p>

<p align="center">
  <a href="https://github.com/wwog/flowx/releases/latest"><strong>最新版本</strong></a> ·
  <a href="https://github.com/wwog/flowx-marketplace">官方插件市场</a><br>
  Apple Silicon · <a href="https://github.com/wwog/flowx/releases/latest">桌面版 ZIP ↓</a> ·
  <a href="https://github.com/wwog/flowx/releases/latest/download/flowx-cli-darwin-arm64.tar.gz">CLI ↓</a><br>
  <sub>macOS 14+</sub>
</p>

<h2 align="center">Super Agent + Personal Agent + Workflow + Dynamic Extensions = FlowX</h2>

<p align="center">
  <strong>18 秒看懂 Flowx</strong> ·
  <a href="https://github.com/wwog/flowx/raw/refs/heads/main/docs/media/flowx-vertical.mp4">下载竖屏版 ↓</a>
</p>

https://github.com/user-attachments/assets/306b35a4-29be-4dad-8013-2afedd9cdd4a

## Super Agent · 项目智能体

在[智能体](docs/agent.md#发起对话)里选中项目，就能让它读代码、修改文件、运行测试。你可以在对话里逐项查看改动和测试结果，接着提出修改意见。

> 检查这个项目里还没提交的改动，跑一遍相关测试，告诉我哪些地方可能出问题。

## Personal Agent · 个人助理

给[个人助理](docs/agent.md#personal-agent)起个名字，直接告诉它你想做什么。它能帮你创建插件、制作应用，也能把任务交给项目智能体，完成后向你汇报。绑定微信或 Telegram 后，出门也能接着聊。

> 小满，给我做个骑行记录应用。每次填里程和用时，月底能看到总里程和平均速度。

## Workflow · 工作流

把反复要做的事交给[工作流](docs/workbench.md#手动与自动运行)。告诉助理何时开始、如何判断、把结果发到哪里。你可以在画布上调整步骤，也可以回看每次运行的输入和结果。

> 工作日早上七点半，查一下杭州的天气，微信告诉我今天适不适合骑车通勤。

## Dynamic Extensions · 动态扩展

从[插件市场](https://github.com/wwog/flowx-marketplace)安装现成的工具，或让助理为 Flowx 添加新页面、应用连接和工作流节点。安装、更新、启用或停用支持[热插拔](docs/extensions.md#主机热加载)的插件，无需重启 Flowx。

> 给骑行记录加一个「统计里程」节点，再建个工作流，每周日把本周的骑行里程发到我的微信。

## 路线图

- [ ] **支持更多 Agent**，在 Codex 之外接入更多智能体，让你按项目和任务选择合适的助手。
- [ ] **个人助理快捷指令**，把「整理本周进展」这样的常用请求保存下来，下次直接复用。
- [ ] **工作流模板库**，从晨间简报、工单跟进、周报等模板开始，换成自己的数据源和时间安排。
- [ ] **插件更新对比**，更新前查看新版本增加、修改和移除了哪些页面、节点与应用连接。
