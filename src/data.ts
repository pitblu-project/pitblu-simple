import { useCallback, useEffect, useState } from 'react'

export const ids = [1, 2, 3, 4] as const
export type ProbeId = typeof ids[number]
export type ProbeState = 'live' | 'unassigned' | 'unplugged' | 'stale' | 'disconnected' | 'waiting' | 'simulated'
export type ConnectionState = 'live' | 'polling' | 'reconnecting' | 'disconnected'
export type Cook = { id: string | number; startedAt: string; endedAt: string | null; timerStartAt: string }
export type ProbeConfig = {
  id: ProbeId; name: string; deviceId: string | null; channel: number; targetC: number | null;
  color: string; alerts: boolean; approachC: number; aboveC: number; dropC: number
}
export type Probe = { id: ProbeId; status: ProbeState; temperatureC: number | null; observedAt: string | null }
export type Device = { id: string; name: string; state: string; source: string | null; battery: number | null }
export type Connection = { state: ConnectionState; url: string; version: string | null; reason: string | null; devices: Device[] }
export type Alarm = { id: string | number; cookId: string | number; probeId: ProbeId | null; type: string; at: string; acknowledgedAt: string | null; active?: boolean }
export type Settings = { gatewayUrl: string; reconnect: boolean; pollSeconds: number; alerts: { gateway: boolean }; probes: ProbeConfig[] }
export type State = {
  version: string; now: string; canControl: boolean; operatorAvailable?: boolean; connection: Connection; settings: Settings;
  cook: Cook | null; probes: Probe[]; alarms: Alarm[]
}
export type Point = { at: string; temperatureC: number | null }
export type Stats = { minimumC: number | null; maximumC: number | null; lastReadingAt: string | null; rateCPerMinute: number | null }
export type History = { series: Record<ProbeId, Point[]>; stats: Record<ProbeId, Stats> }
export type Unit = 'C' | 'F'
export type Window = '15' | '30' | '60' | 'all'

export const names = ids.map(id => 'Probe 0' + id)
export const colors = ['#66fbd2', '#66fbd2', '#ffe395', '#ffe395']
export const emptyProbes: ProbeConfig[] = ids.map((id, i) => ({
  id, name: names[i], color: colors[i], deviceId: null, channel: id, targetC: null, alerts: true,
  approachC: 3, aboveC: 2, dropC: 4,
}))
const emptyStats: Stats = { minimumC: null, maximumC: null, lastReadingAt: null, rateCPerMinute: null }
export const emptyHistory: History = {
  series: { 1: [], 2: [], 3: [], 4: [] },
  stats: { 1: emptyStats, 2: emptyStats, 3: emptyStats, 4: emptyStats },
}

export const statusLabels: Record<ProbeState, string> = {
  live: 'Live', unassigned: 'Unassigned', unplugged: 'Probe unplugged', stale: 'Reading stale',
  disconnected: 'Disconnected', waiting: 'Awaiting reading', simulated: 'Gateway simulation',
}
export const alarmLabels: Record<string, string> = {
  approaching_target: 'Approaching target', target_reached: 'Target reached', above_target: 'Above target',
  temperature_drop: 'Temperature drop', probe_disconnected: 'Probe disconnected', gateway_disconnected: 'Gateway disconnected',
}
export const alarmLabel = (type: string) => alarmLabels[type.replaceAll('.', '_').replaceAll('-', '_')] ?? type.replace(/[._-]/g, ' ')
export const converted = (celsius: number, unit: Unit) => unit === 'F' ? (celsius * 9 / 5) + 32 : celsius
export const celsius = (value: number, unit: Unit) => unit === 'F' ? (value - 32) * 5 / 9 : value
export const temperature = (value: number | null | undefined, unit: Unit) => value == null ? '—' : converted(value, unit).toFixed(1)

export function cookSeconds(cook: Cook | null, now: number) {
  if (!cook) return 0
  return Math.max(0, Math.floor(((cook.endedAt ? Date.parse(cook.endedAt) : now) - Date.parse(cook.timerStartAt)) / 1000))
}

export function clockTime(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}

export async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api' + path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    const details = await response.json().catch(() => ({}))
    throw new Error(typeof details.error === 'string' ? details.error : `Request failed (${response.status})`)
  }
  return response.status === 204 ? undefined as T : response.json()
}

export function useLive(enabled: boolean, authEpoch = 0) {
  const [state, setState] = useState<State | null>(null)
  const [reachable, setReachable] = useState(false)
  const [offset, setOffset] = useState(0)
  const accept = useCallback((next: State) => {
    if (!next?.settings || !next.connection) return
    setState(previous => !previous || Date.parse(next.now) >= Date.parse(previous.now) ? next : previous)
    setReachable(true)
    setOffset(Date.parse(next.now) - Date.now())
  }, [])
  const refresh = useCallback(async () => accept(await api<State>('/state')), [accept])
  useEffect(() => {
    if (!enabled) return
    let active = true
    let open = false
    let lastResponse = Date.now()
    const abort = new AbortController()
    const acceptResponse = (next: State) => {
      if (!active) return
      lastResponse = Date.now()
      accept(next)
    }
    const read = () => api<State>('/state', 'GET', undefined, abort.signal)
      .then(acceptResponse).catch(() => { if (active && !open) setReachable(false) })
    const events = new EventSource('/api/events')
    events.onopen = () => { open = true; void read() }
    events.onerror = () => { open = false; if (active) void read() }
    events.addEventListener('state', event => {
      try { acceptResponse(JSON.parse(event.data)) } catch { void read() }
    })
    void read()
    const timer = window.setInterval(() => {
      if (!open || Date.now() - lastResponse > 12000) {
        if (Date.now() - lastResponse > 20000) { open = false; setReachable(false) }
        void read()
      }
    }, 5000)
    return () => {
      active = false
      abort.abort()
      events.close()
      window.clearInterval(timer)
    }
  }, [accept, enabled, authEpoch])
  return { state, reachable, refresh, offset }
}

export function useHistory(cook: Cook | null, period: Window, enabled: boolean, reachable: boolean, refresh = true) {
  const [result, setResult] = useState<{ key: string; history: History } | null>(null)
  const id = cook?.id
  const endedAt = cook?.endedAt
  const key = `${id}:${period}`
  useEffect(() => {
    if (!enabled || !reachable) return
    const controller = new AbortController()
    let pending = false
    const load = async () => {
      if (pending || controller.signal.aborted) return
      pending = true
      try {
        const route = id == null ? '/history' : `/cooks/${id}/history`
        const history = await api<History>(route + (period === 'all' ? '' : '?minutes=' + period), 'GET', undefined, controller.signal)
        if (!controller.signal.aborted) setResult({ key, history })
      } catch {
        // Keep the last available graph during a transport interruption.
      } finally {
        pending = false
      }
    }
    void load()
    const timer = endedAt || !refresh ? undefined : window.setInterval(load, 5000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [id, endedAt, key, period, enabled, reachable, refresh])
  return result?.key === key ? result.history : emptyHistory
}

export function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback } catch { return fallback }
}
export function writeLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Storage may be unavailable in private browsing. */ }
}
