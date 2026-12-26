import { useId, type CSSProperties } from 'react'
import { temperature, statusLabels, type Point, type Probe, type ProbeConfig, type Unit } from './data'

export function Icon({ name, className }: { name: 'gear' | 'clock' | 'graph' | 'close' | 'mute' | 'expand'; className?: string }) {
  const paths = {
    gear: 'M9.7 3h4.6l.6 2.3 1.6.9 2.3-.6 2.3 4-1.7 1.7v2.1l1.7 1.7-2.3 4-2.3-.6-1.6.9-.6 2.3H9.7l-.6-2.3-1.6-.9-2.3.6-2.3-4 1.7-1.7v-2.1L2.9 9.6l2.3-4 2.3.6 1.6-.9z M15.3 12.2a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 0 1 6.6 0z',
    clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z M12 6v6l4 2.5',
    graph: 'M3 4v16h18 M6 15l4-4 4 2 5-7',
    close: 'M6 6l12 12M18 6 6 18',
    mute: 'M3 9v6h4l5 5V4L7 9H3zm13 0 5 6m0-6-5 6',
    expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  }
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}

export type ChartData = { id: number; tone: string; points: Point[]; name?: string }
export function Chart({ series, detail = false, unit = 'C', targets = [] }: {
  series: ChartData[]; detail?: boolean; unit?: Unit; targets?: { value: number; tone: string }[]
}) {
  const gradient = useId().replaceAll(':', '')
  const valid = series.flatMap(item => item.points.filter(point => point.temperatureC !== null))
  const time = series.flatMap(item => item.points.map(point => Date.parse(point.at)))
  const values = valid.map(point => point.temperatureC!).concat(targets.map(target => target.value))
  const from = time.length ? Math.min(...time) : Date.now()
  const to = time.length ? Math.max(...time) : from
  const min = values.length ? Math.min(...values) : 0
  const max = values.length ? Math.max(...values) : 1
  const range = Math.max(1, max - min)
  const width = detail ? 720 : 238
  const height = detail ? 228 : 43
  const startX = detail ? 44 : 17
  const endX = width - (detail ? 19 : 3)
  const topY = detail ? 16 : 6
  const endY = height - (detail ? 26 : 4)
  const mapY = (value: number) => endY - (value - min) / range * (endY - topY)
  const mapPoint = (point: Point) => ({
    x: to > from ? startX + (Date.parse(point.at) - from) / (to - from) * (endX - startX) : endX,
    y: mapY(point.temperatureC ?? min),
  })
  const ticks = Array.from({ length: detail ? 6 : 7 }, (_, i) => i / (detail ? 5 : 6))
  return <svg role={detail ? 'img' : undefined} aria-hidden={detail ? undefined : true}
    aria-label={detail ? 'Temperature history chart' : undefined} className={detail ? 'chart chart-full' : 'chart'}
    viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
    <defs>
      {series.map(item => <linearGradient key={item.id} id={`${gradient}-${item.id}`} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
        <stop stopColor={item.tone} stopOpacity=".28" /><stop offset="1" stopColor={item.tone} stopOpacity="0.015" />
      </linearGradient>)}
    </defs>
    <g stroke="currentColor" strokeWidth=".7" opacity={detail ? .36 : .63}>
      <path d={`M${startX - (detail ? 0 : 11)} ${topY - 3}V${endY + 2}H${endX}`} fill="none"/>
      {ticks.map(i => {
        const y = endY - (endY - topY + (detail ? 0 : 3)) * i
        return <path key={i} d={`M${detail ? startX : 1} ${y}H${detail ? endX : 6}`} opacity={detail ? .56 : 1} />
      })}
    </g>
    {detail && ticks.map(i => {
      const y = endY - (endY - topY) * i
      return <text key={i} x="36" y={y + 4} textAnchor="end">{temperature(min + range * i, unit)}°</text>
    })}
    {detail && targets.map((target, i) => <path key={i} d={`M${startX} ${mapY(target.value)}H${endX}`} fill="none" strokeDasharray="5 4" stroke={target.tone} opacity=".75" />)}
    {series.map(item => {
      const sections: { x: number; y: number }[][] = []
      let section: { x: number; y: number }[] = []
      for (const point of item.points) {
        if (point.temperatureC === null) {
          if (section.length) sections.push(section)
          section = []
        } else {
          section.push(mapPoint(point))
        }
      }
      if (section.length) sections.push(section)
      return <g key={item.id} style={{ '--tone': item.tone } as CSSProperties}>
        {sections.map((points, index) => {
          const first = points[0], last = points[points.length - 1]
          const path = points.map((point, i) => `${i ? 'L' : 'M'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join('')
          return <g key={index}>
            {series.length === 1 && <path d={`${path}V${endY + 2}H${first.x}Z`} fill={`url(#${gradient}-${item.id})`} />}
            <path className="chart-trace" d={path} stroke={item.tone} />
            {(!detail || points.length <= 1) && [first, ...points.slice(-5, -1).filter((_, i) => i % 2 === 0), last]
              .map((point, i) => <circle key={i} cx={point.x} cy={point.y} r={i === 0 ? 1.8 : 2.05} fill={item.tone} />)}
          </g>
        })}
      </g>
    })}
    {detail && time.length > 0 && ticks.map(i => <text key={i} x={startX + i * (endX - startX)} y={height - 6} textAnchor={i === 0 ? 'start' : i === 1 ? 'end' : 'middle'}>
      {new Date(from + (to - from) * i).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}
    </text>)}
  </svg>
}
const panelPath = 'M8 1H263L271 9V168L263 176H8L1 168V9Z'
const brackets = 'M1 21V9L8 1H21 M251 1H263L271 9V21 M271 156V168L263 176H251 M21 176H8L1 168V156'

export function ProbePanel({ config, sample, points, unit, warning, onClick }: {
  config: ProbeConfig; sample: Probe; points: Point[]; unit: Unit; warning: boolean; onClick: () => void
}) {
  const live = sample.status === 'live' && sample.temperatureC !== null
  return <button type="button" className={`probe-panel panel-${config.id} ${warning ? 'probe-warning' : ''}`}
    style={{ '--tone': warning ? '#ffab55' : config.color } as CSSProperties} onClick={onClick}
    aria-label={`Probe ${config.id}, ${config.name}, ${live ? temperature(sample.temperatureC, unit) + ' degrees ' + unit : statusLabels[sample.status]}. View graph.`}>
    <svg className="panel-frame" viewBox="0 0 272 177" preserveAspectRatio="none" aria-hidden="true">
      <path d={panelPath} className="panel-bg" />
      <path d={brackets} className="panel-brackets" />
    </svg>
    <span className="panel-title"><strong>0{config.id}</strong><span>{config.name}</span></span>
    <span className={`panel-value ${live ? '' : 'no-reading'}`}>{temperature(live ? sample.temperatureC : null, unit)}
      {live ? <small>°{unit}</small> : <small>{statusLabels[sample.status]}</small>}</span>
    <Chart series={[{ id: config.id, tone: warning ? '#ffab55' : config.color, points }]} />
  </button>
}
