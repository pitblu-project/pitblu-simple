import { once } from 'node:events';
import { createServer } from 'node:http';
import { iso } from '../server/store.mjs';

export function frame(event) {
  return `id: test\r\nevent: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`;
}

export function mockCore({ authConcurrency = Infinity } = {}) {
  const streams = new Set();
  const requests = [];
  const accepted = 'integration-test-core-token';
  const timestamp = iso();
  const fixture = {
    sessionId: 'boot-1', source: 'physical', temperatures: [0, 39, 45, 50], absent: new Set(),
    lastAt: timestamp, sequence: 1, online: true, streamSupported: true, streams, requests,
    streamCount: 0, redirect: null, staleAfter: 15,
  };
  let authenticating = 0;
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    if (Number.isFinite(authConcurrency)) {
      if (authenticating >= authConcurrency) {
        res.writeHead(429, { 'Retry-After': '1' }).end();
        return;
      }
      authenticating++;
      await new Promise((resolve) => setTimeout(resolve, 25));
      authenticating--;
    }
    if (fixture.redirect) {
      res.writeHead(307, { Location: fixture.redirect });
      res.end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${accepted}`) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (!fixture.online) {
      res.writeHead(503);
      res.end();
      return;
    }
    if (req.url === '/api/v1/events/stream') {
      if (!fixture.streamSupported) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': heartbeat\n\n');
      fixture.streamCount++;
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    let data;
    const device = { deviceId: 'igrill-test', friendlyName: 'Test iGrill', observedState: 'polling',
      heartbeat: { source: fixture.source, status: 'healthy' } };
    if (req.url === '/api/v1/status') data = { version: '1.0.0', sessionId: fixture.sessionId };
    if (req.url === '/api/v1/devices') data = [device];
    if (req.url === '/api/v1/config') data = { settings: {
      'polling.stale_after': { value: fixture.staleAfter },
      'polling.availability_heartbeat': { value: 60 },
    } };
    if (req.url === '/api/v1/devices/igrill-test/probes') data = fixture.temperatures.map((temperatureC, index) => ({
      probe: index + 1, available: true, present: !fixture.absent.has(index + 1), fresh: true,
      temperatureC: fixture.absent.has(index + 1) ? null : temperatureC,
      observedAt: fixture.lastAt, sequence: fixture.sequence, source: fixture.source, errorCode: null,
    }));
    if (req.url === '/api/v1/devices/igrill-test/battery') data = {
      available: true, fresh: true, percentage: 84, source: fixture.source,
    };
    res.writeHead(data ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data ?? {}));
  });
  async function start() {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    return Object.assign(fixture, { url, env: { PITBLU_CORE_URL: url, PITBLU_CORE_TOKEN: accepted }, drop, close, publish });
  }
  function drop() {
    for (const stream of streams) stream.end();
  }
  async function close() {
    drop();
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
  function publish(probe, type, data) {
    const event = {
      schemaVersion: 1, eventId: `fixture-${fixture.sequence}`, sessionId: fixture.sessionId,
      type, observedAt: iso(), sequence: ++fixture.sequence, deviceId: 'igrill-test', probe, source: fixture.source, data,
    };
    fixture.lastAt = event.observedAt;
    if (type === 'probe.temperature') {
      fixture.temperatures[probe - 1] = data.temperatureC;
      fixture.absent.delete(probe);
    }
    if (type === 'probe.availability' && !data.present) fixture.absent.add(probe);
    for (const stream of streams) {
      const wire = frame(event);
      stream.write(wire.slice(0, 29));
      stream.write(wire.slice(29));
    }
    return event;
  }
  return Object.assign(fixture, { start });
}
