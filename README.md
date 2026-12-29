<p align="center">
  <img src="assets/flowx.png" width="108" alt="Flowx">
</p>

<h1 align="center">Flowx · 你的私人定制 AI 应用</h1>

<p align="center">
  <strong>想要什么工具，直接告诉 Flowx。</strong><br>
  用你的 Codex 订阅创建本地应用，让重复的工作每天自动完成。
</p>

<p align="center">
  <a href="https://github.com/wwog/flowx/releases/latest"><strong>最新版本</strong></a> ·
  <a href="https://github.com/wwog/flowx-marketplace">官方插件市场</a><br>
  Apple Silicon · <a href="https://github.com/wwog/flowx/releases/latest/download/Flowx-darwin-arm64.dmg">桌面版 ↓</a> ·
  <a href="https://github.com/wwog/flowx/releases/latest/download/flowx-cli-darwin-arm64.tar.gz">CLI ↓</a><br>
  Intel · <a href="https://github.com/wwog/flowx/releases/latest/download/Flowx-darwin-x64.dmg">桌面版 ↓</a> ·
  <a href="https://github.com/wwog/flowx/releases/latest/download/flowx-cli-darwin-x64.tar.gz">CLI ↓</a><br>
  <sub>macOS 14+</sub>
</p>

<p align="center">
  <strong>18 秒看懂 Flowx</strong> ·
  <a href="https://github.com/wwog/flowx/raw/refs/heads/main/docs/media/flowx-vertical.mp4">下载竖屏版 ↓</a>
</p>

https://github.com/user-attachments/assets/306b35a4-29be-4dad-8013-2afedd9cdd4a

## 你可以直接这样说

在 Agent 侧栏点「新聊天」，就能在独立的工作目录里提问。要处理已有代码，点项目名开始聊天。要创建工作流或插件，选「flowx」项目。

发出第一条消息后，侧栏和顶栏先显示你发的文字，自动生成的标题就绪后会原位替换。

- “工作日早上七点半，查一下杭州的天气，微信告诉我今天适不适合骑车通勤。”
- “把 Jira 和 TAPD 里分给我的未完成事项按项目分组，列出编号、标题和当前状态。”
- “每周五下班前，根据这个项目本周的 Git 提交和工单更新，帮我写一份周报草稿。”
- “检查这个项目里还没提交的改动，跑一遍相关测试，告诉我哪些地方可能出问题。”
- “给我做个骑行记录工具，能填里程和用时，按月查看总里程和平均速度。”

只想让定时任务跑一次，可以在画布上连接「定时触发 → [关闭自动触发](docs/workbench.md#手动与自动运行) → 任务步骤」。本次运行会继续，手动重新开启后才会再次自动触发。若原工作流已删除，旧运行会跳过关闭操作，不影响用相同 ID 新建的工作流。重建后需重新确认 Agent 完全访问授权。原运行仍可在历史中查看，新工作流不能复用它的上游结果。

在 [Apps](docs/apps.md) 里连接本机应用后，可在详情页查看连接状态。详情已显示状态的应用可以省去顶部的重复成功提示。

桌面端的[互联](docs/workbench.md#设备互联)标签页可以复制本地 URL，也可以开启局域网直连或通过 Cloudflare Tunnel 临时远程访问。用手机扫码或在另一台设备打开复制的链接即可配对，成功后链接和二维码自动更新。有设备在线时，互联图标变绿。左侧「已配对设备」显示在线状态和最后访问时间，也可以单独删除配对。删除时会断开该设备的连接，并拦截尚未进入处理程序的请求。配对设备可以读写文件和执行命令，请只分享给可信的人。局域网直连使用 HTTP，请仅在可信网络中开启。

在「更多互联方式」中可以去插件市场查找互联插件，或选择花生壳、自建 frp、云端部署 Flowx CLI 的示例。点「用 Flowx Agent 构建」会打开新会话并填入提示词，确认后由你发送。

给 Agent [发送图片](docs/agent.md#添加附件)后，缩略图在文字气泡上方靠右排列。点开任一张可查看原图，在同一条消息的图片之间切换。

点 Agent 回复下方的扬声器即可[朗读正文](docs/agent.md#回看对话)，再点一次停止。Flowx 优先使用匹配的本地语音，找不到时由浏览器自动选择，可能使用在线语音。

展开[工具详情](docs/agent.md#回看对话)，点文件名可查看单次编辑的增删行数和代码差异。查看过的图片单独成组，前后的命令和编辑仍列在一起。在对话底部展开时，最新结果会自动滚入视野。向上翻阅历史时，对话会停在你正在看的位置。

想回看前面的回答时，把鼠标移到对话左侧的[消息轴](docs/agent.md#回看对话)上预览，点击刻度就能跳回对应的提问。常看的位置可以加书签，多个窗口同时标记不同消息时都会保留。

页面插件可以通过 [Agent 只读接口](docs/api.md#agent)按项目、日期和工作流查看已上报的 Token 用量，也能预览由 Flowx 恢复的历史文本范围。
