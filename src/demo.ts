import { useEffect, useMemo, useState } from 'react'
import { emptyHistory, ids, type Alarm, type History, type Point, type ProbeConfig, type ProbeId, type Window } from './data'

const initial = [62.4, 63.1, 68.6, 69.2]
export const demoElapsed = 2 * 3600 + 18 * 60 + 36
const referenceTime = Date.UTC(2026, 11, 25, 14, 18, 36)
const hourProfile = [0, .06, .22, .16, .31, .23, .39, .45, .35, .56, .60, .52, .71, .66, .77, .76, .85, .88, .87, .94, .98, 1]
const elapsedProfile = [0, .10, .31, .49, .63, .75, .84, .91, 1]
const modeRates = { roast: .13, oven: .66, target: 5, rest: -.31 }
export type Scenario = keyof typeof modeRates | 'offline'
export const scenarios: { value: Scenario; name: string }[] = [
  { value: 'roast', name: 'Normal roasting' }, { value: 'oven', name: 'Raise oven temperature' },
  { value: 'target', name: 'Reach target' }, { value: 'rest', name: 'Cooling and resting' },
  { value: 'offline', name: 'Disconnect gateway' },
]
const toIso = (at: number) => new Date(at).toISOString()

export function createDemo(at: number): Record<ProbeId, Point[]> {
  const charts = {} as Record<ProbeId, Point[]>
  ids.forEach((id, index) => {
    const value = initial[index]
    const previous = Array.from({ length: 80 }, (_, i) => {
      const p = i / 10
      const curve = elapsedProfile[Math.floor(p)] + (elapsedProfile[Math.ceil(p)] - elapsedProfile[Math.floor(p)]) * (p % 1)
      return { at: toIso(at - 3600000 - 4716000 * (1 - i / 80)), temperatureC: 8 + (value - 18) * curve }
    })
    charts[id] = previous.concat(hourProfile.map((profile, i) => ({
      at: toIso(at - 3600000 * (1 - i / (hourProfile.length - 1))),
      temperatureC: value - (1 - profile) * (index < 2 ? 10.6 : 12.3) + (i === hourProfile.length - 1 ? 0 : .17 * Math.sin(i + index)),
    })))
  })
  return charts
}

export function demoHistory(charts: Record<ProbeId, Point[]>, time: number, period: Window): History {
  const result: History = { series: { ...emptyHistory.series }, stats: { ...emptyHistory.stats } }
  for (const id of ids) {
    const cutoff = period === 'all' ? -Infinity : time - Number(period) * 60000
    const points = charts[id].filter(point => Date.parse(point.at) >= cutoff)
    result.series[id] = points
    const values = points.flatMap(point => point.temperatureC == null ? [] : [point.temperatureC])
    const latest = points.findLast(point => point.temperatureC != null)
    const recent = points.find(point => latest && Date.parse(point.at) >= Date.parse(latest.at) - 900000 && point.temperatureC != null)
    const span = latest && recent ? (Date.parse(latest.at) - Date.parse(recent.at)) / 60000 : 0
    result.stats[id] = {
      minimumC: values.length ? Math.min(...values) : null, maximumC: values.length ? Math.max(...values) : null,
      lastReadingAt: latest?.at ?? null,
      rateCPerMinute: span > 0 && latest?.temperatureC != null && recent?.temperatureC != null
        ? (latest.temperatureC - recent.temperatureC) / span : null,
    }
  }
  return result
}

export function useDemo(active: boolean, frozen: boolean, period: Window, config: ProbeConfig[]) {
  const [time, setTime] = useState(() => frozen ? referenceTime : Date.now())
  const [start, setStart] = useState(time)
  const [charts, setCharts] = useState(() => createDemo(time))
  const [running, setRunning] = useState(true)
  const [scenario, setScenario] = useState<Scenario>('roast')
  const [unplugged, setUnplugged] = useState<ProbeId[]>([])
  const [alarms, setAlarms] = useState<Alarm[]>([])
  useEffect(() => {
    if (!active || frozen || !running) return
    const timer = window.setInterval(() => setTime(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, frozen, running])
  useEffect(() => {
    if (!active || frozen || !running) return
    const timer = window.setInterval(() => {
      const moment = Date.now()
      setCharts(previous => {
        const updated = { ...previous }
        for (const id of ids) {
          const last = previous[id].findLast(point => point.temperatureC !== null)?.temperatureC ?? initial[id - 1]
          const target = config[id - 1]?.targetC ?? 74
          let next: number | null = null
          if (scenario !== 'offline' && !unplugged.includes(id)) {
            next = Math.max(4, Math.min(96, last + modeRates[scenario] * (1 + (id - 2) * .07) / 12
              + .035 * Math.sin(moment / 28000 + id)))
            if (scenario === 'target') next = Math.max(next, target + .2)
          }
          updated[id] = previous[id].slice(-4320).concat({ at: toIso(moment), temperatureC: next })
        }
        return updated
      })
    }, 5000)
    return () => window.clearInterval(timer)
  }, [active, frozen, running, unplugged, scenario, config])
  useEffect(() => {
    if (!active || frozen) return
    const types: { type: string; probeId: ProbeId | null }[] = []
    if (scenario === 'offline') types.push({ type: 'gateway_disconnected', probeId: null })
    for (const id of ids) {
      const probe = config[id - 1]
      if (!probe?.alerts) continue
      if (unplugged.includes(id)) types.push({ type: 'probe_disconnected', probeId: id })
      const value = charts[id].at(-1)?.temperatureC
      const target = probe.targetC ?? (scenario === 'target' ? 74 : null)
      if (value == null || target == null) continue
      if (value > target + probe.aboveC) types.push({ type: 'above_target', probeId: id })
      else if (value >= target) types.push({ type: 'target_reached', probeId: id })
      else if (value >= target - probe.approachC) types.push({ type: 'approaching_target', probeId: id })
    }
    setAlarms(previous => {
      const additions = types.filter(next => !previous.some(alarm => alarm.type === next.type && alarm.probeId === next.probeId))
      return additions.length ? previous.concat(additions.map(next => ({
        ...next, id: `demo-${next.type}-${next.probeId}`, cookId: 'demo', at: toIso(Date.now()), acknowledgedAt: null,
      }))) : previous
    })
  }, [active, charts, config, frozen, scenario, unplugged])

  const history = useMemo(() => demoHistory(charts, time, period), [charts, period, time])
  return {
    charts, history, time, elapsed: demoElapsed + Math.max(0, Math.floor((time - start) / 1000)),
    scenario, setScenario, unplugged, running, alarms,
    toggleProbe: (id: ProbeId) => setUnplugged(previous => previous.includes(id) ? previous.filter(probe => probe !== id) : [...previous, id]),
    acknowledge: (id: string | number) => setAlarms(previous => previous.map(alarm => alarm.id === id ? { ...alarm, acknowledgedAt: toIso(Date.now()) } : alarm)),
    setRunning: (next: boolean) => {
      if (running === next) return
      const at = Date.now()
      if (next) setStart(previous => previous + at - time)
      setTime(at)
      setRunning(next)
    },
    reset: () => {
      const at = Date.now()
      setTime(at)
      setStart(at)
      setCharts(createDemo(at))
      setScenario('roast')
      setRunning(true)
      setUnplugged([])
      setAlarms([])
    },
  }
}
