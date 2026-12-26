import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createApp, lanControlNetwork } from './index.mjs';
import { normalizeProbe, readSse } from './gateway.mjs';
import { iso, Store } from './store.mjs';
import { frame, mockCore } from '../tests/gateway-fixture.mjs';

test('starts through the symlink used for an installed release', { timeout: 5000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'pitblu-entry-'));
  const current = join(directory, 'current');
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), current, 'junction');
  const child = spawn(process.execPath, [join(current, 'index.mjs')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', PITBLU_DB: ':memory:' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'close');
  t.after(async () => {
    child.kill();
    await exited;
    rmSync(directory, { recursive: true, force: true });
  });
  await Promise.race([
    once(child.stdout, 'data').then(([output]) => assert.match(String(output), /Pitblu Simple listening/)),
    exited.then(([code]) => assert.fail(`Process exited before listening: ${code}`)),
  ]);
});

async function setup(t, options = {}, coreOptions) {
  const core = await mockCore(coreOptions).start();
  t.after(() => core.close());
  const app = createApp({ PORT: '0', PITBLU_DB: ':memory:', PITBLU_LOCAL_CONTROL: '1', ...core.env, ...options });
  await app.start();
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const request = (path, options) => fetch(url + path, options);
  const get = async (path) => (await request(path)).json();
  const send = (path, data, method = 'POST', headers = {}) => request(path, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data ?? {}),
  });
  return { core, app, url, request, get, send };
}

