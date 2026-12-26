import { setTimeout as delay } from 'node:timers/promises';
import { HttpError, iso } from './store.mjs';

const offlineStates = new Set(['disconnected', 'backoff', 'unsupported', 'discovered']);
const sourceNames = new Set(['physical', 'simulated']);

export function gatewayOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, 'Enter a complete gateway address including http:// or https://.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash || url.pathname !== '/') {
    throw new HttpError(400, 'The gateway address must be an HTTP(S) origin without credentials or a path.');
  }
  return url.origin;
}

export function observation(value) {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at < Date.now() + 60000 ? iso(at) : null;
}

function probeStatus(available, present, fresh, errorCode) {
  if (errorCode === 'disconnected') return 'disconnected';
  if (!fresh || errorCode === 'stale') return 'stale';
  if (available === true && present === false) return 'unplugged';
  if (available === true && present === true) return 'live';
  return 'waiting';
}

export function normalizeProbe(deviceId, reading) {
  if (!reading || ![1, 2, 3, 4].includes(reading.probe) || !sourceNames.has(reading.source)) return null;
  const at = observation(reading.observedAt);
  if (!at) return null;
  let status = probeStatus(reading.available, reading.present, reading.fresh, reading.errorCode);
  if (reading.source !== 'physical') status = 'simulated';
  if (status === 'live' && !Number.isFinite(reading.temperatureC)) status = 'waiting';
  return {
    deviceId, channel: reading.probe, at, status, source: reading.source,
    temperatureC: status === 'live' ? reading.temperatureC : null,
  };
}

export async function readSse(body, onEvent, onActivity = () => {}) {
  let buffer = '';
  let data = [];
  let eventName = '';
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    onActivity();
    buffer += chunk;
    if (buffer.length > 131072) throw new Error('Oversize gateway event');
    let next = buffer.indexOf('\n');
    while (next >= 0) {
      const line = buffer.slice(0, next).replace(/\r$/, '');
      buffer = buffer.slice(next + 1);
      next = buffer.indexOf('\n');
      if (!line) {
        const message = data.join('\n');
        data = [];
        const name = eventName;
        eventName = '';
        if (!message) continue;
        let event;
        try {
          event = JSON.parse(message);
        } catch {
          continue;
        }
        if (event?.schemaVersion === 1 && event.type === name && typeof event.sessionId === 'string'
          && Number.isSafeInteger(event.sequence) && sourceNames.has(event.source) && event.data
          && observation(event.observedAt)) onEvent(event);
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
        if (data.length > 100) throw new Error('Oversize gateway event');
      } else if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      }
    }
  }
}

