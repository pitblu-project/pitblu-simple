#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/common.sh"
require_root
require_node
lock_deployment

if [[ $# == 1 && $1 == '--legacy' ]]; then
  [[ -L "$app_home/current" && -L "$app_home/legacy" && -f "$app_home/pitblu_simple.py" ]] ||
    abort 'The original Python release and its protected backup are required.'
  legacy=$(readlink -f -- "$app_home/legacy")
  [[ "$legacy" == "$app_home/backups/"* && -f "$legacy/pitblu-simple.service" && -f "$config_dir/environment" ]] ||
    abort 'The original service unit or configuration is missing.'
  bash "$deploy_dir/backup.sh"
  current=$(readlink -f -- "$app_home/current")
  install -m 0644 -- "$legacy/pitblu-simple.service" "$unit_file"
  systemctl daemon-reload
  if systemctl restart "$app_name" && systemctl is-active --quiet "$app_name"; then
    unlink -- "$app_home/current"
    printf 'Restored the legacy Pitblu Simple service. The newer cook database is retained.\n'
    exit 0
  fi
  install -m 0644 -- "$current/deploy/$app_name.service" "$unit_file"
  systemctl daemon-reload
  systemctl restart "$app_name" || true
  abort 'Legacy rollback failed. Restored the new unit.'
fi

(( $# == 0 )) || abort 'Usage: sudo bash deploy/rollback.sh [--legacy]'
[[ -L "$app_home/current" && -L "$app_home/previous" ]] || abort 'Current and previous release pointers are required.'
current=$(readlink -f -- "$app_home/current")
previous=$(readlink -f -- "$app_home/previous")
[[ -f "$previous/server/index.mjs" && -f "$previous/deploy/$app_name.service" ]] || abort 'The previous release files are unavailable.'
bash "$deploy_dir/backup.sh"

point_release current "$previous"
install -m 0644 -- "$previous/deploy/$app_name.service" "$unit_file"
systemctl daemon-reload
if systemctl restart "$app_name" && service_ready && systemctl is-active --quiet "$app_name"; then
  point_release previous "$current"
  printf 'Pitblu Simple is running the previous release.\n'
else
  point_release current "$current"
  install -m 0644 -- "$current/deploy/$app_name.service" "$unit_file"
  systemctl daemon-reload
  systemctl restart "$app_name" || true
  abort 'Rollback failed its startup check. Restored the original release pointer.'
fi
