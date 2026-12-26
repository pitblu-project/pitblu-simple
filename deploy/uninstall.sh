#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/common.sh"
require_root
lock_deployment

(( $# == 0 )) || abort 'Usage: sudo bash deploy/uninstall.sh'
if [[ -f "$unit_file" ]]; then
  systemctl stop "$app_name"
  if systemctl is-enabled --quiet "$app_name"; then systemctl disable "$app_name"; fi
  rm -f -- "$unit_file"
  systemctl daemon-reload
fi
for pointer in current previous; do
  if [[ -L "$app_home/$pointer" ]]; then unlink -- "$app_home/$pointer"; fi
done
for installed in releases runtime; do
  if [[ -d "$app_home/$installed" && ! -L "$app_home/$installed" ]]; then
    target=$(realpath -- "$app_home/$installed")
    [[ "$target" == "/opt/pitblu-simple/$installed" ]] || abort 'Installed directory resolves outside its expected path.'
    rm -rf -- "$target"
  fi
done
printf 'Service uninstalled. Cooks, settings, credentials and backups are retained.\n'
