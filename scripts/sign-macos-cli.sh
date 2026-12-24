#!/bin/bash
# Source in the release job so the same disposable keychain signs the whole app.
set -euo pipefail
umask 077
stage=setup
work="$(mktemp -d "${RUNNER_TEMP:?}/flowx-sign.XXXXXX")"
keychain="$work/signing.keychain-db"
cleanup() {
  local result=$?
  trap - EXIT
  set +e
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain" >/dev/null 2>&1; fi
  rm -f "$work/signing.p12" "$work/import.p12"
  rmdir "$work"
  if [[ $result != 0 ]]; then echo "::error::Desktop release failed during $stage." >&3; fi
  exit "$result"
}
trap cleanup EXIT
stage="temporary keychain setup"
password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
stage="certificate decoding"
printf '%s' "${APPLE_CERTIFICATE:?}" | /usr/bin/base64 -D > "$work/signing.p12"
test -s "$work/signing.p12"
unset APPLE_CERTIFICATE
stage="certificate import"
import_identity() {
  security import "$1" -k "$keychain" -f pkcs12 -T /usr/bin/codesign -T /usr/bin/security -P "$2"
}
if ! import_identity "$work/signing.p12" "${APPLE_CERTIFICATE_PASSWORD:?}"; then
  # Normalize PKCS#12 for Security.framework. The intermediate material stays in a pipe.
  stage="PKCS12 re-encoding"
  ossl="$(brew --prefix openssl@3)/bin/openssl"
  export FLOWX_IMPORT_PASSWORD="$(openssl rand -hex 32)"
  "$ossl" pkcs12 -legacy -in "$work/signing.p12" -passin env:APPLE_CERTIFICATE_PASSWORD -nodes |
    "$ossl" pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout env:FLOWX_IMPORT_PASSWORD -out "$work/import.p12"
  stage="normalized certificate import"
  import_identity "$work/import.p12" "$FLOWX_IMPORT_PASSWORD"
  unset FLOWX_IMPORT_PASSWORD
fi
rm -f "$work/signing.p12" "$work/import.p12"
unset APPLE_CERTIFICATE_PASSWORD
stage="codesign key access"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain"
unset password
stage="Developer ID and team check"
fingerprint="$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application: / { print $2 }')"
[[ "$fingerprint" =~ ^[0-9A-Fa-f]{40}$ ]]
security find-identity -v -p codesigning "$keychain" | grep -F "$fingerprint" | grep -F "(${APPLE_TEAM_ID:?})"
security find-identity -v -p codesigning "$keychain" | grep -F "$fingerprint" | grep -F "${APPLE_SIGNING_IDENTITY:?}"
sign() {
  local label="$1" file="$2"
  shift 2
  stage="$label signing"
  test -f "$file"
  for attempt in 1 2 3; do
    if codesign --force --timestamp --options runtime --sign "$fingerprint" "$@" "$file"; then break; fi
    if [[ $attempt == 3 ]]; then return 1; fi
    sleep 4
  done
  stage="$label verification"
  codesign --verify --strict "$file"
  codesign -dvvv "$file" 2>&1 | grep -Fx "TeamIdentifier=$APPLE_TEAM_ID"
}
sign TMM dist/cli/plugins/flowx-app-tmm/native/im-ffi-node.darwin-arm64.node
sign Node dist/cli/bin/node --entitlements scripts/node.entitlements.plist
stage="application signing and notarization"
