<p align="center">
  <img src="assets/flowx.png" width="108" alt="Flowx">
</p>

<h1 align="center">Flowx · AI apps built for you</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

![CodeRabbit Pull Request Reviews](https://img.shields.io/coderabbit/prs/github/wwog/flowx-marketplace?utm_source=oss&utm_medium=github&utm_campaign=wwog%2Fflowx-marketplace&labelColor=171717&color=FF570A&link=https%3A%2F%2Fcoderabbit.ai&label=CodeRabbit+Reviews)

<p align="center">
  <strong>Tell Flowx what you want to build.</strong><br>
  Use your Codex subscription to build apps that run locally and automate everyday tasks.
</p>

<p align="center">
  <a href="https://github.com/wwog/flowx/releases/latest"><strong>Latest release</strong></a> ·
  <a href="https://github.com/wwog/flowx-marketplace">Official plugin marketplace</a><br>
  Apple Silicon · <a href="https://github.com/wwog/flowx/releases/latest">Desktop ZIP ↓</a> ·
  <a href="https://github.com/wwog/flowx/releases/latest/download/flowx-cli-darwin-arm64.tar.gz">CLI ↓</a><br>
  <sub>macOS 14+</sub>
</p>

<h2 align="center">Super Agent + Personal Agent + Workflow + Dynamic Extensions = FlowX</h2>

<p align="center">
  <strong>Flowx in 18 seconds</strong> ·
  <a href="https://github.com/wwog/flowx/raw/refs/heads/main/docs/media/flowx-vertical.mp4">Download the vertical video ↓</a>
</p>

https://github.com/user-attachments/assets/306b35a4-29be-4dad-8013-2afedd9cdd4a

## Super Agent

Choose a project in [Agent](docs/agent.md#发起对话) and ask it to read code, edit files, or run tests. Review the changes and test results in the conversation, then ask for any adjustments.

> Review my uncommitted changes, run the relevant tests, and tell me what might break.

## Personal Agent

Give your [Personal Agent](docs/agent.md#personal-agent) a name and tell it what you need. It can build apps and plugins, delegate work to a project agent, and report back when the job is done. Connect WeChat or Telegram to continue the conversation on your phone.

> Milo, build me a cycling log. I want to enter the distance and time for each ride and see my total distance and average speed for the month.

## Workflow

Turn a recurring task into a [workflow](docs/workbench.md#手动与自动运行). Tell your assistant when to run it, what to check, and where to send the results. Edit the steps on the canvas and inspect the inputs and outputs of any run.

> Every weekday at 7:30 a.m., check the weather in Hangzhou and send me a WeChat message saying whether it's a good day to bike to work.

## Dynamic Extensions

Install a tool from the [plugin marketplace](https://github.com/wwog/flowx-marketplace) or ask your assistant to add a page, an app integration, or a workflow node. You can install, update, enable, or disable plugins that support [hot reloading](docs/extensions.md#主机热加载) without restarting Flowx.

> Add a “Total distance” node to my cycling log, then set up a workflow that sends me my weekly mileage on WeChat every Sunday.

## Roadmap

- [ ] **More agents** — Add providers beyond Codex so you can choose the right agent for each project and task.
- [ ] **Personal Agent shortcuts** — Save frequent requests like “Summarize this week's progress” and reuse them in a click.
- [ ] **Workflow templates** — Start with a morning briefing, issue follow-up, or weekly report and customize the data sources and schedule.
- [ ] **Plugin update previews** — See which pages, nodes, and app integrations a new version adds, changes, or removes before you update.
