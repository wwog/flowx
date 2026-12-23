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

只有向原仓库推送 `v主版本.次版本.修订号` 标签才触发 [Flowx Desktop Release](../.github/workflows/release.yml)。标签不会再触发 Flowx Tests。发布任务在同一台 macOS arm64 运行器上校验版本、运行完整测试（含 macOS CLI 和桌面测试）、打包并发布。先推主分支再推标签时，Actions 列表会分别显示测试和发布两条记录。

发布任务会先构建 CLI，再生成桌面应用、DMG 和签名更新包。CI 从历次已发布的稳定版说明中查找最高强制版本，生成更新清单。发布前用相同公钥确认错误版本会被拒绝，并将真实更新包安装到临时目录，检查应用签名和内置 CLI。全部通过后才创建公开 Release 并标为 Latest。

| 产物 | 用途 |
| --- | --- |
| `Flowx_*_aarch64.dmg` | 首次安装或手动恢复。拖入「应用程序」后启动 |
| `Flowx.app.tar.gz` 和 `Flowx.app.tar.gz.sig` | 桌面自动更新包和签名 |
| `latest.json` | 最新版本、最低可用版本、发布说明、下载地址和签名 |
| `flowx-cli-v*-darwin-arm64.tar.gz` | 独立 CLI 和运行时 |
| `SHA256SUMS` | 下载完整性校验，可在下载全部文件后运行 `shasum -a 256 -c SHA256SUMS` |

## 客户端策略与故障处理

- 正式桌面版启动时先检查更新，运行中每 6 小时再检查。开发版及未注入更新配置的本地构建直接进入工作台。
- 发现较新的稳定版后，按版本标签获取对应 Release 的原始正文。实时说明和随包清单的说明任一包含标记，该版本就成为最低要求。API 限流或不可用时仍会使用清单。更新器校验下载地址、包签名和签名绑定的版本号。
- 普通更新可以稍后安装。低于最低要求时，应用只提供更新或退出，安装失败可重试。最低要求记录在应用数据根目录的 `minimum-version`，已知低版本离线重启仍被拦截。尚未得知强制要求时，网络失败允许离线使用。
- 例如 `v1.2.0` 强制更新，`v1.2.1` 为普通更新。运行 `v1.1.0` 的用户必须直接升级到 `v1.2.1`，运行 `v1.2.0` 的用户可以稍后升级。
- 发布后检查 Latest 下的清单和产物能否匿名访问。不要覆盖已发布的标签或删除强制标记。错误版本应通过更高版本修复。编辑已发布的说明无法撤回客户端已记录的最低要求。下载或签名校验持续失败时，保留数据目录，从正式发布页下载安装最新 DMG。