class GatewayError extends Error {
  constructor(message, status = 0, retryAfterMs = 0) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class Gateway {
  constructor({ origin, allowedOrigins, token, settings, onChange, onReading, onInterruption }) {
    this.origin = origin;
    this.allowedOrigins = new Set([origin, ...allowedOrigins]);
    this.token = token;
    this.settings = settings;
    this.onChange = onChange;
    this.onReading = onReading;
    this.onInterruption = onInterruption;
    this.controller = null;
    this.reset();
  }

  reset() {
    this.state = 'reconnecting';
    this.reason = null;
    this.version = null;
    this.sessionId = null;
    this.devices = new Map();
    this.probes = new Map();
    this.sequences = new Map();
    this.staleAfter = 15000;
    this.heartbeatInterval = 60000;
    this.configSession = null;
  }

  validate(value) {
    const origin = gatewayOrigin(value);
    if (!this.allowedOrigins.has(origin)) {
      throw new HttpError(403, 'This gateway address is outside the server’s configured allowlist.');
    }
    return origin;
  }

  get url() {
    return this.settings().gatewayUrl;
  }

  async request(url, path, signal, eventStream = false) {
    const headers = { Accept: eventStream ? 'text/event-stream' : 'application/json' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let response;
    try {
      response = await fetch(new URL(path, this.validate(url)), { headers, signal, redirect: 'error' });
    } catch {
      throw new GatewayError('Gateway connection unavailable');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const retryAfter = Number(response.headers.get('retry-after'));
      const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0;
      throw new GatewayError(response.status === 401 || response.status === 403
        ? 'Gateway credentials were rejected' : `Gateway returned HTTP ${response.status}`, response.status, retryAfterMs);
    }
    if (eventStream) {
      if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) {
        await response.body?.cancel();
        throw new GatewayError('Gateway event stream unavailable');
      }
      return response.body;
    }
    try {
      return await response.json();
    } catch {
      throw new GatewayError('Gateway returned invalid JSON');
    }
  }

  async snapshot(url, signal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    // Authentication is shared with the other Pitblu clients on the gateway.
    const status = await this.request(url, '/api/v1/status', deadline);
    const devices = await this.request(url, '/api/v1/devices', deadline);
    if (typeof status?.sessionId !== 'string' || !Array.isArray(devices)) {
      throw new GatewayError('Gateway returned an incompatible API response');
    }
    const probes = new Map();
    const deviceMap = new Map();
    for (const device of devices) {
      if (typeof device?.deviceId !== 'string') continue;
      const id = device.deviceId;
      const item = {
        id, name: device.friendlyName || device.name || id, state: device.observedState || 'unknown',
        source: sourceNames.has(device.heartbeat?.source) ? device.heartbeat.source : null,
        battery: null, heartbeat: device.heartbeat?.status ?? null,
      };
      deviceMap.set(id, item);
      if (offlineStates.has(item.state)) continue;
      const path = `/api/v1/devices/${encodeURIComponent(id)}`;
      try {
        const values = await this.request(url, `${path}/probes`, deadline);
        const battery = await this.request(url, `${path}/battery`, deadline);
        if (!Array.isArray(values)) throw new GatewayError('Gateway returned incompatible probe data');
        item.source ??= values.find((value) => sourceNames.has(value?.source))?.source ?? null;
        if (battery?.available === true && battery.fresh === true && battery.source === 'physical'
          && Number.isFinite(battery.percentage)) item.battery = battery.percentage;
        for (const value of values) {
          const reading = normalizeProbe(id, value);
          if (reading) probes.set(`${id}:${reading.channel}`, reading);
        }
      } catch (error) {
        if (error.status !== 404) throw error;
        deviceMap.delete(id);
      }
    }
    const configuration = this.configSession === status.sessionId ? null
      : await this.request(url, '/api/v1/config', deadline).catch(() => null);
    return { status, devices: deviceMap, probes, configuration };
  }

  async test(value) {
    const url = this.validate(value);
    try {
      const snapshot = await this.snapshot(url, AbortSignal.timeout(5000));
      return { ok: true, version: snapshot.status.version ?? null, reason: null, devices: [...snapshot.devices.values()] };
    } catch (error) {
      return { ok: false, version: null, reason: error.message, devices: [] };
    }
  }

  fromSnapshot(snapshot) {
    if (snapshot.status.sessionId !== this.sessionId) this.sequences.clear();
    this.sessionId = snapshot.status.sessionId;
    this.version = typeof snapshot.status.version === 'string' ? snapshot.status.version : null;
    if (this.configSession !== this.sessionId) {
      const settings = snapshot.configuration?.settings;
      const staleSeconds = settings?.['polling.stale_after']?.value;
      const heartbeatSeconds = settings?.['polling.availability_heartbeat']?.value;
      const valid = (value) => typeof value === 'number' && value > 0 && value <= 3600;
      this.staleAfter = valid(staleSeconds) ? staleSeconds * 1000 : 15000;
      this.heartbeatInterval = valid(heartbeatSeconds) ? heartbeatSeconds * 1000 : 60000;
      this.configSession = this.sessionId;
    }
    this.devices = snapshot.devices;
    this.probes = snapshot.probes;
    for (const probe of this.probes.values()) this.onReading(probe);
  }

  view() {
    return { state: this.state, reason: this.reason, url: this.url, version: this.version, devices: [...this.devices.values()] };
  }

  assigned(probe) {
    const key = `${probe.deviceId}:${probe.channel}`;
    const reading = this.probes.get(key);
    const device = this.devices.get(probe.deviceId);
    let status = reading?.status || 'waiting';
    if (!probe.deviceId) status = 'unassigned';
    else if (!['live', 'polling'].includes(this.state)) status = 'disconnected';
    else if (!device || offlineStates.has(device.state)) status = 'disconnected';
    else if (device.source === 'simulated' || reading?.source === 'simulated') status = 'simulated';
    else if (reading && ['live', 'unplugged'].includes(status)
      && Date.now() - Date.parse(reading.at) >= this.staleAfter) status = 'stale';
    return {
      id: probe.id, status, temperatureC: status === 'live' ? reading.temperatureC : null, observedAt: reading?.at ?? null,
    };
  }

  process(event) {
    if (event.sessionId !== this.sessionId) return false;
    if (!event.deviceId) {
      return !(event.type === 'service.availability' && event.data.available === false);
    }
    const device = this.devices.get(event.deviceId);
    if (!device) return false;
    const at = observation(event.observedAt);
    const key = `${event.deviceId}:${event.probe}`;
    const sequenceKey = `${event.type}:${key}`;
    if (event.sequence <= (this.sequences.get(sequenceKey) ?? -1)) return true;
    this.sequences.set(sequenceKey, event.sequence);
    const data = event.data;
    if (event.type === 'device.connection' && typeof data.state === 'string') device.state = data.state;
    if (event.type === 'device.availability' && data.available === false && data.reason === 'disconnected') {
      device.state = 'disconnected';
    }
    if (event.type === 'thermometer.heartbeat') device.heartbeat = data.status;
    if (event.type === 'device.battery') {
      device.battery = event.source === 'physical' && data.available === true && Number.isFinite(data.percentage)
        ? data.percentage : null;
    }
    if (event.type.startsWith('probe.') && [1, 2, 3, 4].includes(event.probe)) {
      const previous = this.probes.get(key);
      let next;
      if (event.type === 'probe.temperature' && Number.isFinite(data.temperatureC)) {
        next = {
          deviceId: event.deviceId, channel: event.probe, at, source: event.source,
          status: event.source === 'physical' ? 'live' : 'simulated',
          temperatureC: event.source === 'physical' ? data.temperatureC : null,
        };
        this.onReading(next);
      }
      if (event.type === 'probe.availability' && !(data.available === true && data.present === true)) {
        next = {
          deviceId: event.deviceId, channel: event.probe, at, source: event.source,
          status: event.source === 'physical' ? probeStatus(data.available, data.present, true, data.reason) : 'simulated',
          temperatureC: null,
        };
      }
      if (next && (!previous || at >= previous.at)) this.probes.set(key, next);
    }
    this.onChange();
    return true;
  }

  start() {
    this.close();
    this.reset();
    this.controller = new AbortController();
    void this.run(this.url, this.controller.signal);
  }

  close() {
    this.controller?.abort();
  }

  update(state, reason = null) {
    this.state = state;
    this.reason = reason;
    this.onChange();
  }

  async run(url, signal) {
    let backoff = 1000;
    let lastPollAt = 0;
    try {
      while (!signal.aborted) {
        try {
          await this.stream(url, signal);
        } catch (error) {
          if (signal.aborted) return;
          const { reconnect, pollSeconds } = this.settings();
          if (this.state === 'live') {
            backoff = 1000;
            this.onInterruption();
          }
          if (this.state !== 'polling') this.update(reconnect ? 'reconnecting' : 'disconnected', error.message);
          if (!reconnect && !pollSeconds) return;
          if (error.status === 429) await delay(Math.max(1000, error.retryAfterMs), undefined, { signal });
          if (!reconnect) {
            await this.poll(url, signal);
            return;
          }
          const deadline = Date.now() + backoff;
          while (!signal.aborted && Date.now() < deadline) {
            if (pollSeconds && Date.now() - lastPollAt >= pollSeconds * 1000) {
              lastPollAt = Date.now();
              await this.pollOnce(url, signal, error.message);
            }
            const pollAt = pollSeconds ? lastPollAt + pollSeconds * 1000 : deadline;
            await delay(Math.max(0, Math.min(deadline, pollAt) - Date.now()), undefined, { signal });
          }
          backoff = Math.min(backoff * 2, 30000);
        }
      }
    } catch (error) {
      if (!signal.aborted) this.update('disconnected', error.message);
    }
  }

  async poll(url, signal) {
    while (!signal.aborted) {
      await this.pollOnce(url, signal);
      await delay(this.settings().pollSeconds * 1000, undefined, { signal });
    }
  }

  async pollOnce(url, signal, streamReason = null) {
    try {
      const snapshot = await this.snapshot(url, signal);
      if (signal.aborted) return;
      this.fromSnapshot(snapshot);
      this.update('polling', streamReason);
    } catch (error) {
      if (signal.aborted) return;
      if (this.state === 'polling') this.onInterruption();
      this.update('disconnected', error.message);
    }
  }

  async stream(url, parentSignal) {
    const controller = new AbortController();
    const signal = AbortSignal.any([parentSignal, controller.signal]);
    let activityAt = Date.now();
    let reconciliationAt = Date.now();
    let attached = false;
    let buffer = [];
    let overflow = false;
    const interval = setInterval(() => {
      const timeout = attached ? this.heartbeatInterval + Math.max(10000, this.heartbeatInterval / 2) : 5000;
      if (Date.now() - activityAt > timeout) controller.abort(new GatewayError('Gateway event stream timed out'));
    }, 500);
    let drain;
    let reconcile;
    try {
      const stream = await this.request(url, '/api/v1/events/stream', signal, true);
      attached = true;
      activityAt = Date.now();
      drain = readSse(stream, (event) => {
        if (signal.aborted) return;
        if (buffer) {
          if (buffer.length < 1000) buffer.push(event);
          else overflow = true;
        } else if (!this.process(event)) {
          buffer = [event];
          void refresh().catch((error) => controller.abort(error));
        }
      }, () => { activityAt = Date.now(); });
      void drain.catch(() => {});
      const refresh = async () => {
        const snapshot = await this.snapshot(url, signal);
        if (signal.aborted) return;
        if (overflow) throw new GatewayError('Gateway reconciliation window overflowed');
        this.fromSnapshot(snapshot);
        this.update('live');
        for (const event of buffer) this.process(event);
        buffer = null;
        reconciliationAt = Date.now();
      };
      await refresh();
      reconcile = setInterval(() => {
        if (buffer || signal.aborted || Date.now() - reconciliationAt < 15000) return;
        buffer = [];
        void refresh().catch((error) => controller.abort(error));
      }, 3000);
      await drain;
      if (!signal.aborted) throw new GatewayError('Gateway event stream closed');
      if (!parentSignal.aborted) throw signal.reason;
    } catch (error) {
      if (controller.signal.aborted && !parentSignal.aborted) throw controller.signal.reason;
      throw error;
    } finally {
      clearInterval(interval);
      clearInterval(reconcile);
      controller.abort();
    }
  }
}