async function until(fn, description, duration = 6500) {
  const deadline = Date.now() + duration;
  do {
    const value = await fn();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(`Timed out: ${description}`);
}

test('SSE parser accepts split UTF-8, multi-line data and transport heartbeat comments', async () => {
  const event = { type: 'probe.temperature', schemaVersion: 1, sessionId: 'séance', observedAt: iso(), sequence: 1,
    source: 'physical', data: { temperatureC: 0 } };
  const encoded = new TextEncoder().encode(': heartbeat\n\n' + frame(event));
  const stream = new ReadableStream({
    start(controller) {
      for (const part of encoded) controller.enqueue(Uint8Array.of(part));
      controller.close();
    },
  });
  const events = [];
  await readSse(stream, (value) => events.push(value));
  assert.deepEqual(events, [event]);
});

test('normalizes physical zero, invalid values, stale, unplugged and simulated payloads', () => {
  const raw = { probe: 1, observedAt: iso(), source: 'physical', fresh: true, available: true, present: true, temperatureC: 0 };
  assert.equal(normalizeProbe('unit', raw).temperatureC, 0);
  assert.equal(normalizeProbe('unit', { ...raw, temperatureC: '12.0' }).temperatureC, null);
  assert.equal(normalizeProbe('unit', { ...raw, fresh: false }).status, 'stale');
  assert.equal(normalizeProbe('unit', { ...raw, present: false }).status, 'unplugged');
  assert.equal(normalizeProbe('unit', { ...raw, source: 'simulated' }).temperatureC, null);
  assert.equal(normalizeProbe('unit', { ...raw, observedAt: 'invalid' }), null);
});

test('stores timer, pauses, reopens, recovers assignments and attributes delayed readings', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pitblu-simple-'));
  const path = join(folder, 'test.sqlite');
  let store = new Store(path, 'http://127.0.0.1:8080');
  try {
    const settings = structuredClone(store.settings);
    settings.probes[0].deviceId = 'orig';
    store.saveSettings(settings);
    const start = '2026-12-21T10:00:00.000Z';
    const cook = store.start(start);
    const offset = (seconds) => iso(Date.parse(start) + seconds * 1000);
    const setSample = (deviceId, at, temperatureC) => store.record({
      deviceId, channel: 1, at, temperatureC, status: 'live', source: 'physical',
    });
    setSample('orig', offset(15), 18);
    const reassigned = structuredClone(settings);
    reassigned.probes[0].deviceId = 'new';
    store.saveSettings(reassigned, offset(40));
    setSample('orig', offset(30), 20);
    setSample('orig', offset(45), 130);
    setSample('new', offset(48), 22);
    store.changeCook(cook.id, 'reset', offset(60));
    store.db.close();
    store = new Store(path, 'http://127.0.0.1:8080');
    assert.equal(store.active().timerStartAt, offset(60));
    assert.equal(store.settings.probes[0].deviceId, 'new');
    store.startupGaps(offset(70));
    store.changeCook(cook.id, 'end', offset(80));
    assert.equal(store.active(), null);
    store.changeCook(cook.id, 'resume', offset(100));
    assert.equal(store.active().timerStartAt, offset(80));
    setSample('new', offset(90), 199);
    setSample('new', offset(105), 25);
    const { series, stats } = store.history(cook.id, null, offset(120));
    assert.deepEqual(series[1].filter((point) => point.temperatureC !== null).map((point) => point.temperatureC), [18, 20, 22, 25]);
    assert.ok(series[1].some((point) => point.temperatureC === null));
    assert.equal(stats[1].minimumC, 18);
    assert.equal(stats[1].maximumC, 25);
    assert.equal(stats[1].lastReadingAt, offset(105));
    assert.throws(() => store.start(offset(120)), { status: 409 });
  } finally {
    store.db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('browser API shares a cook, records alarms, preserves readings through gateway loss and exports CSV', async (t) => {
  const { core, get, send, request } = await setup(t);
  const live = await until(async () => {
    const state = await get('/api/state');
    return state.connection.state === 'live' && state;
  }, 'authenticated REST startup snapshot');
  assert.equal(live.connection.devices[0].battery, 84);
  assert.equal(live.probes[0].status, 'unassigned');
  const probes = live.settings.probes.map((probe) => ({
    ...probe, deviceId: 'igrill-test', targetC: probe.id === 1 ? 51 : null,
  }));
  assert.equal((await send('/api/settings', { probes, pollSeconds: 2 }, 'PATCH')).status, 200);
  assert.equal((await send('/api/settings', { probes: probes.map((probe) => ({ ...probe, channel: 1 })) }, 'PATCH')).status, 409);
  const cook = await (await send('/api/cooks')).json();
  assert.equal((await get('/api/state')).cook.id, cook.id);
  assert.equal((await get('/api/cooks'))[0].id, cook.id);
  await until(async () => (await get('/api/state')).probes[0].temperatureC === 0, 'real zero received');
  const first = await request('/api/events');
  const second = await request('/api/events');
  const firstReader = first.body.getReader();
  const secondReader = second.body.getReader();
  const decode = (result) => new TextDecoder().decode(result.value);
  assert.match(decode(await firstReader.read()), new RegExp(`"id":${cook.id}`));
  assert.match(decode(await secondReader.read()), new RegExp(`"id":${cook.id}`));
  await firstReader.cancel();
  await secondReader.cancel();
  await delay(5);
  core.publish(1, 'probe.temperature', { temperatureC: 49 });
  await until(async () => (await get('/api/state')).alarms.find((alarm) => alarm.type === 'approaching-target'), 'approach alarm');
  core.publish(1, 'probe.temperature', { temperatureC: 51 });
  const target = await until(async () => (await get('/api/state')).alarms.find((alarm) => alarm.type === 'target-reached'), 'target alarm');
  assert.equal((await send(`/api/alarms/${target.id}/ack`)).status, 200);
  assert.ok((await get('/api/state')).alarms.find((alarm) => alarm.id === target.id).acknowledgedAt);
  core.publish(1, 'probe.temperature', { temperatureC: 60 });
  await until(async () => (await get('/api/state')).alarms.find((alarm) => alarm.type === 'above-target'), 'above target');
  core.publish(1, 'probe.temperature', { temperatureC: 52 });
  await until(async () => (await get('/api/state')).alarms.find((alarm) => alarm.type === 'temperature-drop'), 'unexpected drop');
  core.publish(2, 'probe.availability', { available: true, present: false });
  await until(async () => (await get('/api/state')).probes[1].status === 'unplugged', 'unplugged');
  core.online = false;
  core.drop();
  const offline = await until(async () => {
    const state = await get('/api/state');
    return state.probes[0].status === 'disconnected' && state.alarms.some((alarm) => alarm.type === 'gateway-disconnected') && state;
  }, 'gateway disconnection alarm');
  assert.equal(offline.probes[0].temperatureC, null);
  core.online = true;
  core.sessionId = 'boot-2';
  core.sequence = 1;
  core.lastAt = iso();
  core.temperatures[0] = 62;
  await until(async () => {
    const state = await get('/api/state');
    return core.streamCount >= 2 && state.connection.state === 'live' && state.probes[0].temperatureC === 62;
  }, 'reattach stream and reconcile through REST');
  const { series, stats } = await get(`/api/cooks/${cook.id}/history?minutes=15`);
  assert.ok(series[1].some((point) => point.temperatureC === 49));
  assert.ok(series[1].some((point) => point.temperatureC === null));
  assert.equal(stats[1].maximumC, 62);
  const exported = await request(`/api/cooks/${cook.id}/export.csv`);
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  const lines = await exported.text();
  assert.match(lines, /observed_at_utc,probe,temperature_c,status,device_id,channel/);
  assert.match(lines, /,1,49,"live","igrill-test",1/);
  assert.equal((await send(`/api/cooks/${cook.id}/end`)).status, 200);
  assert.equal((await get('/api/state')).cook, null);
});

test('default read-only, protected browser controls, gateway origin pinning and disabled redirects', async (t) => {
  const code = 'integration-operator-code';
  const { core, get, send, request } = await setup(t, { PITBLU_LOCAL_CONTROL: '0', PITBLU_OPERATOR_CODE: code });
  const state = await get('/api/state');
  assert.equal(state.canControl, false);
  assert.equal((await send('/api/cooks')).status, 403);
  assert.equal((await send('/api/operator/login', { code }, 'POST', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await send('/api/operator/login', { code: 'bad' })).status, 401);
  const login = await send('/api/operator/login', { code });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const headers = { Cookie: cookie.split(';')[0] };
  assert.equal((await (await request('/api/state', { headers })).json()).canControl, true);
  assert.equal((await send('/api/settings', { gatewayUrl: 'http://example.test' }, 'PATCH', headers)).status, 403);
  const beforeRedirect = core.requests.filter((path) => path === '/redirection-target').length;
  core.redirect = `${core.url}/redirection-target`;
  const result = await (await send('/api/connection/test', {}, 'POST', headers)).json();
  assert.equal(result.ok, false);
  assert.equal(core.requests.filter((path) => path === '/redirection-target').length, beforeRedirect);
  assert.equal((await send('/api/cooks', {}, 'POST', headers)).status, 201);
  await send('/api/operator/logout', {}, 'POST', headers);
  assert.equal((await send('/api/cooks', {}, 'POST', headers)).status, 403);
  assert.ok(!(await (await request('/api/state')).text()).includes(code));
});

test('LAN control accepts only a private bind address and the attached subnet', () => {
  const subnet = {
    eth0: [{ address: '192.168.42.10', cidr: '192.168.42.10/24', internal: false }],
  };
  const canReach = lanControlNetwork('192.168.42.10', subnet);
  assert.equal(canReach('192.168.42.5'), true);
  assert.equal(canReach('192.168.43.5'), false);
  assert.equal(canReach('127.0.0.1'), false);
  assert.equal(lanControlNetwork('0.0.0.0', subnet), null);
  assert.equal(lanControlNetwork('192.168.43.5', subnet), null);
  assert.throws(() => createApp({ HOST: '0.0.0.0', PITBLU_LAN_CONTROL: '1' }), /private IPv4/);
});

test('LAN browsers can start a cook without a code and cross-origin writes are rejected', async (t) => {
  const binding = Object.values(networkInterfaces()).flat().find((entry) => lanControlNetwork(entry.address));
  if (!binding) return t.skip('No private IPv4 address on this test host');
  const { server, start, close } = createApp({
    HOST: binding.address, PORT: '0', PITBLU_DB: ':memory:', PITBLU_LAN_CONTROL: '1',
    PITBLU_OPERATOR_CODE: 'integration-operator-code',
  });
  await start();
  t.after(() => close());
  const url = `http://${binding.address}:${server.address().port}`;
  const initial = await (await fetch(url + '/api/state')).json();
  assert.equal(initial.canControl, true);
  assert.equal(initial.operatorAvailable, false);
  const write = (origin) => fetch(url + '/api/cooks', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal((await write('https://different.example')).status, 403);
  assert.equal((await write(url)).status, 201);
});

test('configurable polling and simulated core data never appear as live readings', async (t) => {
  const { core, get, send } = await setup(t);
  core.streamSupported = false;
  core.source = 'simulated';
  core.drop();
  const state = await get('/api/state');
  const probes = state.settings.probes.map((probe) => ({ ...probe, deviceId: 'igrill-test' }));
  assert.equal((await send('/api/settings', { probes, pollSeconds: 2, reconnect: false }, 'PATCH')).status, 200);
  const polled = await until(async () => {
    const current = await get('/api/state');
    return current.connection.state === 'polling' && current.probes[0].status === 'simulated' && current;
  }, 'REST polling of explicitly simulated gateway');
  assert.equal(polled.probes[0].temperatureC, null);
  assert.equal(polled.connection.devices[0].battery, null);
  const cook = await (await send('/api/cooks')).json();
  const { series } = await get(`/api/cooks/${cook.id}/history`);
  assert.ok(series[1].every((point) => point.temperatureC === null));
});

test('a cold gateway snapshot with a polling thermometer respects authentication concurrency', async (t) => {
  const { core, get } = await setup(t, {}, { authConcurrency: 2 });
  const state = await until(async () => {
    const current = await get('/api/state');
    return current.connection.state === 'live' && current.connection.devices[0]?.battery === 84 && current;
  }, 'cold-start snapshot with connected hardware');
  assert.equal(state.connection.devices[0].source, 'physical');
  assert.ok(core.requests.includes('/api/v1/config'));
});

test('probe freshness expires without another event while gateway stays connected', async (t) => {
  const { core, get, send } = await setup(t);
  core.staleAfter = 1;
  const initial = await until(async () => {
    const state = await get('/api/state');
    return state.connection.state === 'live' && state;
  }, 'core timing config snapshot');
  const probes = initial.settings.probes.map((probe) => ({ ...probe, deviceId: 'igrill-test' }));
  assert.equal((await send('/api/settings', { probes }, 'PATCH')).status, 200);
  core.publish(1, 'probe.temperature', { temperatureC: 26.5 });
  await until(async () => (await get('/api/state')).probes[0].temperatureC === 26.5, 'physical sample');
  const at = await until(async () => {
    const state = await get('/api/state');
    return state.probes[0].status === 'stale' && state;
  }, 'local expiry based on core settings', 4000);
  assert.equal(at.connection.state, 'live');
  assert.equal(at.probes[0].temperatureC, null);
});

test('long history bounds graph points, keeps a gap, and computes statistics over all observations', () => {
  const store = new Store(':memory:', 'http://127.0.0.1:8080');
  try {
    const start = Date.parse('2026-12-21T10:00:00.000Z');
    const settings = structuredClone(store.settings);
    settings.probes[0].deviceId = 'orig';
    store.saveSettings(settings);
    const cook = store.start(iso(start));
    store.transaction(() => {
      for (let index = 0; index < 15000; index++) {
        const reading = { deviceId: 'orig', channel: 1, at: iso(start + 1000 * index),
          temperatureC: index === 42 ? 95 : 20 + index / 1000, source: 'physical', status: 'live' };
        if (index === 500) store.gap(cook.id, 1, reading.at, 'unplugged');
        else store.record(reading);
      }
    });
    const history = store.history(cook.id, null, iso(start + 15000000));
    assert.ok(history.series[1].length < 1400);
    assert.ok(history.series[1].some((sample) => sample.temperatureC === null));
    assert.equal(history.stats[1].maximumC, 95);
    assert.ok(Math.abs(history.stats[1].rateCPerMinute - 0.06) < 0.00001);
  } finally {
    store.db.close();
  }
});

test('imports legacy names and device once, then retains edits including explicit unassignment', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'pitblu-simple-migration-'));
  const legacy = join(folder, 'probe-names.json');
  const db = join(folder, 'simple.sqlite3');
  const names = ['Smoker', 'Probe 02', 'x'.repeat(40), 'Ambient'];
  writeFileSync(legacy, JSON.stringify(names));
  const { get, send } = await setup(t, {
    PITBLU_DB: db, PITBLU_LEGACY_NAMES: legacy, PITBLU_DEFAULT_DEVICE: 'igrill-test',
  });
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { settings } = await get('/api/state');
  assert.deepEqual(settings.probes.map(probe => probe.name), names);
  assert.deepEqual(settings.probes.map(probe => [probe.deviceId, probe.channel]),
    [1, 2, 3, 4].map(channel => ['igrill-test', channel]));
  settings.probes[0].deviceId = null;
  settings.probes[0].name = 'Changed';
  assert.equal((await send('/api/settings', { probes: settings.probes }, 'PATCH')).status, 200);
  const check = new Store(db, 'http://127.0.0.1:8080', { names, deviceId: 'igrill-test' });
  try {
    assert.equal(check.settings.probes[0].name, 'Changed');
    assert.equal(check.settings.probes[0].deviceId, null);
  } finally {
    check.db.close();
  }
});

test('shows a real rolling history before a cook, with unplugged gaps and no old assignment data', async (t) => {
  const { core, get, send } = await setup(t, { PITBLU_DEFAULT_DEVICE: 'igrill-test' });
  await until(async () => (await get('/api/state')).connection.state === 'live', 'stream online');
  core.publish(1, 'probe.temperature', { temperatureC: 22.5 });
  await until(async () => (await get('/api/history')).series[1].some(point => point.temperatureC === 22.5),
    'rolling physical reading');
  assert.equal((await get('/api/state')).cook, null);
  core.publish(1, 'probe.availability', { available: true, present: false });
  await until(async () => (await get('/api/history')).series[1].some(point => point.temperatureC === null),
    'rolling unplugged gap');
  const { settings } = await get('/api/state');
  settings.probes[0].deviceId = null;
  assert.equal((await send('/api/settings', { probes: settings.probes }, 'PATCH')).status, 200);
  assert.deepEqual((await get('/api/history')).series[1], []);
  assert.equal((await get('/api/cooks')).length, 0);
});
