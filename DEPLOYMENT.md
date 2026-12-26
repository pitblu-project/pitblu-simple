# Install Pitblu Simple on a Raspberry Pi

This guide installs pitblu-core and Pitblu Simple on the same Raspberry Pi. Use Raspberry Pi OS Lite (64-bit, Debian 13 Trixie) with Bluetooth and a LAN connection. Run the commands on the Pi through SSH or a terminal. Both services start automatically at boot.

Prepare the Pi.

```sh
sudo apt update
sudo apt install ca-certificates curl unzip xz-utils
mkdir -p ~/pitblu-setup/core ~/pitblu-setup/simple
```

## 1. Install pitblu-core and connect the iGrill

If pitblu-core already runs on this Pi, skip the gateway installation and use its existing settings and administrator token. The commands below use the [pitblu-core v1.3.0 prerelease](https://github.com/pitblu-project/pitblu-core/releases/tag/v1.3.0).

```sh
cd ~/pitblu-setup/core
core_release=https://github.com/pitblu-project/pitblu-core/releases/download/v1.3.0
curl -fsSLO "$core_release/pitblu-core-v1.3.0-source.zip"
curl -fsSLO "$core_release/SHA256SUMS"
sha256sum --check SHA256SUMS
```

Once the checksum reports **OK**, unpack and launch the guided installer.

```sh
unzip pitblu-core-v1.3.0-source.zip
cd pitblu-core-1.3.0
python3 ./pitblu-core-install check
python3 ./pitblu-core-install install
```

Allow the installer to enable and start the service. Save the administrator token in your password manager when it appears. Leave the default gateway address at `127.0.0.1:8080`. [pitblu-core installation guide](https://github.com/pitblu-project/pitblu-core/blob/v1.3.0/docs/installation.md)

Turn on the iGrill near the Pi and plug in the probes you want to use. Run the setup command, select the thermometer from the scan, register it, and connect. Then run the support check and confirm that the gateway reports fresh probe readings.

```sh
pitblu-core-config igrill
pitblu-core-config check
```

## 2. Install Pitblu Simple

On your computer, sign in to GitHub and download `pitblu-simple-2.0.0.tar.gz` and `SHA256SUMS`. From the download folder, copy both to the Pi. Replace `pi-user@pi-host` with the SSH user and hostname or address you use for the Pi. [Pitblu Simple 2.0.0 release](https://github.com/pitblu-project/pitblu-simple/releases/tag/v2.0.0)

```sh
scp pitblu-simple-2.0.0.tar.gz SHA256SUMS pi-user@pi-host:pitblu-setup/simple/
```

On the Pi, verify the archive.

```sh
cd ~/pitblu-setup/simple
sha256sum --check SHA256SUMS
```

Once the checksum reports **OK**, extract the archive.

```sh
tar -xzf pitblu-simple-2.0.0.tar.gz
cd pitblu-simple-2.0.0
```

Pitblu Simple needs Node.js 22.13 or later with `node:sqlite`. If a compatible Node.js is already installed in `/usr/bin` or `/usr/local/bin`, skip the following block. These commands install the official ARM64 Node.js v24.24.0 build into Pitblu Simple's private runtime. [Node.js v24.24.0 downloads](https://nodejs.org/dist/v24.24.0/)

```sh
node_release=https://nodejs.org/dist/v24.24.0
node_archive=node-v24.24.0-linux-arm64.tar.xz
curl -fsSLO "$node_release/$node_archive"
curl -fsSLO "$node_release/SHASUMS256.txt"
node_sha256=$(awk -v file="$node_archive" '$2 == file {print $1}' SHASUMS256.txt)
sudo bash deploy/install-runtime.sh "$node_archive" "$node_sha256"
```

Install the dashboard.

```sh
sudo bash deploy/install.sh
```

For an existing Python-based Pitblu Simple installation, run `sudo bash deploy/install.sh --from-legacy` instead. This backs up the old service and imports its saved probe names and gateway configuration. For an existing 2.x installation, use the [upgrade steps](#upgrade-and-rollback).

## 3. Open the dashboard on your LAN

Run `ip -br -4 addr` to find the Pi's LAN IPv4 address on its Ethernet or Wi-Fi interface. Then open the two protected configuration files.

```sh
sudoedit /etc/pitblu-simple/core-token
sudoedit /etc/pitblu-simple/app.env
```

If `core-token` is empty, put the pitblu-core administrator token on its own line there. In `app.env`, set `HOST` to the Pi's private LAN IPv4 address. This example uses `192.168.1.50`.

```dotenv
HOST=192.168.1.50
PORT=8088
PITBLU_CORE_URL=http://127.0.0.1:8080
```

For a trusted LAN, add `PITBLU_LAN_CONTROL=1` to allow probe assignment and cook control from the same subnet without an operator code. Otherwise, unlock controls in **Settings → Connection** using the dashboard operator code in `/etc/pitblu-simple/operator-code`. Keep the dashboard on your local network.

```sh
sudo systemctl restart pitblu-simple.service
systemctl is-enabled pitblu-core.service pitblu-simple.service
systemctl is-active pitblu-core.service pitblu-simple.service
```

On another device connected to the same network, open the Pi's address on port `8088`, for example [http://192.168.1.50:8088](http://192.168.1.50:8088). Select **Assign probes**, choose the iGrill and its physical channels, and select **Save probes**. Check the displayed temperatures against the connected probes.

## Upgrade and rollback

From the new release directory after verifying its checksum, run:

```sh
sudo bash deploy/upgrade.sh
```

Use `sudo bash deploy/backup.sh` to make a protected backup of Simple's state and configuration. Use `sudo bash deploy/rollback.sh` to return to the previous 2.x release, or `sudo bash deploy/rollback.sh --legacy` to restore the backed-up Python service. For gateway upgrades, follow the [pitblu-core upgrade guide](https://github.com/pitblu-project/pitblu-core/blob/v1.3.0/docs/installation.md#upgrade-an-existing-installation).

## Build from source

With Node.js 22.13 or later on your development computer, run the following from the repository root. Use Git Bash on Windows for the packaging command.

```sh
npm ci
npm run build
bash deploy/package.sh
```
