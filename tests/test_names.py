import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from pitblu_simple import ProbeNames, Telemetry, handler


class NamesTests(unittest.TestCase):
    def test_prior_install_defaults_atomic_persistence_and_reset(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "names.json"
            names = ProbeNames(path)
            self.assertEqual(names.all(), [f"PROBE {n:02}" for n in range(1, 5)])
            self.assertEqual(names.set(2, "  Brisket °C  "), "Brisket °C")
            self.assertEqual(ProbeNames(path).all()[1], "Brisket °C")
            names.set(2, " ")
            self.assertEqual(ProbeNames(path).all()[1], "PROBE 02")
            self.assertEqual(
                [p.name for p in Path(directory).iterdir()], ["names.json"]
            )

    def test_validation_and_failed_write_preserve_previous_names(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "names.json"
            names = ProbeNames(path)
            names.set(1, "Original")
            for probe, value in [
                (0, "X"),
                (5, "X"),
                (True, "X"),
                (1, 42),
                (1, "X" * 41),
                (1, "A\nB"),
                (1, "\u202eX"),
            ]:
                with self.assertRaises((ValueError, TypeError)):
                    names.set(probe, value)
            with (
                patch("pitblu_simple.os.replace", side_effect=OSError("read only")),
                self.assertRaises(OSError),
            ):
                names.set(1, "Not saved")
            self.assertEqual(names.all()[0], "Original")
            self.assertEqual(ProbeNames(path).all()[0], "Original")
            self.assertEqual(len(list(Path(directory).iterdir())), 1)

    def test_concurrent_different_probe_changes_are_not_lost(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "names.json"
            names = ProbeNames(path)
            with ThreadPoolExecutor(max_workers=4) as pool:
                list(pool.map(lambda n: names.set(n, f"Food {n}"), range(1, 5)))
            self.assertEqual(ProbeNames(path).all(), [f"Food {n}" for n in range(1, 5)])

    def test_corrupt_saved_state_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "names.json"
            path.write_text('{"invalid":true}', encoding="utf-8")
            with self.assertRaises(ValueError):
                ProbeNames(path)
            self.assertEqual(path.read_text(), '{"invalid":true}')

    def test_http_shared_state_and_request_validation(self):
        names = ProbeNames()
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler(Telemetry(), names))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"

        def update(body, **headers):
            return urlopen(
                Request(
                    base + "/api/probes/3/name",
                    method="PUT",
                    data=body,
                    headers={"Content-Type": "application/json", **headers},
                )
            )

        try:
            with update(
                json.dumps({"name": "<b>Turkey</b>"}).encode(), Origin=base
            ) as response:
                self.assertEqual(json.load(response)["name"], "<b>Turkey</b>")
            for _ in range(2):
                with urlopen(base + "/api/state") as response:
                    data = json.load(response)
                    self.assertEqual(data["probes"][2]["name"], "<b>Turkey</b>")
                    self.assertEqual([p["probe"] for p in data["probes"]], [1, 2, 3, 4])
            for body, headers, code in [
                (b'{"name":"Bad"}', {"Origin": "http://elsewhere"}, 403),
                (b'{"name":"Bad"}', {"Content-Type": "text/plain"}, 400),
                (b'{"name":null}', {}, 400),
                (b"{}", {}, 400),
                (b'{"name":"' + b"X" * 1024 + b'"}', {}, 400),
            ]:
                with self.assertRaises(HTTPError) as caught:
                    update(body, **headers)
                self.assertEqual(caught.exception.code, code)
                caught.exception.close()
            with patch.object(names, "set", side_effect=OSError("full")):
                with self.assertRaises(HTTPError) as caught:
                    update(b'{"name":"New"}')
                self.assertEqual(caught.exception.code, 503)
                caught.exception.close()
            self.assertEqual(names.all()[2], "<b>Turkey</b>")
        finally:
            server.shutdown()
            server.server_close()
