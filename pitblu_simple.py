"""Read-only pitblu-core dashboard. Python standard library only."""

import bisect
import json
import logging
import math
import os
import tempfile
import threading
import time
import unicodedata
from datetime import datetime
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

LOG = logging.getLogger("pitblu-simple")
WINDOW = 3600
FRESH = 15
STATIC = Path(__file__).parent / "static"


class ProbeNames:
    """Shared dashboard labels, independent of core device configuration."""

    def __init__(self, path=None):
        self.path = Path(path) if path else None
        self.lock = threading.Lock()
        self.names = [f"PROBE {i:02}" for i in range(1, 5)]
        if self.path and self.path.exists():
            saved = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(saved, list) or len(saved) != 4:
                raise ValueError("Invalid probe names file")
            self.names = [self.validate(i + 1, name) for i, name in enumerate(saved)]

    @staticmethod
    def validate(probe, name):
        if not isinstance(name, str):
            raise TypeError("Name must be text")
        if len(name) > 40 or any(unicodedata.category(c).startswith("C") for c in name):
            raise ValueError("Use up to 40 characters without control characters")
        return name.strip() or f"PROBE {probe:02}"

    def all(self):
        with self.lock:
            return list(self.names)

    def set(self, probe, name):
        if type(probe) is not int or not 1 <= probe <= 4:
            raise ValueError("Unknown probe")
        name = self.validate(probe, name)
        with self.lock:
            updated = list(self.names)
            updated[probe - 1] = name
            if self.path:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                temporary = None
                try:
                    with tempfile.NamedTemporaryFile(
                        mode="w", encoding="utf-8", dir=self.path.parent, delete=False
                    ) as output:
                        temporary = Path(output.name)
                        json.dump(updated, output, ensure_ascii=False)
                        output.flush()
                        os.fsync(output.fileno())
                    os.replace(temporary, self.path)
                finally:
                    if temporary and temporary.exists():
                        temporary.unlink()
            self.names = updated
        return name


