#!/bin/bash
set -euo pipefail
test "$(uname -m)" = arm64
test "$(node -p process.arch)" = arm64
work="${1:?Pass the staging directory}"
mkdir -p "$work/output"
node scripts/desktop.mjs release "$work/arm64"
pnpm build:cli
test "$(dist/cli/bin/node -p process.arch)" = arm64
COPYFILE_DISABLE=1 tar -czf "$work/output/flowx-cli-darwin-arm64.tar.gz" -C dist cli
