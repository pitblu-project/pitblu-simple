import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Gateway, gatewayOrigin } from './gateway.mjs';
import { Store, HttpError, iso, probeIds } from './store.mjs';

const version = '2.0.0';
const loopbacks = new Set(['::1', '127.0.0.1', '::ffff:127.0.0.1', 'localhost']);
const privateAddresses = new BlockList();
privateAddresses.addSubnet('10.0.0.0', 8);
privateAddresses.addSubnet('172.16.0.0', 12);
privateAddresses.addSubnet('192.168.0.0', 16);
const cookieName = 'pitblu_operator';
const age = 12 * 60 * 60;
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.webp': 'image/webp',
  '.avif': 'image/avif', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
}));

function credentials(environment, variable, name) {
  const file = environment[`${variable}_FILE`];
  if (file) return readFileSync(file, 'utf8').trim();
  if (environment[variable] !== undefined) return environment[variable].trim();
  if (environment.CREDENTIALS_DIRECTORY) {
    try {
      return readFileSync(join(environment.CREDENTIALS_DIRECTORY, name), 'utf8').trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return '';
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function body(req) {
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Send a JSON object.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16384) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Report a fixed error without echoing potentially sensitive input.
  }
  throw new HttpError(400, 'Send a valid JSON object.');
}

function assertSameOrigin(req) {
  const origin = req.headers.origin;
  let originalHost;
  if (origin) {
    try {
      originalHost = new URL(origin).host;
    } catch {
      throw new HttpError(403, 'Cross-origin changes are unavailable.');
    }
  }
  if ((origin && originalHost !== req.headers.host) ||
    ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
    throw new HttpError(403, 'Cross-origin changes are unavailable.');
  }
}

function settingsPatch(original, update, gateway) {
  const settings = structuredClone(original);
  if ('gatewayUrl' in update) settings.gatewayUrl = gateway.validate(update.gatewayUrl);
  if ('reconnect' in update) {
    if (typeof update.reconnect !== 'boolean') throw new HttpError(400, 'Invalid reconnection setting.');
    settings.reconnect = update.reconnect;
  }
  if ('pollSeconds' in update) {
    if (!Number.isInteger(update.pollSeconds) || (update.pollSeconds !== 0 && (update.pollSeconds < 2 || update.pollSeconds > 120))) {
      throw new HttpError(400, 'Polling interval must be zero or between 2 and 120 seconds.');
    }
    settings.pollSeconds = update.pollSeconds;
  }
  if ('alerts' in update) {
    if (typeof update.alerts?.gateway !== 'boolean') throw new HttpError(400, 'Invalid gateway alarm setting.');
    settings.alerts.gateway = update.alerts.gateway;
  }
  if ('probes' in update) {
    if (!Array.isArray(update.probes) || update.probes.length !== 4) throw new HttpError(400, 'Supply four probe settings.');
    const physical = new Set();
    for (const id of probeIds) {
      const incoming = update.probes.find((value) => value?.id === id);
      if (!incoming) throw new HttpError(400, 'Each probe setting needs a unique ID.');
      const probe = settings.probes[id - 1];
      for (const key of ['name', 'deviceId', 'channel', 'targetC', 'color', 'alerts', 'approachC', 'aboveC', 'dropC']) {
        if (key in incoming) probe[key] = incoming[key];
      }
      if (typeof probe.name !== 'string' || !probe.name.trim() || [...probe.name].length > 40 || /[\p{C}]/u.test(probe.name)
        || (probe.deviceId !== null && (typeof probe.deviceId !== 'string' || !probe.deviceId.length || probe.deviceId.length > 128))
        || !probeIds.includes(probe.channel) || typeof probe.color !== 'string' || !/^#[\da-f]{6}$/i.test(probe.color)
        || typeof probe.alerts !== 'boolean'
        || (probe.targetC !== null && (!Number.isFinite(probe.targetC) || probe.targetC < -60 || probe.targetC > 350))
        || [probe.approachC, probe.aboveC, probe.dropC].some((value) => !Number.isFinite(value) || value < 0.1 || value > 100)) {
        throw new HttpError(400, 'Invalid probe name, assignment, target, colour, or alert thresholds.');
      }
      probe.name = probe.name.trim();
      if (!probe.deviceId) continue;
      const key = `${probe.deviceId}:${probe.channel}`;
      if (physical.has(key)) throw new HttpError(409, 'A physical probe can only be assigned once.');
      physical.add(key);
    }
  }
  return settings;
}

function csvValue(value) {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  const safe = /^[\t\r\n =+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

async function csv(req, res, filename, rows) {
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${filename}"`,
  });
  res.write('observed_at_utc,probe,temperature_c,status,device_id,channel\r\n');
  for (const row of rows) {
    if (req.destroyed || res.destroyed) break;
    const line = [row.at, row.probeId, row.temperatureC, row.status, row.deviceId, row.channel].map(csvValue);
    if (!res.write(`${line.join(',')}\r\n`)) {
      const pressure = AbortSignal.timeout(15000);
      try {
        await once(res, 'drain', { signal: pressure });
      } catch {
        res.destroy();
        return;
      }
    }
  }
  res.end();
}

function serveStatic(req, res, root, pathname) {
  const path = pathname === '/' ? '/index.html' : pathname;
  const filename = resolve(root, `.${path}`);
  const type = types.get(extname(filename));
  if (!type || !filename.startsWith(root + sep) || path.split('/').some((part) => part.startsWith('.'))) return false;
  const info = statSync(filename, { throwIfNoEntry: false });
  if (!info?.isFile()) return false;
  const fingerprinted = /^\/assets\/[^/]+-[\w-]{8}\.(css|js|woff2)$/.test(path);
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': info.size,
    'Cache-Control': fingerprinted ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(filename).on('error', () => res.destroy()).pipe(res);
  return true;
}

export function lanControlNetwork(host, interfaces = networkInterfaces()) {
  if (!isIPv4(host) || !privateAddresses.check(host)) return null;
  const adapter = Object.values(interfaces).flat().find((entry) => entry.address === host && !entry.internal);
  if (!adapter?.cidr) return null;
  // Match the actual interface subnet and constrain it to private IPv4.
  const network = new BlockList();
  network.addSubnet(host, Number(adapter.cidr.split('/')[1]));
  return (address) => isIPv4(address) && privateAddresses.check(address) && network.check(address);
}

function legacyNames(path) {
  if (!path) return [];
  try {
    const names = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(names) || names.length !== 4 || names.some(name =>
      typeof name !== 'string' || !name.trim() || [...name].length > 40 || /[\p{C}]/u.test(name))) {
      throw new Error('Invalid legacy probe names');
    }
    return names;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Could not import legacy probe names; the original file is retained.');
    return [];
  }
}