def timestamp(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("timestamp requires timezone")
    return result.timestamp()


class Telemetry:
    def __init__(self, device=None):
        self.device = device
        self.lock = threading.RLock()
        self.status = "CONNECTING"
        self.history = [[] for _ in range(4)]
        self.latest = [None] * 4
        self.blocked = [0.0] * 4

    def add(self, probe, observed, value, now=None):
        now = time.time() if now is None else now
        if type(probe) is not int or not 1 <= probe <= 4:
            return
        if not math.isfinite(observed) or observed > now + 5 or observed < now - WINDOW:
            return
        if value is not None and (
            type(value) not in (int, float) or not math.isfinite(value)
        ):
            return
        with self.lock:
            i = probe - 1
            points = self.history[i]
            pos = bisect.bisect_left([p[0] for p in points], observed)
            point = [observed, value]
            if pos < len(points) and points[pos][0] == observed:
                points[pos] = point
            else:
                points.insert(pos, point)
            # Bounded even if a faulty source floods unique timestamps.
            self.history[i] = [p for p in points if p[0] >= now - WINDOW][-14400:]
            if self.latest[i] is None or observed >= self.latest[i][0]:
                self.latest[i] = point

    def unavailable(self, probes=range(1, 5), now=None):
        now = time.time() if now is None else now
        with self.lock:
            for probe in probes:
                self.blocked[probe - 1] = max(self.blocked[probe - 1], now)
                self.add(probe, now, None, now)

    def event(self, event):
        if not isinstance(event, dict) or not isinstance(event.get("data"), dict):
            raise TypeError("invalid event envelope")
        if event.get("deviceId") != self.device or event.get("source") != "physical":
            return
        observed = timestamp(event["observedAt"])
        kind, data = event["type"], event["data"]
        probe = event.get("probe")
        if kind == "probe.temperature":
            self.add(probe, observed, data.get("temperatureC"))
        elif kind == "probe.availability" and data.get("available") is False:
            self.add(probe, observed, None)
        elif (kind == "device.availability" and data.get("available") is False) or (
            kind == "device.connection"
            and data.get("state") not in ("polling", "connected")
        ):
            for p in range(1, 5):
                self.add(p, observed, None)

    def snapshot(self, now=None):
        now = time.time() if now is None else now
        with self.lock:
            probes = []
            for i in range(4):
                self.history[i] = [p for p in self.history[i] if p[0] >= now - WINDOW]
                point = self.latest[i]
                current = (
                    point[1]
                    if (
                        point
                        and self.status == "LIVE"
                        and 0 <= now - point[0] < FRESH
                        and point[0] > self.blocked[i]
                    )
                    else None
                )
                probes.append(
                    {
                        "probe": i + 1,
                        "temperatureC": current,
                        "history": list(self.history[i]),
                    }
                )
            return {
                "status": self.status,
                "now": now,
                "window": WINDOW,
                "probes": probes,
            }


class Core:
    def __init__(self, state, url, token=None):
        self.state, self.url = state, url.rstrip("/")
        self.headers = {"Authorization": "Bearer " + token} if token else {}
        self.stop = threading.Event()

    def request(self, path, timeout=10):
        return urlopen(Request(self.url + path, headers=self.headers), timeout=timeout)

    def reconcile(self):
        with self.request("/api/v1/devices") as response:
            devices = json.load(response)
        if self.state.device is None:
            # Never silently switch thermometer or mix multiple devices.
            if len(devices) != 1:
                raise ValueError(
                    "exactly one registered device required or set PITBLU_SIMPLE_DEVICE"
                )
            self.state.device = devices[0]["deviceId"]
        device = quote(self.state.device, safe="")
        with self.request(f"/api/v1/devices/{device}/probes") as response:
            probes = json.load(response)
        for probe in probes:
            value = probe.get("temperatureC")
            if (
                not probe.get("available")
                or not probe.get("fresh")
                or probe.get("source") != "physical"
            ):
                value = None
            self.state.add(probe["probe"], timestamp(probe["observedAt"]), value)

    def run(self):
        delay = 1
        while not self.stop.is_set():
            try:
                # Open stream first: buffer updates while REST reconciles after reconnect.
                with self.request("/api/v1/events/stream", timeout=90) as stream:
                    self.reconcile()
                    self.state.status = "LIVE"
                    delay = 1
                    data = []
                    for raw in stream:
                        if self.stop.is_set():
                            return
                        line = raw.decode("utf-8").rstrip("\r\n")
                        if line.startswith("data:"):
                            data.append(line[5:].lstrip())
                        elif not line and data:
                            try:
                                self.state.event(json.loads("\n".join(data)))
                            except (ValueError, KeyError, TypeError):
                                LOG.warning("Ignored malformed core event")
                            data = []
                    raise ConnectionError("core stream ended")
            except (OSError, HTTPException, ValueError, KeyError, TypeError) as exc:
                self.state.status = "OFFLINE"
                self.state.unavailable()
                # Avoid logging response bodies, URLs, or authentication headers.
                LOG.warning(
                    "Core unavailable (%s); retry in %ss", type(exc).__name__, delay
                )
                self.stop.wait(delay)
                delay = min(delay * 2, 30)


def handler(state, names=None):
    names = names if names is not None else ProbeNames()

    class Handler(BaseHTTPRequestHandler):
        def do_PUT(self):
            parts = self.path.split("/")
            if (
                len(parts) != 5
                or parts[1:3] != ["api", "probes"]
                or parts[4] != "name"
                or parts[3] not in ("1", "2", "3", "4")
            ):
                self.send_error(404)
                return
            origin = self.headers.get("Origin")
            host = self.headers.get("Host")
            if origin and origin not in (f"http://{host}", f"https://{host}"):
                self.respond(
                    json.dumps({"error": "Same-origin requests required"}).encode(),
                    "application/json",
                    403,
                )
                return
            try:
                if (
                    self.headers.get("Content-Type", "").split(";")[0]
                    != "application/json"
                ):
                    raise ValueError("JSON required")
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= 1024:
                    raise ValueError("Invalid request size")
                payload = json.loads(self.rfile.read(length))
                if not isinstance(payload, dict) or set(payload) != {"name"}:
                    raise ValueError("Supply a name")
                name = names.set(int(parts[3]), payload["name"])
            except (ValueError, TypeError):
                self.respond(
                    json.dumps(
                        {"error": "Use up to 40 characters without control characters"}
                    ).encode(),
                    "application/json",
                    400,
                )
                return
            except OSError:
                self.respond(
                    json.dumps(
                        {"error": "Name could not be saved; try again"}
                    ).encode(),
                    "application/json",
                    503,
                )
                return
            self.respond(json.dumps({"name": name}).encode(), "application/json")

        def do_GET(self):
            if self.path == "/api/state":
                snapshot = state.snapshot()
                for probe, name in zip(snapshot["probes"], names.all(), strict=True):
                    probe["name"] = name
                body = json.dumps(snapshot, allow_nan=False).encode()
                content_type = "application/json"
            elif self.path in (
                "/",
                "/dashboard.js",
                "/style.css",
                "/pitblu-header-logo.png",
            ):
                name = "index.html" if self.path == "/" else self.path[1:]
                body = (STATIC / name).read_bytes()
                content_type = {
                    "html": "text/html",
                    "js": "text/javascript",
                    "css": "text/css",
                    "png": "image/png",
                }[name.rsplit(".", 1)[1]]
            else:
                self.send_error(404)
                return
            self.respond(body, content_type)

        def respond(self, body, content_type, status=200):
            self.send_response(status)
            self.send_header(
                "Content-Type",
                content_type
                + ("; charset=utf-8" if content_type != "image/png" else ""),
            )
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
            )
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, *args):
            pass

    return Handler


def main():
    logging.basicConfig(level=logging.INFO)
    state = Telemetry(os.getenv("PITBLU_SIMPLE_DEVICE"))
    directory = Path(os.getenv("STATE_DIRECTORY", str(Path(__file__).parent / "data")))
    names = ProbeNames(
        os.getenv("PITBLU_SIMPLE_NAMES_FILE", str(directory / "probe-names.json"))
    )
    core = Core(
        state,
        os.getenv("PITBLU_CORE_URL", "http://127.0.0.1:8080"),
        os.getenv("PITBLU_CORE_TOKEN"),
    )
    threading.Thread(target=core.run, daemon=True).start()
    server = ThreadingHTTPServer(
        (
            os.getenv("PITBLU_SIMPLE_BIND", "0.0.0.0"),
            int(os.getenv("PITBLU_SIMPLE_PORT", "8088")),
        ),
        handler(state, names),
    )
    LOG.info("Dashboard listening on port %s", server.server_port)
    server.serve_forever()


if __name__ == "__main__":
    main()
