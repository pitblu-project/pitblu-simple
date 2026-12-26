import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const probeIds = [1, 2, 3, 4];
export const iso = (value = Date.now()) => new Date(value).toISOString();
const rollingWindow = 60 * 60 * 1000;
const cookFields = 'id, started_at AS startedAt, ended_at AS endedAt, timer_start_at AS timerStartAt';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function defaultSettings(gatewayUrl, { names = [], deviceId = null } = {}) {
  return {
    gatewayUrl,
    reconnect: true,
    pollSeconds: 10,
    alerts: { gateway: true },
    probes: probeIds.map((id) => ({
      id, name: names[id - 1] ?? `Probe 0${id}`, deviceId, channel: id,
      targetC: null, color: id <= 2 ? '#52ffd0' : '#ffc65c', alerts: true,
      approachC: 4, aboveC: 5, dropC: 5,
    })),
  };
}

export class Store {
  constructor(path, gatewayUrl, defaults = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cooks (
        id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT, timer_start_at TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_cook ON cooks(active) WHERE active = 1;
      CREATE TABLE IF NOT EXISTS assignments (
        cook_id INTEGER NOT NULL REFERENCES cooks(id), probe_id INTEGER NOT NULL,
        device_id TEXT NOT NULL, channel INTEGER NOT NULL, name TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT,
        PRIMARY KEY(cook_id, probe_id, start_at)
      );
      CREATE INDEX IF NOT EXISTS assignments_physical
        ON assignments(device_id, channel, start_at, end_at);
      CREATE TABLE IF NOT EXISTS readings (
        cook_id INTEGER NOT NULL REFERENCES cooks(id), probe_id INTEGER NOT NULL,
        at TEXT NOT NULL, temperature REAL, status TEXT NOT NULL, device_id TEXT, channel INTEGER,
        PRIMARY KEY(cook_id, probe_id, at, status)
      ) WITHOUT ROWID;
      CREATE TEMP TABLE rolling_readings (
        cook_id INTEGER NOT NULL DEFAULT 0, probe_id INTEGER NOT NULL,
        at TEXT NOT NULL, temperature REAL, status TEXT NOT NULL,
        PRIMARY KEY(probe_id, at, status)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS alarms (
        id INTEGER PRIMARY KEY, cook_id INTEGER NOT NULL REFERENCES cooks(id),
        probe_id INTEGER NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, acknowledged_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_alarm
        ON alarms(cook_id, probe_id, type) WHERE active = 1;
      CREATE TABLE IF NOT EXISTS cook_events (
        cook_id INTEGER NOT NULL REFERENCES cooks(id), at TEXT NOT NULL, type TEXT NOT NULL
      );
    `);
    const saved = this.db.prepare('SELECT data FROM settings WHERE id = 1').get();
    this.settings = saved ? JSON.parse(saved.data) : defaultSettings(gatewayUrl, defaults);
    if (!saved && (defaults.deviceId || defaults.names?.length)) {
      this.db.prepare('INSERT INTO settings(id,data) VALUES(1,?)').run(JSON.stringify(this.settings));
    }
    this.addRolling = this.db.prepare(
      'INSERT OR IGNORE INTO rolling_readings(probe_id,at,temperature,status) VALUES (?,?,?,?)'
    );
    this.latestRolling = this.db.prepare(
      'SELECT at,status FROM rolling_readings WHERE probe_id = ? ORDER BY at DESC,status LIMIT 1'
    );
    this.trimRolling = this.db.prepare('DELETE FROM rolling_readings WHERE probe_id = ? AND at < ?');
    this.capRolling = this.db.prepare(
      'DELETE FROM rolling_readings WHERE probe_id = ? AND at < (' +
      'SELECT at FROM rolling_readings WHERE probe_id = ? ORDER BY at DESC,status LIMIT 1 OFFSET 4095)'
    );
    this.rollingSince = new Map();
    this.addReading = this.db.prepare(`
      INSERT OR IGNORE INTO readings(cook_id,probe_id,at,temperature,status,device_id,channel)
      VALUES (?,?,?,?,?,?,?)
    `);
    this.matchAssignments = this.db.prepare(`
      SELECT cook_id AS cookId, probe_id AS probeId FROM assignments
      WHERE device_id = ? AND channel = ? AND start_at <= ? AND (end_at IS NULL OR end_at > ?)
    `);
    this.latestReading = this.db.prepare(`
      SELECT at, temperature, status FROM readings WHERE cook_id = ? AND probe_id = ?
      ORDER BY at DESC, status LIMIT 1
    `);
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  active() {
    return this.db.prepare(`SELECT ${cookFields} FROM cooks WHERE active = 1`).get() ?? null;
  }

  getCook(id) {
    const cook = this.db.prepare(`SELECT ${cookFields} FROM cooks WHERE id = ?`).get(id);
    if (!cook) throw new HttpError(404, 'Cook not found');
    return cook;
  }

  cooks() {
    return this.db.prepare(`SELECT ${cookFields} FROM cooks ORDER BY id DESC`).all();
  }

  event(id, at, type) {
    this.db.prepare('INSERT INTO cook_events(cook_id, at, type) VALUES(?, ?, ?)').run(id, at, type);
  }

  openAssignments(id, probes, at) {
    const insert = this.db.prepare(`
      INSERT INTO assignments(cook_id,probe_id,device_id,channel,name,start_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(cook_id,probe_id,start_at) DO UPDATE SET
        device_id = excluded.device_id, channel = excluded.channel, name = excluded.name, end_at = NULL
    `);
    for (const probe of probes) {
      if (probe.deviceId) insert.run(id, probe.id, probe.deviceId, probe.channel, probe.name, at);
    }
  }

  closeAssignments(id, at, probeId = null) {
    this.db.prepare(`
      UPDATE assignments SET end_at = ? WHERE cook_id = ? AND end_at IS NULL
      AND (? IS NULL OR probe_id = ?)
    `).run(at, id, probeId, probeId);
  }

  saveSettings(settings, at = iso()) {
    const cook = this.active();
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO settings(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data
      `).run(JSON.stringify(settings));
      if (!cook) return;
      for (const probe of settings.probes) {
        const before = this.settings.probes[probe.id - 1];
        if (before.deviceId === probe.deviceId && before.channel === probe.channel) continue;
        this.closeAssignments(cook.id, at, probe.id);
        this.gap(cook.id, probe.id, at, 'reassigned');
        this.setAlarms(cook.id, probe.id, [], at);
        this.openAssignments(cook.id, [probe], at);
      }
      if (settings.gatewayUrl !== this.settings.gatewayUrl) {
        for (const id of probeIds) this.gap(cook.id, id, at, 'gateway-changed');
      }
    });
    for (const probe of settings.probes) {
      const before = this.settings.probes[probe.id - 1];
      if (settings.gatewayUrl !== this.settings.gatewayUrl || before.deviceId !== probe.deviceId || before.channel !== probe.channel) {
        this.db.prepare('DELETE FROM rolling_readings WHERE probe_id = ?').run(probe.id);
        this.rollingSince.set(probe.id, at);
      }
    }
    this.settings = settings;
  }

  start(at = iso()) {
    if (this.active()) throw new HttpError(409, 'End the active cook before starting another.');
    return this.transaction(() => {
      const result = this.db.prepare('INSERT INTO cooks(started_at,timer_start_at) VALUES (?,?)').run(at, at);
      const id = Number(result.lastInsertRowid);
      this.openAssignments(id, this.settings.probes, at);
      this.event(id, at, 'start');
      return this.getCook(id);
    });
  }

  changeCook(id, action, at = iso()) {
    const active = this.active();
    const cook = this.getCook(id);
    if (action === 'resume') {
      if (active?.id === id) return cook;
      if (active) throw new HttpError(409, 'End the active cook before resuming another.');
    } else if (active?.id !== id) {
      if (action === 'end' && cook.endedAt) return cook;
      throw new HttpError(409, 'This cook is inactive.');
    }
    return this.transaction(() => {
      if (action === 'end') {
        this.db.prepare('UPDATE cooks SET active = 0, ended_at = ? WHERE id = ?').run(at, id);
        this.closeAssignments(id, at);
        for (const probeId of probeIds) this.gap(id, probeId, at, 'paused');
        this.db.prepare('UPDATE alarms SET active = 0 WHERE cook_id = ?').run(id);
      } else if (action === 'resume') {
        const timer = iso(Date.parse(cook.timerStartAt) + Date.parse(at) - Date.parse(cook.endedAt));
        this.db.prepare('UPDATE cooks SET active = 1, ended_at = NULL, timer_start_at = ? WHERE id = ?').run(timer, id);
        this.openAssignments(id, this.settings.probes, at);
      } else {
        this.db.prepare('UPDATE cooks SET timer_start_at = ? WHERE id = ?').run(at, id);
      }
      this.event(id, at, action);
      return this.getCook(id);
    });
  }

  record(probe) {
    if (probe.source !== 'physical' || probe.status !== 'live' || !Number.isFinite(probe.temperatureC)) return;
    const slot = this.settings.probes.find(item => item.deviceId === probe.deviceId && item.channel === probe.channel);
    const since = iso(Date.now() - rollingWindow);
    if (slot && probe.at >= since && probe.at >= (this.rollingSince.get(slot.id) ?? '')) {
      this.addRolling.run(slot.id, probe.at, probe.temperatureC, 'live');
      this.trimRolling.run(slot.id, since);
      this.capRolling.run(slot.id, slot.id);
    }
    for (const match of this.matchAssignments.all(probe.deviceId, probe.channel, probe.at, probe.at)) {
      this.addReading.run(match.cookId, match.probeId, probe.at, probe.temperatureC, 'live', probe.deviceId, probe.channel);
    }
  }

  rollingGap(probeId, at, status) {
    const latest = this.latestRolling.get(probeId);
    if (!latest || latest.status !== 'live' || at < latest.at) return;
    this.addRolling.run(probeId, at, null, status);
  }

  gap(cookId, probeId, at, status) {
    const latest = this.latestReading.get(cookId, probeId);
    if (latest?.status === status || (latest && at < latest.at)) return;
    this.addReading.run(cookId, probeId, at, null, status, null, null);
  }

  startupGaps(at = iso()) {
    const cook = this.active();
    if (!cook) return;
    for (const id of probeIds) {
      const latest = this.latestReading.get(cook.id, id);
      if (!latest || latest.status !== 'live') continue;
      const expiry = Date.parse(latest.at) + 15000;
      if (expiry < Date.parse(at)) this.gap(cook.id, id, iso(expiry), 'service-restart');
    }
  }

  setAlarms(cookId, probeId, types, at) {
    const active = this.db.prepare('SELECT id,type FROM alarms WHERE cook_id = ? AND probe_id = ? AND active = 1')
      .all(cookId, probeId);
    const clear = this.db.prepare('UPDATE alarms SET active = 0 WHERE id = ?');
    const add = this.db.prepare('INSERT INTO alarms(cook_id,probe_id,type,at) VALUES (?,?,?,?)');
    for (const alarm of active) {
      if (!types.includes(alarm.type)) clear.run(alarm.id);
    }
    for (const type of types) {
      if (!active.some((alarm) => alarm.type === type)) add.run(cookId, probeId, type, at);
    }
  }

  reconcileAlarms(cook, probes, connection, at) {
    const peak = this.db.prepare(`
      SELECT max(temperature) AS temperature FROM readings
      WHERE cook_id = ? AND probe_id = ? AND at < ? AND at >= ?
      AND at > coalesce((
        SELECT max(at) FROM readings WHERE cook_id = ? AND probe_id = ?
        AND at < ? AND temperature IS NULL
      ), '')
    `);
    for (const probe of probes) {
      const setting = this.settings.probes[probe.id - 1];
      const types = [];
      if (setting.alerts && probe.status === 'live') {
        const temperature = probe.temperatureC;
        if (setting.targetC !== null) {
          if (temperature >= setting.targetC + setting.aboveC) types.push('above-target');
          else if (temperature >= setting.targetC) types.push('target-reached');
          else if (temperature >= setting.targetC - setting.approachC) types.push('approaching-target');
        }
        const since = iso(Date.parse(probe.observedAt) - 300000);
        const prior = peak.get(cook.id, probe.id, probe.observedAt, since, cook.id, probe.id, probe.observedAt);
        if (prior.temperature !== null && prior.temperature - temperature >= setting.dropC) types.push('temperature-drop');
      }
      if (setting.alerts && ['unplugged', 'disconnected'].includes(probe.status) &&
        ['live', 'polling'].includes(connection.state)) types.push('probe-disconnected');
      this.setAlarms(cook.id, probe.id, types, at);
    }
    this.setAlarms(cook.id, 0, this.settings.alerts.gateway &&
      ['reconnecting', 'disconnected'].includes(connection.state) && connection.reason !== null
      ? ['gateway-disconnected'] : [], at);
  }

  alarms(cookId) {
    return this.db.prepare(`
      SELECT id, cook_id AS cookId, nullif(probe_id, 0) AS probeId, type, at,
        acknowledged_at AS acknowledgedAt, active
      FROM alarms WHERE cook_id = ? ORDER BY id DESC LIMIT 80
    `).all(cookId).map((alarm) => ({ ...alarm, active: Boolean(alarm.active) }));
  }

  acknowledge(id, at = iso()) {
    const result = this.db.prepare(`
      UPDATE alarms SET acknowledged_at = coalesce(acknowledged_at, ?) WHERE id = ?
    `).run(at, id);
    if (!result.changes) throw new HttpError(404, 'Alarm not found');
  }

  history(id, minutes, now = iso()) {
    const rolling = id == null;
    const table = rolling ? 'rolling_readings' : 'readings';
    const key = id ?? 0;
    const cook = rolling ? null : this.getCook(id);
    const end = cook?.endedAt || now;
    const earliest = cook ? Date.parse(cook.startedAt) : Date.parse(end) - rollingWindow;
    const lower = minutes ? Date.parse(end) - minutes * 60000 : earliest;
    const from = Math.max(lower, earliest);
    const start = iso(from);
    const width = Math.max(1, Math.ceil((Date.parse(end) - from) / 320));
    const series = {};
    const stats = {};
    const range = this.db.prepare(`
      SELECT min(temperature) AS minimumC, max(temperature) AS maximumC,
        max(CASE WHEN temperature IS NOT NULL THEN at END) AS lastReadingAt
      FROM ${table} WHERE cook_id = ? AND probe_id = ? AND at BETWEEN ? AND ?
    `);
    const trend = this.db.prepare(`
      SELECT at, temperature FROM ${table} WHERE cook_id = ? AND probe_id = ?
      AND at BETWEEN ? AND ? AND temperature IS NOT NULL
      ORDER BY at LIMIT 1
    `);
    const temperatureAt = this.db.prepare(`
      SELECT temperature FROM ${table} WHERE cook_id = ? AND probe_id = ? AND at = ? AND temperature IS NOT NULL
    `);
    const lastGap = this.db.prepare(`
      SELECT max(at) AS at FROM ${table} WHERE cook_id = ? AND probe_id = ?
      AND at BETWEEN ? AND ? AND temperature IS NULL
    `);
    const graph = this.db.prepare(`
      WITH parts AS (
        SELECT at,temperature,status, cast((unixepoch(at,'subsec')*1000 - ?) / ? AS INTEGER) AS bucket,
          sum(temperature IS NULL) OVER (ORDER BY at,status) AS segment
        FROM ${table} WHERE cook_id = ? AND probe_id = ? AND at BETWEEN ? AND ?
      ), ranked AS (
        SELECT at,temperature,status,
          row_number() OVER (PARTITION BY bucket,segment ORDER BY temperature,at) AS low,
          row_number() OVER (PARTITION BY bucket,segment ORDER BY temperature DESC,at DESC) AS high,
          row_number() OVER (PARTITION BY bucket,segment ORDER BY at) AS first,
          row_number() OVER (PARTITION BY bucket,segment ORDER BY at DESC) AS last
        FROM parts WHERE temperature IS NOT NULL
      )
      SELECT at, temperature AS temperatureC FROM ranked WHERE low = 1 OR high = 1 OR first = 1 OR last = 1
      UNION ALL SELECT at, NULL AS temperatureC FROM parts WHERE temperature IS NULL
      ORDER BY at
    `);
    for (const probeId of probeIds) {
      const snapshot = range.get(key, probeId, start, end);
      const last = snapshot.lastReadingAt;
      let rateCPerMinute = null;
      if (last) {
        const floor = Math.max(from, Date.parse(last) - 300000);
        const gap = lastGap.get(key, probeId, iso(floor), last).at;
        const first = trend.get(key, probeId, gap ? iso(Date.parse(gap) + 1) : iso(floor), last);
        if (first && first.at < last) {
          const durationMinutes = (Date.parse(last) - Date.parse(first.at)) / 60000;
          rateCPerMinute = (temperatureAt.get(key, probeId, last).temperature - first.temperature) / durationMinutes;
        }
      }
      stats[probeId] = { ...snapshot, rateCPerMinute };
      series[probeId] = graph.all(from, width, key, probeId, start, end);
    }
    return { series, stats };
  }

  csv(id) {
    this.getCook(id);
    return this.db.prepare(`
      SELECT at, probe_id AS probeId, temperature AS temperatureC, status,
        device_id AS deviceId, channel FROM readings WHERE cook_id = ? ORDER BY at, probe_id, status
    `).iterate(id);
  }
}
