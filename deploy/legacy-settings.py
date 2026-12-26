"""Import the v1 service environment using systemd's own parser."""

import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit


def save_once(path, value):
    try:
        with path.open("x", encoding="utf-8") as output:
            output.write(value)
    except FileExistsError:
        pass


def main(directory):
    os.umask(0o077)
    origin = os.getenv("PITBLU_CORE_URL", "http://127.0.0.1:8080")
    url = urlsplit(origin)
    if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password:
        raise SystemExit("The legacy core address is invalid.")
    port = int(os.getenv("PITBLU_SIMPLE_PORT", "8088"))
    if not 1 <= port <= 65535:
        raise SystemExit("The legacy port is invalid.")
    device = os.getenv("PITBLU_SIMPLE_DEVICE", "")
    if device and not re.fullmatch(r"[A-Za-z0-9._-]{1,160}", device):
        raise SystemExit("The legacy registered device identifier is invalid.")
    token = os.getenv("PITBLU_CORE_TOKEN", "")
    if token:
        save_once(directory / "core-token", token + "\n")
    settings = [
        "HOST=127.0.0.1",
        f"PORT={port}",
        "PITBLU_CORE_URL=" + json.dumps(origin),
    ]
    if device:
        settings.append("PITBLU_DEFAULT_DEVICE=" + device)
    save_once(directory / "app.env", "\n".join(settings) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
