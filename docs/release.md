# macOS 发布和更新

桌面版和独立 CLI 支持 macOS 14 及以上的 Apple Silicon 和 Intel Mac。桌面版使用 [GitHub Releases](https://github.com/wwog/flowx/releases) 的 Latest 发布。RC 与后续版本共用这一更新渠道。独立 CLI 以单独的压缩包交付，需手动替换程序目录。两种程序的数据目录均在安装目录以外。

## 本地发版

在 Apple Silicon Mac 上运行 [`pnpm release:local`](../scripts/release-local.ts)。命令会在验证完成后**直接公开发布**。本地发版不需要 GitHub Runner。

### 发布机准备

- 安装 Xcode 工具、Rosetta、arm64 Node.js ≥26、仓库指定的 pnpm、Rust、OpenSSL 和 uv。运行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin` 和 `pnpm install --frozen-lockfile`。
- 将包含 Developer ID Application 证书与私钥的 P12 保存在 `signing-local/Flowx.p12`，文件权限设为 `600`。目录已被 Git 忽略。使用「钥匙串访问」将 P12 密码保存为通用密码，服务名为 `Flowx-Developer-ID-P12`。
- 沿用现有的 `~/.config/flowx/updater.key` 和 `updater.key.pub`，私钥密码对应钥匙串服务 `app.flowx.desktop.updater`。离线备份密钥和密码。公钥内嵌在已安装的客户端中，更换密钥会中断更新。
- Apple 公证使用登录钥匙串中的 `Flowx-Notary`。新机器用下方命令交互配置。GitHub API 从 Git 的 HTTPS 凭据助手获取对 `wwog/flowx` 有 Contents 写权限的凭据。不要把任何密码、私钥或令牌写入仓库、日志或附件。

```sh
xcrun notarytool store-credentials Flowx-Notary --keychain "$HOME/Library/Keychains/login.keychain-db"
```

### 发布步骤

1. 运行 `pnpm release:local --check`，检查本机工具、凭据、公证访问和仓库权限，并对照本地版本与 GitHub Latest。这个命令不会打包或发布。
2. 提升根目录 `package.json` 的数字版本号，须高于已公开的所有正式渠道版本。新建 `releases/v<版本>.md`，简述重要变更、修复和必要操作。例如候选版 `0.1.16` 的首行写 `## Flowx 0.1.16 RC`，发布标题为 `Flowx v0.1.16 RC`。RC 仍设为 Latest，关闭 Pre-release。候选阶段更新前请备份数据。
3. 默认普通更新。仅在旧版无法继续安全运行时，将 [force-marker.txt](../releases/force-marker.txt) 的原文单独放在说明末尾一行。脚本分页读取历史发布说明，在清单中保留最高强制版本。
4. 核对待提交的代码、版本和说明，完成本地测试。发版提交消息带 [`[skip ci]`](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs)。只同步主分支，确保工作区干净且 HEAD 与远端 main 相同。已同步时跳过 push。

```sh
git push --no-follow-tags origin HEAD:refs/heads/main
pnpm release:local
```

脚本每批最多同时上传 6 个附件，每个附件有独立的 40 分钟超时。若一项失败，脚本等待同批上传结束，保留草稿供 `--resume` 复核并续传。全部 10 项通过文件名和摘要校验后才公开发布。

脚本不执行 Git 提交、推送或打标签操作。[GitHub Releases API](https://docs.github.com/en/rest/releases/releases#create-a-release) 要求提供 `tag_name`，发布时由 GitHub 针对已验证的提交 SHA 自动生成远端 `v<版本>` 标签。仓库没有标签触发的发布工作流。[普通 CI](../.github/workflows/ci.yml) 仍用于日常主分支、PR 和手动检查。

### 分步执行与恢复

| 命令 | 效果 |
| --- | --- |
| `pnpm release:local --build-only` | 按相同的待发版提交和版本要求检查、构建、签名、提交 Apple 公证并验证。保留本地产物，不创建 GitHub 草稿 |
| `pnpm release:local --resume` | 使用已验证产物创建或继续同一份草稿，跳过哈希一致的附件，补齐后公开发布 |
| `pnpm release:local --verify` | 复核当前版本的本地文件、远端 Latest、发布提交和公开下载，不修改远端 |

验证通过的产物放在 `dist/release/v<版本>/`，旁边的 `v<版本>.verified.json` 记录提交和各附件的 SHA-256。上传中断时保留两者。提交、草稿说明或附件不匹配时停止发布并排查，禁止覆盖。若在公开阶段断线，先检查发布页，已公开就用 `--verify`。若尚未生成验证记录，修复构建或公证错误后重新运行发版命令。开发自测可运行 `pnpm build:mac`，该命令只做临时签名。

## 手动 CI 发布

默认仍在本机发版。明确获准通过 CI 发布并推送对应版本标签时，先按上文准备版本、说明和发布提交，完成测试并同步 main。确认远端没有同名标签或发布记录后，为该提交推送对应的轻量标签。推送本身不会发版。在 GitHub Actions 手动触发 [Flowx Desktop and CLI Release](../.github/workflows/release.yml)，用该标签作为 `workflow_dispatch` 的 `ref`。

[CI 脚本](../scripts/release-ci.ts) 要求标签、检出提交和远端 main 一致，版本与根目录 `package.json` 匹配。macOS Runner 使用 `release` 环境的公钥和签名配置，分别在签名、公证和更新包签名步骤加载对应凭据。任一环节失败即停止。两种发行方式共用产物校验、上传白名单、摘要复核和 Latest 检查。已有草稿时停止，不能用另一批构建产物覆盖。

## 验证与交付

1. 脚本依次运行类型检查、Node 全量测试、Rust 格式检查和全目标测试。[双架构构建脚本](../scripts/build-macos.sh) 核对 Intel Node 的版本和 SHA-256，按架构分别封装 CLI 和应用，Intel 测试使用 Rosetta。
2. [签名脚本](../scripts/sign-macos-cli.sh) 将 P12 导入临时钥匙串，先签内置 Node 再签应用。仅 Node 启用 JIT，Intel Node 额外启用 `allow-unsigned-executable-memory`。两份应用通过 Apple 公证、附加票据并通过 Gatekeeper 后才制作 DMG 与更新包。独立 CLI 压缩包不在桌面公证范围内。
3. 对最终更新包签名并绑定版本，生成 `latest.json` 和 `SHA256SUMS`。[更新验证器](../src-tauri/examples/verify-release.rs) 确认错误版本会被拒绝，并在临时目录安装两份真实更新包。[发行包测试](../tests/cli-build.test.ts) 检查两个架构的独立 CLI、DMG 和更新包，覆盖公证票据、签名、首次启动、Jira 令牌绑定和重启恢复。
4. [发布脚本](../scripts/github-release.ts) 只上传下表中的 10 个文件。所有附件的远端 SHA-256、草稿信息和目标提交一致后才公开。发布后再次核对 Latest、提交和全部附件摘要，匿名下载 `latest.json` 和 `SHA256SUMS` 并与本地逐字节比较。

桌面安装包和独立 CLI 使用固定文件名。README 通过 [GitHub 最新发布附件链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)跟随 Latest。版本由发布标签区分，下载后请对照同一版本的 `SHA256SUMS` 校验。

| 产物 | 用途 |
| --- | --- |
| `Flowx-darwin-arm64.dmg`、`Flowx-darwin-x64.dmg` | 首次安装或手动恢复。拖入「应用程序」后启动 |
| `Flowx.app.tar.gz`、`Flowx-x64.app.tar.gz` 及各自的 `.sig` | 分别对应 `darwin-aarch64`、`darwin-x86_64` 的更新包和签名 |
| `latest.json` | 最新版本、最低可用版本、发布说明、下载地址和签名 |
| `flowx-cli-darwin-arm64.tar.gz`、`flowx-cli-darwin-x64.tar.gz` | 独立 CLI 和运行时 |
| `SHA256SUMS` | 下载完整性校验，可在下载全部文件后运行 `shasum -a 256 -c SHA256SUMS` |

## 客户端策略与故障处理

- 「设置 → 软件更新」展示当前应用版本、最新发布版本、更新日志和项目仓库。发行版先打开工作台，再静默检查更新，之后每 2 小时检查一次。每轮首次检查失败后，分别等待 1、2、4 秒重试，最多重试 3 次。普通检查失败只在更新设置页显示，保留上次成功检查的版本和日志。
- 开发版及未注入更新配置的本地构建首次打开软件更新页时查询公开清单，之后可手动检查。此类构建无法在应用内安装更新。若重启后仍是旧版本，可在 Dock 中右键点 Flowx，选择「选项 → 在访达中显示」核实路径。退出旧副本后，从「应用程序」打开由官方 DMG 安装的 Flowx。
- 分页检查所有已发布的稳定版，跳过草稿、预发布和非标准标签。按版本号选出最新版，若 GitHub Latest 清单落后，按最高版本标签获取对应清单。只下载并安装最新版，发现更高版本时作废旧包。更新器校验下载地址、包签名和签名绑定的版本号。
- 当前版本之后的任一稳定版正文有强制标记，或清单正文有强制标记、`minimumVersion` 高于当前版本，都必须直接更新到最新版。API 限流或不可用时仍使用清单和已知的强制要求。
- 普通更新通过设置旁的按钮或更新设置页下载。点击下载进度可查看详情，收起弹窗后下载继续。下载并验证成功后提示重启，选择「稍后重启」会在正常退出时安装。下载或安装失败时可重试。
- 在「软件更新」或下载完成后的弹窗中选择「忽略此版本」可取消普通更新，已下载的包也会被丢弃。重启后仍隐藏该版本的侧栏提醒。设置页保留下载入口，新版本和强制更新照常提醒。
- 最低要求记录在应用数据根目录的 `minimum-version`。低于最低要求时，所有桌面窗口显示不可关闭的更新弹窗，确认下载后自动安装并重启。已知低版本离线重启仍会显示弹窗，可重试检查。尚未得知强制要求时，网络失败允许离线使用。
- 例如 `v1.2.0` 强制更新，`v1.2.1` 为普通更新。运行 `v1.1.0` 的用户必须直接升级到 `v1.2.1`，运行 `v1.2.0` 的用户可以稍后升级。
- 发布后检查 Latest 下的清单和产物能否匿名访问。不要覆盖已发布的标签或删除强制标记。错误版本应通过更高版本修复。编辑已发布的说明无法撤回客户端已记录的最低要求。下载或签名校验持续失败时，保留数据目录，从正式发布页下载安装最新 DMG。
