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
# Only the released bundle has the Developer ID signatures and notarization ticket.
frameworks="$app/Contents/Frameworks"
pty="$app/Contents/Resources/cli/node_modules/node-pty/prebuilds/darwin-arm64"
team=""
for file in "$app" "$frameworks/Electron Framework.framework" "$frameworks/Squirrel.framework" \
  "$app/Contents/Resources/flowx-mac.node" "$pty/pty.node" "$pty/spawn-helper" \
  "$app/Contents/Resources/cli/node_modules/@esbuild/darwin-arm64/bin/esbuild"; do
  codesign --verify --strict "$file"
  details="$(codesign -dvvv "$file" 2>&1)"
  id="$(sed -nE 's/^TeamIdentifier=([A-Z0-9]{10})$/\1/p' <<< "$details")"
  if [[ -z "$id" || ( -n "$team" && "$team" != "$id" ) ]] ||
    ! grep -q '^Authority=Developer ID Application:' <<< "$details" ||
    ! grep -q '^Timestamp=' <<< "$details" || ! grep -Fq '(runtime)' <<< "$details"; then
    echo "Unexpected release signature: $file" >&2
    exit 1
  fi
  team="$id"
done
xcrun stapler validate "$app"
FLOWX_DESKTOP_APP="$app" node --test tests/cli-build.test.ts
