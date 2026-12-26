# Pitblu Simple configuration

The systemd service reads `/etc/pitblu-simple/app.env` and its protected credential files. A local Node.js run reads these settings from the environment.

| Setting | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Dashboard listen address. Use a fixed private address for direct LAN access. |
| `PORT` | `8088` | Dashboard port. |
| `PITBLU_CORE_URL` | `http://127.0.0.1:8080` | Allowed upstream gateway origin. |
| `PITBLU_CORE_ALLOWED_ORIGINS` | Empty | Additional exact origins permitted for server-side gateway settings. |
| `PITBLU_DB` | `data/state.sqlite3` | SQLite path. On the Pi the service uses `/var/lib/pitblu-simple/state.sqlite3`. |
| `PITBLU_DEFAULT_DEVICE` | Unassigned | Registered device used for all four slots on first setup. |
| `PITBLU_LEGACY_NAMES` | Unset | Initial four-name JSON migration source. Set by the Pi service. |
| `PITBLU_LAN_CONTROL` | Off | Allows control from the subnet of a specific assigned private IPv4 `HOST`. |
| `PITBLU_LOCAL_CONTROL` | Off | Allows control on a loopback-only development instance. |
| `PITBLU_SECURE_COOKIES` | Off | Enable for HTTPS-only viewer traffic. |

The systemd credential files are `core-token` and `operator-code`. A local invocation can supply `PITBLU_CORE_TOKEN_FILE` and `PITBLU_OPERATOR_CODE_FILE` pointing to protected files. Settings, sessions and alarms persist in the dashboard database. The rolling graph shows the last hour observed by the running service. A cook persists its own history across service restarts.

The gateway stays responsible for Bluetooth and probe freshness. The dashboard reads gateway configuration, registered devices, REST snapshots and the live SSE stream. The browser talks to the dashboard only.
