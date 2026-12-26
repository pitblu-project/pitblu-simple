# Pitblu Simple

Four live temperature channels for an existing [pitblu-core](https://github.com/pitblu-project/pitblu-core) gateway. The dashboard has large readings, running graphs and direct probe assignment for TVs, tablets and phones.

![Pitblu Simple dashboard in demonstration mode](docs/screenshots/dashboard-1920x1080.png)

## Use the dashboard

1. Open **Assign probes**, select the registered thermometer and physical channel, then select **Save probes**. For a single registered thermometer, **Assign channels 1–4** fills in all four slots at once.
2. Live readings and rolling graphs begin as soon as the gateway reports fresh data. Select a panel for its detailed history or open **Combined graph**.
3. Select **Cook session** and **Start cook** when you want a persistent timer, recording, targets, alerts and CSV export.
4. Open **Settings → Connection** to test the gateway or enable the explicitly labelled demonstration mode.

Unavailable readings have no numerical temperature. Hardware mode reports gateway and thermometer availability separately. Each dashboard runs one upstream gateway connection for all of its viewers.

## Run locally

With Node.js 22.13 or later:

```sh
npm ci
npm run build
npm start
```

Open [hardware mode](http://127.0.0.1:8088/) or [demonstration mode](http://127.0.0.1:8088/?demo=1). Set `PITBLU_LOCAL_CONTROL=1` to enable writes for a loopback-only development server. The application does not need internet access at runtime.

## Raspberry Pi installation

Follow the [Raspberry Pi setup guide](DEPLOYMENT.md) to install pitblu-core, connect the iGrill, and start Pitblu Simple on your LAN. See [configuration](CONFIGURATION.md) for optional settings.

## Tests

[Asset and dependency notices](ASSET-LICENSES.md)

```sh
npm run lint
npm run typecheck
npm test
npx playwright install chromium
npm run test:browser
```
