#!/usr/bin/env bash

readonly app_name=pitblu-simple
readonly app_home=/opt/pitblu-simple
readonly runtime_path=/opt/pitblu-simple/runtime/bin:/usr/local/bin:/usr/bin:/bin
readonly config_dir=/etc/pitblu-simple
readonly state_dir=/var/lib/pitblu-simple
readonly unit_file=/etc/systemd/system/pitblu-simple.service
readonly deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
readonly project_dir=$(dirname -- "$deploy_dir")

abort() {
  printf '%s\n' "$*" >&2
  exit 1
}

require_root() {
  (( EUID == 0 )) || abort 'Run this script with sudo.'
}

lock_deployment() {
  exec 9> /run/lock/pitblu-simple.lock
  flock -n 9 || abort 'Another Pitblu Simple deployment operation is running.'
}

require_node() {
  env -i PATH="$runtime_path" node --input-type=module -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 13)) process.exit(1);
    await import("node:sqlite");
  ' || abort 'Install Node.js 22.13 or newer on the system PATH or use deploy/install-runtime.sh before installing.'
}

copy_release() {
  local target=$1 runtime_file
  mkdir -p -- "$target/server" "$target/deploy"
  cp -R -- "$project_dir/dist" "$target/"
  for runtime_file in index.mjs gateway.mjs store.mjs; do
    cp -- "$project_dir/server/$runtime_file" "$target/server/"
  done
  cp -- "$deploy_dir/"*.sh "$deploy_dir/$app_name.service" "$deploy_dir/app.env.example" "$deploy_dir/legacy-settings.py" "$target/deploy/"
  for runtime_file in README.md DEPLOYMENT.md CONFIGURATION.md ASSET-LICENSES.md; do
    if [[ -f "$project_dir/$runtime_file" ]]; then cp -- "$project_dir/$runtime_file" "$target/"; fi
  done
}

point_release() {
  local name=$1 release=$2
  local scratch
  scratch=$(mktemp -d "$app_home/.link.XXXXXXXX")
  ln -s -- "$release" "$scratch/link"
  mv -Tf -- "$scratch/link" "$app_home/$name"
  rmdir -- "$scratch"
}

service_ready() {
  env -i PATH="$runtime_path" node --input-type=module - "$config_dir/app.env" <<'JS'
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const config = parseEnv(readFileSync(process.argv[2], 'utf8'));
let host = config.HOST || '127.0.0.1';
const port = config.PORT || 8088;
if (host === '0.0.0.0') host = '127.0.0.1';
if (host === '::') host = '::1';
if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`;
const origin = `http://${host}:${port}`;
for (let attempt = 0; attempt < 20; attempt += 1) {
  try {
    const response = await fetch(`${origin}/api/state`, { signal: AbortSignal.timeout(1000) });
    const state = response.ok ? await response.json() : null;
    if (typeof state?.version === 'string' && Array.isArray(state.probes)) process.exit(0);
  } catch {}
  await new Promise(resolve => setTimeout(resolve, 500));
}
process.exit(1);
JS
}
