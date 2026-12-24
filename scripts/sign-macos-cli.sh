#!/bin/bash
# Tauri copies macOS.files into Resources without signing the nested binaries.
set -euo pipefail
umask 077
work="$(mktemp -d "${RUNNER_TEMP:?}/flowx-sign.XXXXXX")"
keychain="$work/signing.keychain-db"
cleanup() {
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain"; fi
  rm -f "$work/signing.p12"
  rmdir "$work"
}
trap cleanup EXIT

password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
printf '%s' "${APPLE_CERTIFICATE:?}" | base64 -D > "$work/signing.p12"
security import "$work/signing.p12" -k "$keychain" -x -T /usr/bin/codesign -P "${APPLE_CERTIFICATE_PASSWORD:?}" >/dev/null
rm "$work/signing.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null

sign() {
  codesign --force --timestamp --options runtime --keychain "$keychain" --sign "${APPLE_SIGNING_IDENTITY:?}" "$@"
}
sign dist/cli/plugins/flowx-app-tmm/native/*.node
sign --entitlements scripts/node.entitlements.plist dist/cli/bin/node
