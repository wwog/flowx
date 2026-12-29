#!/bin/bash
# Never modify the user's keychain search list or pass signing credentials to a build.
set -euo pipefail
set +x
umask 077
stage="${1:?Pass the staging directory}"
keydir="$(mktemp -d "${TMPDIR:-/tmp}/flowx-sign.XXXXXX")"
keychain="$keydir/signing.keychain-db"
cert="$PWD/signing-local/Flowx.p12"
temporary_cert=false
cleanup() {
  if [[ "$temporary_cert" == true ]]; then unlink "$cert"; fi
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain" >/dev/null; fi
  if [[ -f "$keydir/import.p12" ]]; then unlink "$keydir/import.p12"; fi
  rmdir "$keydir"
}
trap cleanup EXIT
password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  : "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_TEAM_ID:?}" "${APPLE_SIGNING_IDENTITY:?}"
  mkdir signing-local
  temporary_cert=true
  printf '%s' "$APPLE_CERTIFICATE" | /usr/bin/base64 -D > "$cert"
  p12pass="$APPLE_CERTIFICATE_PASSWORD"
  unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
else
  p12pass="$(security find-generic-password -s Flowx-Developer-ID-P12 -w)"
fi
if ! security import "$cert" -k "$keychain" -f pkcs12 -T /usr/bin/codesign -T /usr/bin/security -P "$p12pass" >/dev/null 2>&1; then
  echo 'Normalizing certificate for macOS'
  FLOWX_P12_PASS="$p12pass" openssl pkcs12 -legacy -in "$cert" -passin env:FLOWX_P12_PASS -nodes |
    FLOWX_TMP_PASS="$password" openssl pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout env:FLOWX_TMP_PASS -out "$keydir/import.p12"
  security import "$keydir/import.p12" -k "$keychain" -f pkcs12 -T /usr/bin/codesign -T /usr/bin/security -P "$password" >/dev/null
fi
unset p12pass
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
unset password
fingerprint="$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application: / { print $2 }')"
[[ "$fingerprint" =~ ^[0-9A-Fa-f]{40}$ ]]
team="$(security find-identity -v -p codesigning "$keychain" | sed -nE 's/.*Developer ID Application: .*\(([A-Z0-9]{10})\)".*/\1/p')"
[[ "$team" =~ ^[A-Z0-9]{10}$ ]]
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  [[ "$team" == "$APPLE_TEAM_ID" ]]
  security find-identity -v -p codesigning "$keychain" | grep -F "$fingerprint" | grep -F -- "$APPLE_SIGNING_IDENTITY" >/dev/null
fi
sign() {
  for attempt in 1 2 3; do
    if codesign --force --timestamp --options runtime --keychain "$keychain" --sign "$fingerprint" "$@"; then return; fi
    if [[ $attempt == 3 ]]; then return 1; fi
    sleep 4
  done
}
for arch in arm64 x64; do
  app="$stage/$arch/Flowx.app"
  chmod -R a+rX "$app"
  binary="$app/Contents/Resources/cli/bin/node"
  plist=scripts/node.entitlements.plist
  if [[ "$arch" == x64 ]]; then plist=scripts/node-x64.entitlements.plist; fi
  pty="$app/Contents/Resources/cli/node_modules/node-pty/prebuilds/darwin-$arch"
  sign "$pty/pty.node"
  sign "$pty/spawn-helper"
  sign --entitlements "$plist" "$binary"
  test "$(env -i PATH=/usr/bin:/bin "$binary" -p process.arch)" = "$arch"
  sign "$app"
  codesign --verify --strict --deep "$app"
  test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$(node -p 'require("./package.json").version')"
  for path in "$app" "$binary"; do
    codesign -dvvv "$path" 2>&1 | grep -Fx "TeamIdentifier=$team" >/dev/null
  done
  chmod -R a+rX "$app"
  ditto -c -k --keepParent "$app" "$stage/$arch/Flowx.zip"
  echo "Signed $arch"
done
