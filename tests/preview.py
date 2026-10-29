"""Isolated browser fixture. Never used by production entry point or installer."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import time
from http.server import ThreadingHTTPServer

from pitblu_simple import Telemetry, handler

state = Telemetry("browser-fixture")
state.status = "LIVE"
now = time.time()
for probe in range(1, 5):
    for step in range(900):
        observed = now - (899 - step) * 4
        value = probe * 23 + step / 100
        state.add(probe, observed, None if 300 <= step <= 380 else value, now)
server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
print(server.server_port, flush=True)
server.serve_forever()
