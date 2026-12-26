#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/common.sh"
require_root
require_node
lock_deployment

mode=${1:-}
if [[ $mode != '' && $mode != '--upgrade' && $mode != '--from-legacy' ]] || (( $# > 1 )); then
  abort 'Usage: sudo bash deploy/install.sh [--upgrade | --from-legacy]'
fi
[[ -f "$project_dir/dist/index.html" && -f "$project_dir/server/index.mjs" ]] ||
  abort 'No production build found. Run npm ci and npm run build on a development machine or use a release archive.'

if [[ -L "$app_home/current" && $mode != '--upgrade' ]]; then
  abort 'Pitblu Simple is already installed. Use deploy/upgrade.sh from the new release.'
fi
if [[ ! -L "$app_home/current" && $mode == '--upgrade' ]]; then
  abort 'No current release found. Use deploy/install.sh for a first installation.'
fi
legacy=0
if [[ ! -L "$app_home/current" && -f "$unit_file" ]]; then
  [[ $mode == '--from-legacy' && -f "$app_home/pitblu_simple.py" && -f "$config_dir/environment" ]] ||
    abort 'Existing installation found. Use --from-legacy for the managed Python version.'
  legacy=1
elif [[ $mode == '--from-legacy' ]]; then
  abort 'The legacy Pitblu Simple service was not found.'
fi

umask 022
install -d -m 0755 -- "$app_home" "$app_home/releases"
install -d -m 0700 -- "$config_dir"

if (( legacy )); then
  legacy_backup=$(bash "$deploy_dir/backup.sh" "$app_home/backups")
  legacy_backup=${legacy_backup#Backup created: }
  printf 'Legacy backup: %s\n' "$legacy_backup"
  systemd-run --quiet --wait --pipe --collect --property="EnvironmentFile=$config_dir/environment" \
    /usr/bin/python3 "$deploy_dir/legacy-settings.py" "$config_dir"
  point_release legacy "$legacy_backup"
fi

if [[ ! -f "$config_dir/app.env" ]]; then
  install -m 0600 -- "$deploy_dir/app.env.example" "$config_dir/app.env"
fi
if [[ ! -e "$config_dir/core-token" ]]; then
  install -m 0600 /dev/null "$config_dir/core-token"
fi
if [[ ! -e "$config_dir/operator-code" ]]; then
  env -i PATH="$runtime_path" node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log(randomBytes(24).toString("base64url"))' |
    (umask 077; cat > "$config_dir/operator-code")
fi

old_release=""
if [[ -L "$app_home/current" ]]; then
  old_release=$(readlink -f -- "$app_home/current")
  bash "$deploy_dir/backup.sh" "$app_home/backups"
fi

release_dir=$(mktemp -d "$app_home/releases/$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
chmod 0755 -- "$release_dir"
copy_release "$release_dir"
chmod -R u=rwX,go=rX -- "$release_dir"

previous_unit="$release_dir/previous.service"
if [[ -f "$unit_file" ]]; then install -m 0600 -- "$unit_file" "$previous_unit"; fi
install -m 0644 -- "$deploy_dir/$app_name.service" "$unit_file"
point_release current "$release_dir"
systemctl daemon-reload
if systemctl restart "$app_name" && service_ready && systemctl is-active --quiet "$app_name"; then
  systemctl enable "$app_name"
  if [[ -n "$old_release" ]]; then point_release previous "$old_release"; fi
  printf 'Pitblu Simple is running. Configuration: %s/app.env\n' "$config_dir"
else
  systemctl stop "$app_name" || true
  if [[ -n "$old_release" ]]; then
    point_release current "$old_release"
    if [[ -f "$previous_unit" ]]; then install -m 0644 -- "$previous_unit" "$unit_file"; fi
    systemctl daemon-reload
    systemctl start "$app_name" || true
    abort "New release did not start. Restored the previous release pointer. Inspect: sudo journalctl -u $app_name -n 60"
  fi
  unlink -- "$app_home/current"
  if (( legacy )); then
    install -m 0644 -- "$previous_unit" "$unit_file"
    systemctl daemon-reload
    systemctl start "$app_name" || true
    abort "New release did not start. Restored the legacy service. Inspect: sudo journalctl -u $app_name -n 60"
  fi
  abort "Service did not start. Configuration and release files are retained. Inspect: sudo journalctl -u $app_name -n 60"
fi
