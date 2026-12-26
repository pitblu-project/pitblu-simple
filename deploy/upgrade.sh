#!/usr/bin/env bash
set -euo pipefail
(( $# == 0 )) || { printf 'Usage: sudo bash deploy/upgrade.sh\n' >&2; exit 1; }
exec bash "$(dirname -- "$0")/install.sh" --upgrade
