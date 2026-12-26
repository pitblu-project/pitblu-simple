#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/common.sh"

(( $# <= 1 )) || abort 'Usage: bash deploy/package.sh [output.tar.gz]'
[[ -f "$project_dir/dist/index.html" && -f "$project_dir/server/index.mjs" ]] || abort 'Run npm ci and npm run build before packaging.'
version=$(cd -- "$project_dir" && node -p 'require("./package.json").version')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([+-][a-zA-Z0-9.-]+)?$ ]] || abort 'Invalid release version in package.json.'

archive=${1:-"$project_dir/pitblu-simple-$version.tar.gz"}
[[ ! -e "$archive" ]] || abort 'An archive already exists at the destination.'
staging=$(mktemp -d)
partial=""
cleanup() {
  if [[ -n "$partial" ]]; then rm -f -- "$partial"; fi
  rm -rf -- "$staging"
}
trap cleanup EXIT
release="$staging/pitblu-simple-$version"
copy_release "$release"
partial=$(mktemp "$archive.XXXXXXXX")
tar -C "$staging" -czf - -- "pitblu-simple-$version" > "$partial"
mv -n -- "$partial" "$archive"
[[ ! -f "$partial" ]] || abort 'An archive already exists at the destination.'
partial=""
printf 'Created %s\n' "$archive"