function historyMinutes(url) {
  const minutes = url.searchParams.get('minutes');
  if (minutes !== null && !['15', '30', '60', 'all', ''].includes(minutes)) throw new HttpError(400, 'Invalid history window.');
  return Number(minutes) || null;
}

export function createApp(environment = process.env) {
  const host = environment.HOST || '127.0.0.1';
  const port = Number(environment.PORT || 8088);
  const origin = gatewayOrigin(environment.PITBLU_CORE_URL || 'http://127.0.0.1:8080');
  const allowedOrigins = (environment.PITBLU_CORE_ALLOWED_ORIGINS || '').split(',')
    .map((address) => address.trim()).filter(Boolean).map(gatewayOrigin);
  const token = credentials(environment, 'PITBLU_CORE_TOKEN', 'core-token');
  const code = credentials(environment, 'PITBLU_OPERATOR_CODE', 'operator-code');
  if (code && (code.length < 12 || code.length > 250)) throw new Error('Operator code must be 12–250 characters.');
  const cookieFlags = `HttpOnly; SameSite=Strict; Path=/${environment.PITBLU_SECURE_COOKIES === '1' ? '; Secure' : ''}`;
  const localControl = loopbacks.has(host) && environment.PITBLU_LOCAL_CONTROL === '1';
  const lanControl = environment.PITBLU_LAN_CONTROL === '1' ? lanControlNetwork(host) : null;
  if (environment.PITBLU_LAN_CONTROL === '1' && !lanControl) {
    throw new Error('LAN control requires HOST to be a private IPv4 address assigned to this server.');
  }
  const sessions = new Map();
  const clients = new Set();
  const operatorTries = [];
  const store = new Store(environment.PITBLU_DB || resolve('data/state.sqlite3'), origin, {
    deviceId: environment.PITBLU_DEFAULT_DEVICE || null,
    names: legacyNames(environment.PITBLU_LEGACY_NAMES),
  });
  const dist = resolve(environment.PITBLU_DIST || 'dist');
  const getProbes = () => store.settings.probes.map((probe) => gateway.assigned(probe));
  let queued;
  let previousState;
  let lastSignal;

  function sessionKey(req) {
    return req.headers.cookie?.split(';').map((value) => value.trim()).find((value) => value.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
  }

  function directControl(req) {
    if (lanControl?.(req.socket.remoteAddress)) {
      if (req.headers.host === host || req.headers.host === `${host}:${req.socket.localPort}`) return true;
    }
    if (localControl && loopbacks.has(req.socket.remoteAddress)) {
      try {
        if (loopbacks.has(new URL(`http://${req.headers.host}`).hostname.replace(/^\[|\]$/g, ''))) return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  function canControl(req) {
    return directControl(req) || (sessions.get(sessionKey(req)) ?? 0) > Date.now();
  }

  function viewerState(req, snapshot) {
    return { ...snapshot, canControl: canControl(req), operatorAvailable: Boolean(code) && !directControl(req) };
  }

  function state() {
    const cook = store.active();
    return {
      version, now: iso(), connection: gateway.view(), settings: store.settings, cook, probes: getProbes(),
      alarms: cook ? store.alarms(cook.id) : [],
    };
  }

  function publish(force = false) {
    const next = state();
    const signature = JSON.stringify({ ...next, now: null });
    if (!force && signature === previousState) return;
    previousState = signature;
    for (const { req, res } of clients) {
      if (res.writableLength > 64 * 1024) {
        res.destroy();
        continue;
      }
      res.write(`event: state\ndata: ${JSON.stringify(viewerState(req, next))}\n\n`);
    }
  }

  function update(force = false) {
    const cook = store.active();
    const connection = gateway.view();
    const probes = getProbes();
    const signal = JSON.stringify([cook?.id, connection.state, connection.reason, probes, store.settings]);
    if (signal !== lastSignal) {
      const at = iso();
      for (const probe of probes) if (probe.status !== 'live') store.rollingGap(probe.id, at, probe.status);
      if (cook) store.transaction(() => {
        for (const probe of probes) if (probe.status !== 'live') store.gap(cook.id, probe.id, at, probe.status);
        store.reconcileAlarms(cook, probes, connection, at);
      });
    }
    lastSignal = signal;
    publish(force);
  }

  function scheduleUpdate() {
    if (queued) return;
    queued = setTimeout(() => {
      queued = null;
      update();
    }, 35);
  }

  const gateway = new Gateway({
    origin, allowedOrigins, token, settings: () => store.settings,
    onChange: scheduleUpdate, onReading: (sample) => store.record(sample),
    onInterruption: () => {
      const cook = store.active();
      const at = iso();
      const probes = getProbes().filter(probe => probe.status === 'live');
      for (const probe of probes) store.rollingGap(probe.id, at, 'stream-interrupted');
      if (cook) store.transaction(() => {
        for (const probe of probes) store.gap(cook.id, probe.id, at, 'stream-interrupted');
      });
    },
  });
  try {
    gateway.validate(store.settings.gatewayUrl);
  } catch {
    store.saveSettings({ ...store.settings, gatewayUrl: origin });
  }
  store.startupGaps();
  const health = setInterval(() => {
    update();
    for (const [key, until] of sessions) if (until <= Date.now()) sessions.delete(key);
  }, 1000).unref();
  const heartbeat = setInterval(() => {
    for (const { res } of clients) res.write(': heartbeat\n\n');
  }, 20000).unref();

  async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = decodeURIComponent(url.pathname);
      const method = req.method;
      if (path === '/health' && method === 'GET') return json(res, 200, { status: 'ok' });
      if (!path.startsWith('/api/')) {
        if (['GET', 'HEAD'].includes(method) && serveStatic(req, res, dist, path)) return;
        return json(res, 404, { error: 'Page not found' });
      }
      const control = canControl(req);
      if (method !== 'GET') {
        assertSameOrigin(req);
        if (method === 'POST' && path === '/api/operator/login') {
          const { code: submitted } = await body(req);
          const now = Date.now();
          while (operatorTries[0] < now - 60000) operatorTries.shift();
          if (operatorTries.length >= 12) throw new HttpError(429, 'Wait one minute before retrying.');
          const supplied = Buffer.from(typeof submitted === 'string' ? submitted : '');
          const expected = Buffer.from(code);
          if (!code || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            operatorTries.push(now);
            throw new HttpError(401, 'The operator code was not accepted.');
          }
          if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
          sessions.delete(sessionKey(req));
          const key = randomBytes(32).toString('base64url');
          sessions.set(key, now + age * 1000);
          res.setHeader('Set-Cookie', `${cookieName}=${key}; Max-Age=${age}; ${cookieFlags}`);
          return json(res, 200, { canControl: true });
        }
        if (method === 'POST' && path === '/api/operator/logout') {
          sessions.delete(sessionKey(req));
          res.setHeader('Set-Cookie', `${cookieName}=; Max-Age=0; ${cookieFlags}`);
          return json(res, 200, { canControl: directControl(req) });
        }
        if (!control) throw new HttpError(403, 'Operator access is required to make changes.');
      }

      if (method === 'GET' && path === '/api/state') return json(res, 200, viewerState(req, state()));
      if (method === 'GET' && path === '/api/events') {
        if (clients.size >= 32) throw new HttpError(429, 'Too many dashboard connections.');
        res.writeHead(200, {
          'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
        });
        res.write(`event: state\ndata: ${JSON.stringify(viewerState(req, state()))}\n\n`);
        const client = { req, res };
        clients.add(client);
        res.on('close', () => clients.delete(client));
        return;
      }
      if (method === 'POST' && path === '/api/connection/test') {
        const input = await body(req);
        return json(res, 200, await gateway.test(input.gatewayUrl ?? gateway.url));
      }
      if (method === 'PATCH' && path === '/api/settings') {
        const patch = await body(req);
        const before = store.settings;
        const next = settingsPatch(before, patch, gateway);
        store.saveSettings(next);
        if (before.gatewayUrl !== next.gatewayUrl || before.reconnect !== next.reconnect
          || before.pollSeconds !== next.pollSeconds) gateway.start();
        update(true);
        return json(res, 200, next);
      }
      if (path === '/api/history' && method === 'GET') return json(res, 200, store.history(null, historyMinutes(url)));
      if (path === '/api/cooks' && method === 'GET') return json(res, 200, store.cooks());
      if (path === '/api/cooks' && method === 'POST') {
        const cook = store.start();
        update(true);
        return json(res, 201, cook);
      }
      const cookPath = path.match(/^\/api\/cooks\/(\d+)\/(end|resume|reset|history|export\.csv)$/);
      if (cookPath) {
        const id = Number(cookPath[1]);
        const action = cookPath[2];
        if (method === 'GET' && action === 'history') {
          return json(res, 200, store.history(id, historyMinutes(url)));
        }
        if (method === 'GET' && action === 'export.csv') return await csv(req, res, `pitblu-cook-${id}.csv`, store.csv(id));
        if (method === 'POST' && ['end', 'resume', 'reset'].includes(action)) {
          const cook = store.changeCook(id, action);
          update(true);
          return json(res, 200, cook);
        }
      }
      const alarmPath = path.match(/^\/api\/alarms\/(\d+)\/ack$/);
      if (method === 'POST' && alarmPath) {
        store.acknowledge(Number(alarmPath[1]));
        publish(true);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'API route not found' });
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) json(res, error.status, { error: error.message });
      else if (error instanceof URIError) json(res, 400, { error: 'Invalid request path.' });
      else {
        console.error('Dashboard request failed:', error.code || error.name);
        json(res, 500, { error: 'The application could not complete the request.' });
      }
    }
  }

  const server = createServer(handler);
  server.on('close', () => {
    gateway.close();
    clearTimeout(queued);
    clearInterval(health);
    clearInterval(heartbeat);
    store.db.close();
  });
  return {
    server, store, gateway, host, port,
    start: async () => {
      server.listen(port, host);
      await once(server, 'listening');
      gateway.start();
    },
    close: async () => {
      for (const { res } of clients) res.end();
      server.close();
      await once(server, 'close');
    },
  };
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  try {
    const app = createApp();
    await app.start();
    console.log(`Pitblu Simple listening on ${app.host}:${app.port}`);
    process.on('SIGINT', () => void app.close());
    process.on('SIGTERM', () => void app.close());
  } catch (error) {
    console.error('Pitblu Simple could not start:', error.message);
    process.exitCode = 1;
  }
}
