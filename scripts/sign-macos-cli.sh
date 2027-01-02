#!/bin/bash
set -euo pipefail
source scripts/macos-signing.sh
app="$stage/arm64/Flowx.app"
cli="$app/Contents/Resources/cli"
addon="$app/Contents/Resources/flowx-mac.node"
pty="$cli/node_modules/node-pty/prebuilds/darwin-arm64"
chmod -R a+rX "$app"
sign "$pty/pty.node"
sign "$pty/spawn-helper"
sign "$cli/node_modules/@esbuild/darwin-arm64/bin/esbuild"
sign "$addon"
frameworks="$app/Contents/Frameworks"
electron="$frameworks/Electron Framework.framework/Versions/A"
for binary in "$electron"/Libraries/*.dylib "$electron"/Helpers/* "$frameworks/Squirrel.framework/Versions/A/Resources/ShipIt"; do
  sign "$binary"
done
for bundle in "$frameworks"/*.framework; do sign "$bundle"; done
for helper in "$frameworks"/*.app; do sign --entitlements scripts/node.entitlements.plist "$helper"; done
sign --entitlements scripts/node.entitlements.plist "$app"
codesign --verify --strict --deep "$app"
for path in "$app" "$addon" "$cli/node_modules/@esbuild/darwin-arm64/bin/esbuild" "$frameworks/Squirrel.framework/Versions/A/Resources/ShipIt"; do
  codesign -dvvv "$path" 2>&1 | grep -Fx "TeamIdentifier=$team" >/dev/null
done
test "$(lipo -archs "$app/Contents/MacOS/flowx")" = arm64
test ! -e "$cli/bin/node"
test "$(env -i PATH=/usr/bin:/bin ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/flowx" -p process.arch)" = arm64
test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$(node -p 'require("./package.json").version')"
chmod -R a+rX "$app"
ditto -c -k --keepParent "$app" "$stage/arm64/Flowx.zip"
