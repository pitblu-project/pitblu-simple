# Raspberry Pi deployment — 30 October 2026

The dashboard is installed and reachable over the LAN:

- URL: http://192.168.1.206:8088 (also http://192.168.1.202:8088).
- Host: `pitblu`, Debian ARM64 Raspberry Pi, Python 3.13.5.
- Runtime: `/opt/pitblu-simple`, source copy: `/home/john/pitblu-simple`.
- Service: `pitblu-simple.service`, active/running and enabled at boot.
- Identity: systemd dynamic, unprivileged `pitblu-simple` user.
- Recovery: `Restart=always`, three-second restart delay.
- Ordering: starts after network-online and pitblu-core; tolerates late core startup.
- Configuration: `/etc/pitblu-simple/environment`, root-only directory 0700/file 0600.

Core integration uses `http://127.0.0.1:8080`, its existing authorised application
credential, and the registered device `igrill-v202-cd09`. Credentials were copied
on the Pi directly between protected environment files, never into this repository
or browser assets. Core configuration, credentials and device ownership were not
changed. The only upstream requests are:

- `GET /api/v1/events/stream` for SSE updates.
- `GET /api/v1/devices` for discovery/validation.
- `GET /api/v1/devices/igrill-v202-cd09/probes` for reconciliation.

Core probe numbers 1–4 map to the four fixed panel positions. Each panel has a
separate rolling, in-memory 60-minute history. Browser reload retains server-side
history; service restart clears it.

## Checks performed

- All seven backend tests passed on the Pi using Python 3.13.5, including actual
  HTTP/SSE fixture disconnect/reconnect, REST reconciliation, probe mapping,
  timestamp ordering/deduplication, freshness, history rollover and refresh.
- `systemd-analyze verify` accepted the service unit.
- The Pi's `/api/state` reported an authenticated live core connection and four
  stable probe positions.
- A separate Windows LAN machine received HTTP 200 from the dashboard and read
  its state API.
- Headless Edge opened the actual deployed LAN dashboard at desktop 1440×900,
  tablet 1024×768 and mobile 390×844 sizes. All four panels displayed safely;
  no clipped temperatures, horizontal overflow, desktop scrolling, JavaScript
  errors or external runtime requests were observed. Reload passed.
- Desktop and mobile deployed screenshots were visually inspected. Earlier
  isolated fixtures also validated graph rendering, missing readings, formatting
  and automatic browser connection recovery at five viewport sizes.
- Deliberately terminating only the dashboard's main process caused systemd to
  restart it with a new PID and restore its live core connection automatically.
- pitblu-core and pitblu-app remained active with unchanged PIDs and service
  activation timestamps throughout deployment and recovery testing.

## Deferred acceptance

The iGrill was in core reconnect backoff with no probe readings during deployment.
John chose to deploy now and verify live probes later. No real temperature was
observed or claimed; production displays `--.-°C` and empty graphs, without fixture
data. Power on the registered iGrill with probes attached, leave it in range of
the Pi, and confirm each panel updates and its graph grows. Refresh, then unplug
and reconnect a probe to verify clearing, gaps and recovery with real hardware.

The unit is enabled at boot and its dependency ordering is verified. The Pi was
not rebooted, to avoid interrupting existing services; actual post-reboot startup
remains a check for the next suitable maintenance window.

## Operations

```
sudo systemctl restart pitblu-simple
sudo systemctl status pitblu-simple --no-pager
sudo journalctl -u pitblu-simple -f
```

The runtime contains no new Python package dependencies. See README.md for
update, uninstall and general installation details.

## Shared editable names — 30 October 2026

Probe headings now support inline editing. Names are shared through the server's
existing state polling, saved atomically in
`/var/lib/pitblu-simple/probe-names.json` and preserved by systemd's protected
`StateDirectory=pitblu-simple`. No database was added. Core remains read-only;
labels do not change physical probe identity or numbering.

All twelve backend tests passed locally and on the Pi. Browser checks covered
two concurrent viewers, reload, Enter/blur save, Escape cancel, long names,
failed-save feedback and default reset. On the deployed LAN dashboard, a name
edited in a desktop browser appeared in a separate mobile browser and survived
reload. Its JSON file was confirmed mode 0600, and the name survived an actual
service restart. The temporary capitalization change used for verification was
restored. Deployed desktop/mobile screenshots were inspected. Core and pitblu-app
remained active with unchanged process IDs and activation timestamps.

## Chart axes — 30 October 2026

Temperature axes now start at 0°C and auto-size only their upper limit, with
headroom and no negative axis labels. Below-zero observations remain unchanged
in telemetry and are clipped outside the graph's displayed range. Time retains
the rolling 60-minute window with fixed 15-minute local clock ticks (`:00`,
`:15`, `:30`, `:45`), shared across all four graphs.

The browser suite passed at five viewport sizes, including zero, empty,
negative-only, normal and high-temperature fixtures, clock tick stability as
time advances, and existing editing/reconnection behaviours. Deployed LAN
desktop/mobile checks verified all four zero baselines and quarter-hour labels;
screenshots were inspected. Only the JavaScript asset was replaced, with its
hash verified against source. The dashboard PID was unchanged, preserving
in-memory history; core and pitblu-app remained active.

## Header branding — 30 October 2026

The page heading and browser title are now `PITBLU SIMPLE DASHBOARD`. The existing
Pitblu header logo was copied unchanged from pitblu-app's
`frontend/public/pitblu-header-logo.png` and is served locally as a PNG. No image
generation, image modification or external asset dependency was introduced.

All twelve backend tests passed locally and on the Pi. The full browser suite
verified the logo, title and non-overlapping header at five viewport sizes.
Deployed LAN browser checks passed at desktop, mobile and narrow mobile sizes,
with no JavaScript errors or external requests. Screenshots were inspected.
The dashboard service was restarted to enable its new image route, retaining
saved probe names. Core and pitblu-app stayed active with unchanged PIDs.
