import json
import threading
import time
import unittest
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.request import urlopen

from pitblu_simple import Core, Telemetry, handler, timestamp


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.state = Telemetry("igrill")
        self.state.status = "LIVE"
        self.now = time.time()

    def test_four_fixed_independent_channels(self):
        for probe in range(1, 5):
            self.state.add(probe, self.now, probe * 20.1, self.now)
        result = self.state.snapshot(self.now)
        self.assertEqual([p["probe"] for p in result["probes"]], [1, 2, 3, 4])
        self.assertEqual(
            [p["temperatureC"] for p in result["probes"]],
            [20.1, 40.2, 60.300000000000004, 80.4],
        )

    def test_sorted_duplicate_and_expiry(self):
        for offset, value in [(-3, 20), (-1, 22), (-2, 21), (-2, 23), (-3601, 99)]:
            self.state.add(1, self.now + offset, value, self.now)
        points = self.state.snapshot(self.now)["probes"][0]["history"]
        self.assertEqual([p[1] for p in points], [20, 23, 22])
        self.assertEqual(
            self.state.snapshot(self.now + 3601)["probes"][0]["history"], []
        )

    def test_stale_disconnect_reconnect_and_gaps(self):
        self.state.add(1, self.now, 42, self.now)
        self.assertIsNone(
            self.state.snapshot(self.now + 15)["probes"][0]["temperatureC"]
        )
        self.state.status = "OFFLINE"
        self.state.unavailable(now=self.now + 1)
        self.assertIsNone(
            self.state.snapshot(self.now + 1)["probes"][0]["temperatureC"]
        )
        self.state.status = "LIVE"
        self.state.add(1, self.now + 2, 43, self.now + 2)
        result = self.state.snapshot(self.now + 2)["probes"][0]
        self.assertEqual(result["temperatureC"], 43)
        self.assertEqual([p[1] for p in result["history"]], [42, None, 43])

    def test_events_device_mapping_and_simulation_rejection(self):
        event = {
            "deviceId": "other",
            "source": "physical",
            "type": "probe.temperature",
            "probe": 3,
            "observedAt": "2026-10-29T12:00:00Z",
            "data": {"temperatureC": 24.5},
        }
        with patch(
            "pitblu_simple.time.time", return_value=timestamp(event["observedAt"])
        ):
            self.state.event(event)
            self.assertTrue(all(p is None for p in self.state.latest))
            event["deviceId"] = "igrill"
            self.state.event(event)
            self.assertEqual(self.state.latest[2][1], 24.5)
            event["data"]["temperatureC"] = 99
            event["source"] = "simulated"
            self.state.event(event)
            self.assertEqual(self.state.latest[2][1], 24.5)

    def test_invalid_readings_do_not_corrupt_state(self):
        for probe, value in [(0, 2), (5, 2), (True, 2), (1, float("nan")), (1, "20")]:
            self.state.add(probe, self.now, value, self.now)
        self.state.add(1, self.now + 100, 20, self.now)
        self.assertEqual(self.state.snapshot(self.now)["probes"][0]["history"], [])
        with self.assertRaises(ValueError):
            timestamp("2026-10-29T12:00:00")


class HTTPTests(unittest.TestCase):
    def test_refresh_history_assets_and_secret_boundary(self):
        state = Telemetry("device")
        state.status = "LIVE"
        state.add(2, time.time(), 123.4)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            for _ in range(2):
                with urlopen(base + "/api/state") as response:
                    data = json.load(response)
                    self.assertEqual(data["probes"][1]["history"][0][1], 123.4)
                    self.assertEqual(response.headers["Cache-Control"], "no-store")
            with urlopen(base) as response:
                html = response.read().decode()
                self.assertEqual(html.count("<section "), 4)
            for asset in ("/", "/dashboard.js", "/style.css"):
                with urlopen(base + asset) as response:
                    source = response.read().decode()
                    self.assertNotIn("https://", source)
                    self.assertNotIn("http://", source)
                    self.assertNotIn("Authorization", source)
        finally:
            server.shutdown()
            server.server_close()

    def test_actual_sse_disconnect_rest_reconciliation_and_recovery(self):
        state = Telemetry()
        connections = []
        snapshots = []

        class Fixture(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path == "/api/v1/events/stream":
                    connections.append(1)
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    # Explicit flush ensures REST can run while this stream is open.
                    self.wfile.flush()
                    time.sleep(0.1)
                    event = {
                        "deviceId": "fixture",
                        "source": "physical",
                        "type": "probe.temperature",
                        "probe": 4,
                        "observedAt": datetime.now(UTC).isoformat(),
                        "data": {"temperatureC": 42 + len(connections)},
                    }
                    self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
                    self.wfile.flush()
                    time.sleep(0.3)
                else:
                    snapshots.append(self.path)
                    data = (
                        [{"deviceId": "fixture"}]
                        if self.path.endswith("devices")
                        else [
                            {
                                "probe": 1,
                                "available": True,
                                "fresh": True,
                                "source": "physical",
                                "temperatureC": 12.3,
                                "observedAt": datetime.now(UTC).isoformat(),
                            }
                        ]
                    )
                    body = json.dumps(data).encode()
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        core = Core(state, f"http://127.0.0.1:{server.server_port}")
        worker = threading.Thread(target=core.run, daemon=True)
        worker.start()
        try:
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                if len(connections) >= 2 and any(p[1] == 44 for p in state.history[3]):
                    break
                time.sleep(0.02)
            self.assertGreaterEqual(len(connections), 2)
            self.assertGreaterEqual(snapshots.count("/api/v1/devices"), 2)
            self.assertIn("/api/v1/devices/fixture/probes", snapshots)
            self.assertTrue(any(p[1] is None for p in state.history[3]))
            self.assertTrue(any(p[1] == 43 for p in state.history[3]))
            self.assertTrue(any(p[1] == 44 for p in state.history[3]))
            self.assertEqual(state.device, "fixture")
        finally:
            core.stop.set()
            worker.join(3)
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
