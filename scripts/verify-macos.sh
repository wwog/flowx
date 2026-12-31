#!/bin/bash
set -euo pipefail
out="${1:?Pass the release directory}"
export FLOWX_EXPECT_ARCH=arm64
FLOWX_CLI_ARCHIVE="$out/flowx-cli-darwin-arm64.tar.gz" node --test tests/cli-build.test.ts

work="$(mktemp -d "${TMPDIR:-/tmp}/flowx-arm64.XXXXXX")"
trap 'rm -rf "$work"' EXIT
ditto -x -k "$out/Flowx-$(node -p 'require("./package.json").version')-arm64.zip" "$work"
app="$work/Flowx.app"
codesign --verify --deep --strict "$app"
spctl --assess --type execute "$app"
FLOWX_VERIFY_DEVELOPER_ID=true FLOWX_DESKTOP_APP="$app" node --test tests/cli-build.test.ts
