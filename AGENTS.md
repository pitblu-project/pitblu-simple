# AGENTS.md

## Project boundaries

This repository is `pitblu-project/pitblu-simple`, a four-channel temperature dashboard for an existing `pitblu-core` gateway. Simple owns probe assignments, cook sessions, rolling and recorded history, targets, alerts and the dashboard. The gateway owns hardware registration, Bluetooth communication, connection recovery and raw telemetry. Keep those responsibilities separate. Do not implement gateway hardware control here or change sibling repositories without explicit scope.

- `src/`: React and TypeScript dashboard, settings, presentation and client state. Keep the existing responsive layout, branding and accessible controls.
- `server/index.mjs`: native Node HTTP API, operator access and browser event stream. `server/gateway.mjs`: upstream REST/SSE integration and recovery. `server/store.mjs`: SQLite persistence, history and cook state.
- `tests/`: Playwright dashboard and synthetic gateway coverage; `server/app.test.mjs`: server behaviour and security tests.
- [README](README.md) for use and local startup, [Configuration](CONFIGURATION.md) for settings and credentials, [Deployment](DEPLOYMENT.md) for packaging and native installation; [Asset licences](ASSET-LICENSES.md) when changing dependencies or assets.

## Working conventions

Use Node.js 22.13 or later; CI tests Node 22 and 24. Install exactly the locked dependencies with `npm ci`. Follow existing TypeScript, React and ESM JavaScript conventions; reuse existing components and tests. Keep settings configurable and preserve existing persisted state and public API compatibility. Do not introduce unrelated refactoring or new dependencies unnecessarily.

The default dashboard listens on `127.0.0.1:8088`; its gateway origin defaults to `http://127.0.0.1:8080`. Configuration is environment-based, with a managed environment file and protected credentials as documented. Keep administrator tokens and operator codes server-side. Never weaken origin checks, write authorisation, gateway allowlists or secret handling. Use synthetic data and disposable stores; do not commit credentials, live databases, private addresses, logs or generated build output.

Keep unavailable readings distinct from numeric temperatures, separate gateway and thermometer availability, preserve the four probe slots and explicitly label demonstration readings. Browser clients talk to the Simple backend, which shares one upstream gateway connection across viewers.

## Development and validation

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

On Linux where Chromium system libraries are missing, use `npx playwright install --with-deps chromium`. For local startup, use `npm start` after building; `npm run dev` runs the Vite frontend. Use the synthetic gateway fixture for integration tests. Close all browser clients before stopping their SSE server to prevent reconnection during teardown.

Use `npm run test:visual` for the focused dashboard suite. Run checks relevant to the change; the [CI workflow](.github/workflows/ci.yml) defines full validation, including dependency audits and packaging smoke checks. For packaging, build first, then use `bash deploy/package.sh`; check changed scripts with `bash -n`. For meaningful new behaviour or regression fixes, define observable acceptance criteria and write a focused failing test first where feasible. Verify it fails for the expected reason, implement the smallest complete fix, then check it passes and broaden testing for relevant risks. If a failing test is impractical (for example, physical hardware or visual acceptance), explain why and collect suitable evidence. Never suppress tests or weaken assertions. Documentation-only changes need relevant documentation checks, not pointless tests. Report actual results.

## Delivery

Verify repository identity and preserve unrelated changes. Make the smallest complete scoped change; update affected user documentation alongside code and console changes. Use plain British English, friendly but not familiar, and accurate product names. Keep roadmaps, implementation diaries and historical work-package reports outside this repository. Review the final diff; report changed files, tests and unverified acceptance. A simulated test does not establish physical hardware acceptance. Do not operate real devices, deploy, push branches, open pull requests, merge, tag or publish without explicit owner approval.
