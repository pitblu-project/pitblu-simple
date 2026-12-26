#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/common.sh"
require_root
require_node

(( $# <= 1 )) || abort 'Usage: sudo bash deploy/backup.sh [backup-directory]'
backup_root=${1:-$app_home/backups}
umask 077
mkdir -p -- "$backup_root"
backup_dir=$(mktemp -d "$backup_root/pitblu-simple-$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
chmod 0700 -- "$backup_dir"

if [[ -f "$state_dir/state.sqlite3" ]]; then
  env -i PATH="$runtime_path" node --input-type=module - "$state_dir/state.sqlite3" "$backup_dir/state.sqlite3" <<'JS'
import { DatabaseSync } from 'node:sqlite';

const database = new DatabaseSync(process.argv[2], { readOnly: true });
database.exec('PRAGMA busy_timeout = 5000');
database.prepare('VACUUM INTO ?').run(process.argv[3]);
database.close();
JS
  chmod 0600 -- "$backup_dir/state.sqlite3"
fi
for filename in app.env core-token operator-code environment; do
  if [[ -f "$config_dir/$filename" ]]; then
    install -m 0600 -- "$config_dir/$filename" "$backup_dir/$filename"
  fi
done
if [[ -f "$state_dir/probe-names.json" ]]; then
  install -m 0600 -- "$state_dir/probe-names.json" "$backup_dir/probe-names.json"
fi
if [[ -f "$unit_file" ]]; then
  install -m 0600 -- "$unit_file" "$backup_dir/pitblu-simple.service"
fi
printf 'Backup created: %s\n' "$backup_dir"
