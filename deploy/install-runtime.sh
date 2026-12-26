#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/common.sh"
require_root
lock_deployment

(( $# == 2 )) || abort 'Usage: sudo bash deploy/install-runtime.sh NODE_ARCHIVE EXPECTED_SHA256'
[[ -f "$1" && "$2" =~ ^[a-fA-F0-9]{64}$ ]] || abort 'Supply a Node.js archive and its SHA-256 from the official distribution manifest.'
[[ $(uname -m) == aarch64 ]] || abort 'This runtime installer expects an ARM64 Raspberry Pi.'
archive=$(realpath -- "$1")
digest=$(sha256sum -- "$archive")
[[ ${digest%% *} == "${2,,}" ]] || abort 'Node.js archive checksum does not match.'

umask 022
install -d -m 0755 -- "$app_home"
runtime=$(mktemp -d "$app_home/.runtime.XXXXXXXX")
trap 'if [[ -n "$runtime" ]]; then rm -rf -- "$runtime"; fi' EXIT
chmod 0755 -- "$runtime"
tar -xJf "$archive" -C "$runtime" --no-same-owner --no-same-permissions --wildcards --strip-components=1 'node-v*-linux-arm64/bin/node' 'node-v*-linux-arm64/LICENSE'
"$runtime/bin/node" --input-type=module -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (process.arch !== "arm64" || major < 22 || (major === 22 && minor < 13)) process.exit(1);
  await import("node:sqlite");
' || abort 'The extracted Node.js runtime is incompatible.'

if [[ -d "$app_home/runtime" && ! -L "$app_home/runtime" ]]; then
  [[ $(realpath -- "$app_home/runtime") == "$app_home/runtime" ]] || abort 'The existing runtime resolves outside the app.'
  install -d -m 0755 -- "$app_home/runtime/bin"
  install -m 0644 -- "$runtime/LICENSE" "$app_home/runtime/LICENSE"
  mv -Tf -- "$runtime/bin/node" "$app_home/runtime/bin/node"
else
  [[ ! -e "$app_home/runtime" && ! -L "$app_home/runtime" ]] || abort 'The app runtime path is already in use.'
  mv -T -- "$runtime" "$app_home/runtime"
  runtime=""
fi
printf 'Installed a private Node.js runtime at %s/runtime.\n' "$app_home"
