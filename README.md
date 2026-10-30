# pitblu-simple

Four fixed Celsius probe instruments and rolling 60-minute graphs for a Weber
iGrill 2 already managed by pitblu-core. Black background, white Courier text,
no application login, settings, database, build step or cloud dependencies.

Installed Pi URL and validation: [deployment record](DEPLOYMENT.md).

Click a probe heading to rename it. Press Enter or click away to save, or Escape
to cancel. Everyone viewing the page sees the shared name on the next update.
Names accept up to 40 characters; saving an empty name restores `PROBE 01`–`04`.
Names are dashboard labels only; the physical probe mapping remains unchanged.
Any LAN viewer can edit them. Concurrent edits to one label use the last save.
Save failures are shown inline and keep the editor open for retry.

Names persist across browser reloads and service restarts in a small JSON file,
not a database. Systemd stores it in `/var/lib/pitblu-simple/probe-names.json`
using its protected state directory. Local runs use `data/probe-names.json`;
`PITBLU_SIMPLE_NAMES_FILE` can override the path. Temperature history stays in
memory. Updates preserve saved labels; a corrupt names file is left intact and
reported at startup rather than silently reset.

## Architecture and core integration

Python 3.11+ standard library server; static HTML/CSS/JavaScript Canvas frontend.
The browser uses same-origin `GET /api/state` once per second. One server-side
consumer reads core SSE `GET /api/v1/events/stream`, first opening the stream and
then reconciling `GET /api/v1/devices` and
`GET /api/v1/devices/{deviceId}/probes` on each connection. All core requests are
GET; no Bluetooth, pairing, device lifecycle or configuration writes occur.
Bearer credentials stay in the service environment and never reach the browser.

Core has current state and a small recent-event buffer, not a 60-minute history
API. This service maintains bounded memory history (maximum 14,400 points per
probe), shared across browsers and preserved through page refresh. Restarting the
service loses history. No database or browser storage is used.

Exactly one registered core device is selected automatically and remains pinned
for that process. With multiple devices, set `PITBLU_SIMPLE_DEVICE` at deployment;
the service refuses ambiguous selection. Core probe numbers 1–4 map directly to
PROBE 01–04; missing probes never shift panels. Only `source: physical` readings
are accepted. Simulated core data never appears in production.

Observations use source UTC timestamps (timezone required), sorted and deduplicated
by timestamp. The browser displays local clock time. Delayed observations populate
history without replacing newer readings. Unavailable events and transport losses
insert gaps; intervals of 15 seconds or more are also drawn as gaps. Readings
expire after 15 seconds, matching core's default telemetry freshness. If the
installed core uses a different freshness policy, review this threshold before
deployment. SSE reconnect uses 1–30 second exponential backoff and REST
reconciliation; no replay is assumed. History continues to roll while offline.

Charts always start at 0°C, with a padded, automatically sized upper limit.
Below-zero samples remain unchanged in telemetry but fall outside the graph's
display range. The horizontal axis keeps a rolling 60-minute window, with fixed
15-minute clock ticks at `:00`, `:15`, `:30` and `:45` in the browser's local time.

## Local run

```
python -m venv .venv
.venv/bin/python pitblu_simple.py
```

Windows: `.venv\Scripts\python.exe pitblu_simple.py`. No pip installation needed.
Default URL: `http://localhost:8088`. Default core: `http://127.0.0.1:8080`.
Set server environment variables `PITBLU_CORE_URL`, `PITBLU_CORE_TOKEN`,
`PITBLU_SIMPLE_DEVICE`, `PITBLU_SIMPLE_BIND` or `PITBLU_SIMPLE_PORT` only as needed.
Keep tokens out of command history and source control.

## Raspberry Pi deployment

Inspect the installed core service (`systemctl cat pitblu-core`) and its protected
configuration to determine its actual loopback API URL and authentication. Reuse
an existing authorised core credential without printing it. Do not disable core
authentication, create a second Bluetooth connection, or change core configuration.

Create `/etc/pitblu-simple/environment` as root (directory mode 0700, file mode
0600), based on `deploy/environment.example`, with the actual core URL and token
when required. The service defaults to loopback core port 8080; these defaults
are not a substitute for inspecting the target installation. Then from this repo:

```
sudo sh deploy/install.sh
curl -fsS http://127.0.0.1:8088/api/state
systemctl is-enabled pitblu-simple
systemctl is-active pitblu-simple
```

The installer copies only this application's files to `/opt/pitblu-simple`,
preserves its existing environment file, and installs `pitblu-simple.service`.
The systemd service uses an unprivileged dynamic user, starts after core/network,
is enabled at boot, and restarts after failure. It tolerates core starting later.
The default listener is `0.0.0.0:8088`: use `http://<pi-lan-address>:8088` from a LAN
browser. No firewall changes are made. This deliberately unauthenticated,
dashboard exposes temperatures and editable labels to LAN clients; do not expose it to the
internet. Installation does not restart or modify pitblu-core or pitblu-app.

Operations:

```
sudo systemctl restart pitblu-simple
sudo journalctl -u pitblu-simple -f
```

Update: pull this repository, run tests, then rerun the installer. Uninstall:
`sudo systemctl disable --now pitblu-simple`, remove only
`/etc/systemd/system/pitblu-simple.service`, `/opt/pitblu-simple` and
`/etc/pitblu-simple`, then `sudo systemctl daemon-reload`. Saved labels are retained
under `/var/lib/pitblu-simple` (systemd may back this with `/var/lib/private`);
remove that application's state separately only if you want to discard them.
Core and app data remain
untouched. Reboot acceptance must verify actual post-boot availability; enabling
the unit alone does not prove a reboot test occurred.

## Tests and manual acceptance

```
.venv/bin/python -m unittest discover -s tests -v
node --check static/dashboard.js
```

Optional browser checks need development-only Playwright and an installed Edge
browser: `node tests/browser.cjs`. Set `PLAYWRIGHT_MODULE` to an existing module
path if necessary; `BROWSER_CHANNEL` may select another installed Chromium channel.
Screenshots go into ignored `artifacts/`. This runner starts a separate loopback
fixture process; fixture data is never injected into a production service.

On the actual Pi, verify core remains active, compare physical temperatures with
core by probe number, watch each graph grow, refresh, unplug/reconnect a probe,
and confirm gaps and cleared current readings. Check LAN access on another
device and confirm startup after a scheduled reboot. Do not restart core or
reboot during a cook just to test this dashboard.
