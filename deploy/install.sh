#!/bin/sh
# Run on the target Pi: sudo sh deploy/install.sh
set -eu
[ "$(id -u)" -eq 0 ] || { echo 'Run with sudo.' >&2; exit 1; }
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
command -v python3 >/dev/null
command -v systemctl >/dev/null
if [ ! -f /etc/systemd/system/pitblu-simple.service ]; then
    if ss -ltn | awk '{print $4}' | grep -Eq ':8088$'; then
        echo 'Port 8088 is occupied; no changes made.' >&2
        exit 1
    fi
fi
install -d -m 0755 /opt/pitblu-simple /opt/pitblu-simple/static
install -d -m 0700 /etc/pitblu-simple
install -m 0644 "$source_dir/pitblu_simple.py" /opt/pitblu-simple/
install -m 0644 "$source_dir"/static/* /opt/pitblu-simple/static/
if [ ! -f /etc/pitblu-simple/environment ]; then
    install -m 0600 "$source_dir/deploy/environment.example" /etc/pitblu-simple/environment
fi
install -m 0644 "$source_dir/deploy/pitblu-simple.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable pitblu-simple.service
systemctl restart pitblu-simple.service
systemctl is-active pitblu-simple.service
echo 'Installed. Verify /api/state reports LIVE and physical probe readings.'
