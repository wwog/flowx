# macOS 发布和更新

首个发行目标是 macOS 14 及以上的 Apple Silicon 设备。桌面版使用 [GitHub Releases](https://github.com/wwog/flowx/releases) 的 Latest 发布。RC 与后续版本共用这一更新渠道。独立 CLI 以单独的压缩包交付，需手动替换程序目录。两种程序的数据目录均在安装目录以外。

## 首次发版前

1. 在受信任的 Mac 上安装依赖后生成一对专用于更新的签名密钥。按提示设置密码，离线备份私钥和密码。不要提交密钥文件。

   ```sh
   mkdir -p ~/.config/flowx
   pnpm tauri signer generate -w ~/.config/flowx/updater.key
   ```

2. 在 GitHub 仓库设置里创建 `release` 环境，按下表配置。建议限制环境仅允许受保护的 `v*` 标签，并为发版设置审核人。公钥会写入应用，每次发版都要使用同一对密钥。丢失私钥后，已安装的客户端无法验证新密钥签出的版本。

| GitHub 类型 | 名称 | 内容 |
| --- | --- | --- |
| Variable | `TAURI_UPDATER_PUBLIC_KEY` | `updater.key.pub` 的完整内容 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY` | `updater.key` 的完整内容 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成密钥时设置的密码 |

3. 如需 Developer ID 签名和 Apple 公证，在同一环境配置 `APPLE_CERTIFICATE`（Base64 编码的 Developer ID Application 证书及私钥的 P12 文件）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`（完整身份名称）、`APPLE_ID`、`APPLE_PASSWORD`（应用专用密码）和 `APPLE_TEAM_ID`。未配置 Apple 凭据时，CI 会明确警告并使用本地临时签名，macOS 可能阻止用户首次打开。更新包签名始终必需。对外分发前应完成 Apple 签名和公证，并在另一台 Mac 上验证首次启动。

详见[官方更新器说明](https://v2.tauri.app/plugin/updater/)和 [macOS 签名说明](https://v2.tauri.app/distribute/sign/macos/)。

P12 应保存在仓库外，密码单独存入钥匙串。Base64 只能编码，不能保密。通过 GitHub 的 `release` 环境 Secrets 传递凭据，不要写入仓库变量、构建日志或发布附件。公开发行包的签名中可以查看开发者名称和团队 ID。如果私钥和密码曾一起进入版本历史，重新导出 P12 不能使旧副本失效，应更换证书和相关凭据。

## 临时签名版首次安装

未配置 Apple 凭据时，发布任务用 [独立打包脚本](../scripts/dmg/build.py) 生成带中文指引的 DMG。脚本会只读挂载成品，检查应用签名、应用程序快捷方式、安装说明、背景和图标位置。配置齐全时，发布任务沿用签名和公证流程，安装窗口不显示临时签名提示。

将 Flowx 拖入「应用程序」，复制完成后从「应用程序」打开。若提示「Apple 无法验证」，点「完成」。仅在确认 DMG 来自官方发布页、SHA-256 与对应版本的 `SHA256SUMS` 一致后，才从镜像中的「安装说明.txt」复制以下命令到终端执行。命令先检查签名完整性，再移除这份应用的下载隔离标记并启动 Flowx。临时签名无法证明开发者身份。

```sh
codesign --verify --deep --strict /Applications/Flowx.app && xattr -d com.apple.quarantine /Applications/Flowx.app && open /Applications/Flowx.app
```

若签名校验失败，或系统提示应用已损坏或会损坏电脑，请停止安装。也可使用[系统提供的单个应用授权入口](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac)，该入口在尝试打开后的一小时内可用。

## 准备发布

1. 更新根目录 `package.json` 的 `version`。桌面应用和 CLI 都使用这个版本。稳定版标签采用 `v主版本.次版本.修订号`，必须高于已发布的稳定版。修复问题提升修订号，兼容的新功能提升次版本，破坏兼容性的变化提升主版本。版本号本身不触发强制更新。
2. 新建对应的发布说明，例如 [releases/v0.1.0.md](../releases/v0.1.0.md)，写明变化、兼容性、数据备份和必要的操作。普通发布无需添加标记。候选版将说明首行写成 `## Flowx 0.1.0 RC`（版本号与标签一致），CI 生成标题 `Flowx v0.1.0 RC`。RC 仅作展示，发布到 Latest，不勾选 GitHub 的 Pre-release。标签仍是 `v0.1.0`，应用和清单版本仍是 `0.1.0`。下一次发布须提升版本号，例如 `v0.1.1`。候选阶段不保证数据兼容，更新前请备份。
3. 只在旧版无法继续安全运行时启用强制更新，例如严重数据损坏风险或服务端已停止支持旧协议。在说明末尾空一行，单独放置下方注释。不要带缩进或 Markdown 代码围栏。

```html
<!-- flowx:force-update:v1:73b91c4e -->
```

标记来自[固定标记文件](../releases/force-marker.txt)。GitHub 渲染说明时会[隐藏 HTML 注释](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#hiding-content-with-comments)，桌面弹窗也会移除它。原始 Markdown 和 API 返回值中仍可读取，标记不含秘密。

4. 运行检查，提交变更，等待主分支 CI 通过。

```sh
node scripts/release.ts check
pnpm typecheck
pnpm test
cargo test --locked --manifest-path src-tauri/Cargo.toml --all-targets
```

5. 确认当前提交就是待发布提交，再创建并推送版本标签。以下命令会触发正式发布。

```sh
tag="v$(node --print "require('./package.json').version")"
git tag -a "$tag" -m "Flowx $tag"
git push origin "$tag"
```

## CI 与交付

[Flowx Tests](../.github/workflows/ci.yml) 在主分支推送、PR 和手动运行时使用 Ubuntu 做类型检查、Node 测试和 Rust 格式检查。此流程没有桌面构建、签名或发布步骤。两个流程均使用 Node 26、仓库指定的 pnpm 和冻结的依赖锁文件。

只有向原仓库推送 `v主版本.次版本.修订号` 标签才触发 [Flowx Desktop and CLI Release](../.github/workflows/release.yml)。标签不会再触发 Flowx Tests。发布任务在同一台 macOS arm64 运行器上校验版本、运行完整测试（含 macOS CLI 和桌面测试）、打包并发布。先推主分支再推标签时，Actions 列表会分别显示测试和发布两条记录。

发布任务会先独立构建 CLI，压缩整个 `cli/` 目录，解压测试后再生成桌面应用、DMG 和签名更新包。CI 从历次已发布的稳定版说明中查找最高强制版本，生成更新清单。发布前用相同公钥确认错误版本会被拒绝，并将真实更新包安装到临时目录，检查应用签名和内置 CLI。

配置 Apple 凭据时，发布任务先编译桌面程序，再用临时钥匙串签署待嵌入的 TMM 原生模块和 Node。Node 单独启用 JIT 权限。随后用 `tauri bundle` 封装应用并公证，避免重新构建 CLI 覆盖已签名的文件。CI 会检查 Gatekeeper，并在 DMG 和更新包中分别验证应用公证票据、三处签名的团队、时间戳、强化运行时和原生模块加载。独立 CLI 压缩包不在这次桌面公证范围内。

[发行包测试](../tests/cli-build.test.ts) 分别启动独立 CLI、从 DMG 复制的应用和从更新包解压的应用所带的主机。每份使用独立的空数据目录，不提供 OAuth 环境变量，并检查包内没有私有 OAuth 凭据。测试通过本机 HTTPS 服务模拟 Jira，验证默认令牌入口、绑定和重启后恢复的账户，同时检查版本、插件预检、工作台、JS 工作线程和运行记录。任一产物未通过，发布流程就会在创建公开 Release 前停止。

桌面安装包和独立 CLI 使用固定文件名。README 通过 [GitHub 最新发布附件链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)跟随 Latest。版本由发布标签区分，下载后请对照同一版本的 `SHA256SUMS` 校验。

| 产物 | 用途 |
| --- | --- |
| `Flowx-darwin-arm64.dmg` | 首次安装或手动恢复。拖入「应用程序」后启动 |
| `Flowx.app.tar.gz` 和 `Flowx.app.tar.gz.sig` | 桌面自动更新包和签名 |
| `latest.json` | 最新版本、最低可用版本、发布说明、下载地址和签名 |
| `flowx-cli-darwin-arm64.tar.gz` | 独立 CLI 和运行时 |
| `SHA256SUMS` | 下载完整性校验，可在下载全部文件后运行 `shasum -a 256 -c SHA256SUMS` |

## 客户端策略与故障处理

- 「设置 → 软件更新」展示当前应用版本、最新发布版本、更新日志和项目仓库。发行版先打开工作台，再静默检查更新，之后每 6 小时检查一次。每轮首次检查失败后，分别等待 1、2、4 秒重试，最多重试 3 次。普通检查失败只在更新设置页显示，保留上次成功检查的版本和日志。
- 开发版及未注入更新配置的本地构建首次打开软件更新页时查询公开清单，之后可手动检查。此类构建无法在应用内安装更新。若重启后仍是旧版本，可在 Dock 中右键点 Flowx，选择「选项 → 在访达中显示」核实路径。退出旧副本后，从「应用程序」打开由官方 DMG 安装的 Flowx。
- 分页检查所有已发布的稳定版，跳过草稿、预发布和非标准标签。按版本号选出最新版，若 GitHub Latest 清单落后，按最高版本标签获取对应清单。只下载并安装最新版，发现更高版本时作废旧包。更新器校验下载地址、包签名和签名绑定的版本号。
- 当前版本之后的任一稳定版正文有强制标记，或清单正文有强制标记、`minimumVersion` 高于当前版本，都必须直接更新到最新版。API 限流或不可用时仍使用清单和已知的强制要求。
- 普通更新通过设置旁的按钮或更新设置页下载。点击下载进度可查看详情，收起弹窗后下载继续。下载并验证成功后提示重启，选择「稍后重启」会在正常退出时安装。下载或安装失败时可重试。
- 在「软件更新」或下载完成后的弹窗中选择「忽略此版本」可取消普通更新，已下载的包也会被丢弃。重启后仍隐藏该版本的侧栏提醒。设置页保留下载入口，新版本和强制更新照常提醒。
- 最低要求记录在应用数据根目录的 `minimum-version`。低于最低要求时，所有桌面窗口显示不可关闭的更新弹窗，确认下载后自动安装并重启。已知低版本离线重启仍会显示弹窗，可重试检查。尚未得知强制要求时，网络失败允许离线使用。
- 例如 `v1.2.0` 强制更新，`v1.2.1` 为普通更新。运行 `v1.1.0` 的用户必须直接升级到 `v1.2.1`，运行 `v1.2.0` 的用户可以稍后升级。
- 发布后检查 Latest 下的清单和产物能否匿名访问。不要覆盖已发布的标签或删除强制标记。错误版本应通过更高版本修复。编辑已发布的说明无法撤回客户端已记录的最低要求。下载或签名校验持续失败时，保留数据目录，从正式发布页下载安装最新 DMG。
