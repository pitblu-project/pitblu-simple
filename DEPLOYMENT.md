# Deploy Pitblu Simple

The service is independent of pitblu-core and other dashboards. It defaults to loopback port `8088`. The application uses a separate SQLite file, restricted gateway credential, and dedicated systemd service.

## Package and install

With Node.js 22.13 or later, install dependencies and build the production dashboard. Use Bash for deployment scripts, including the packaging step on Windows.

```sh
npm ci
npm run build
bash deploy/package.sh
```

Transfer the production archive to the Pi and extract it after checking its SHA-256 checksum. The Pi needs Node.js 22.13 or later with `node:sqlite`. On ARM64 you can install a private runtime from the official Node.js distribution archive and published checksum.

```sh
sudo bash deploy/install-runtime.sh NODE_ARCHIVE EXPECTED_SHA256
sudo bash deploy/install.sh
```

For an existing Python-based Pitblu Simple installation, run the migration command in place of the fresh install:

```sh
sudo bash deploy/install.sh --from-legacy
```

Migration backs up the existing unit, protected environment and shared probe labels. The new service uses the existing authorised upstream credential and configured device when present. The new settings store imports the four legacy names on its first start. The old dashboard stored rolling history in memory. Start a cook in the new version to persist readings.

## Connect on the LAN

Edit `/etc/pitblu-simple/app.env` with `sudoedit`. Set `HOST` to the Pi's trusted private IPv4 address and choose a port unused by other services. For a fresh install place the existing gateway credential in `/etc/pitblu-simple/core-token` and keep mode `0600` and root ownership. Restart only the dashboard with `sudo systemctl restart pitblu-simple`.

The default is operator-code-controlled writes. To let browsers on the configured private subnet assign probes and operate cooks directly, set `PITBLU_LAN_CONTROL=1` and visit the bound IP directly. Use an HTTPS reverse proxy that preserves the original `Host` and supports unbuffered SSE for secure-context features. Keep direct dashboard access on the LAN.

Check that `systemctl is-enabled pitblu-simple` and `systemctl is-active pitblu-simple` succeed. From another LAN device, open the dashboard on port 8088, check the gateway and compare each inserted probe with the thermometer.

## Maintain the installation

```sh
sudo bash deploy/backup.sh
sudo bash deploy/upgrade.sh
sudo bash deploy/rollback.sh
sudo bash deploy/rollback.sh --legacy
sudo bash deploy/uninstall.sh
```

Run the upgrade from the newly extracted release. The backup contains the dashboard's database and configuration. Keep it protected. Standard rollback switches between versioned releases. The legacy option restores the saved Python service and keeps the newer cook database. Uninstall retains application data and backups.
