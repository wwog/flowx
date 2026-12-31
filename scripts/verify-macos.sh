#!/bin/bash
set -euo pipefail
out="${1:?Pass the release directory}"
verify_desktop() (
  local arch=arm64 work app
  work="$(mktemp -d "${TMPDIR:-/tmp}/flowx-$arch.XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  ditto -x -k "$out/Flowx-$(node -p 'require("./package.json").version')-arm64.zip" "$work/electron"
  mkdir "$work/legacy"
  tar -xzf "$out/Flowx.app.tar.gz" -C "$work/legacy"
  for app in "$work/electron/Flowx.app" "$work/legacy/Flowx.app"; do
    codesign --verify --deep --strict "$app"
    spctl --assess --type execute "$app"
    FLOWX_VERIFY_DEVELOPER_ID=true FLOWX_EXPECT_ARCH="$arch" FLOWX_DESKTOP_APP="$app" node --test tests/cli-build.test.ts
  done
  node scripts/compare-apps.mjs "$work/electron/Flowx.app" "$work/legacy/Flowx.app"
)
FLOWX_EXPECT_ARCH=arm64 FLOWX_CLI_ARCHIVE="$out/flowx-cli-darwin-arm64.tar.gz" node --test tests/cli-build.test.ts
verify_desktop
