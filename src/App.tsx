import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { api, alarmLabel, clockTime, colors, cookSeconds, emptyProbes, ids, readLocal, statusLabels, temperature,
  useHistory, useLive, type Alarm, type Cook, type Device, type Probe, type ProbeConfig, type ProbeId, type Window } from './data'
import { demoHistory, useDemo } from './demo'
import { Chart, Icon, ProbePanel } from './Hud'
import { Dialog } from './Dialog'
import { Settings } from './Settings'
import { useAudio, useMotion, usePreferences, useWakeLock } from './preferences'

const query = new URLSearchParams(location.search)
const visual = query.get('visual') === '1' && query.get('demo') === '1'
const startDemo = query.get('demo') === '1'
const statuses = { live: 'LIVE', polling: 'POLLING', reconnecting: 'RECONNECTING', disconnected: 'OFFLINE' }
const recoveringStates = new Set(['backoff', 'connecting', 'initialising', 'degraded'])

function unavailableThermometer(configs: ProbeConfig[], probes: Probe[], devices: Device[]) {
  const deviceIds = new Set(configs.flatMap(probe => probe.deviceId ? [probe.deviceId] : []))
  for (const id of deviceIds) {
    const device = devices.find(registered => registered.id === id)
    const affected = configs.filter(probe => probe.deviceId === id)
    const samples = affected.map(probe => probes[probe.id - 1])
    if (device?.source === 'simulated' || samples.some(probe => probe.status === 'live' || probe.status === 'unplugged')) continue
    const recovering = recoveringStates.has(device?.state ?? '')
    if (recovering || samples.every(probe => probe.status === 'disconnected' || probe.status === 'stale')) {
      return { ids: affected.map(probe => probe.id), recovering }
    }
  }
  return null
}

function MainClock({ seconds, running, onClick }: { seconds: number; running: boolean; onClick: () => void }) {
  return <div className="cook-clock">
    <button type="button" onClick={onClick} aria-label={running ? `Cook time ${clockTime(seconds)}. Open cook session.` : 'Open cook session'}>
      <Icon name="clock"/>{running ? <><span>COOK TIME</span><time>{clockTime(seconds)}</time></> : <span>COOK SESSION</span>}
    </button>
  </div>
}

export function App() {
  const [isDemo, setDemoMode] = useState(startDemo)
  const [preferences, setPreferences] = usePreferences()
  const [demoConfig, saveDemoConfig] = useState<ProbeConfig[]>(() => readLocal('pitblu-simple.demo-probes', emptyProbes))
  const [authEpoch, setAuthEpoch] = useState(0)
  const live = useLive(!isDemo, authEpoch)
  const [now, setNow] = useState(Date.now)
  const [overlay, setOverlay] = useState<'settings' | 'session' | 'audio' | 'probes' | null>(null)
  const [graph, setGraph] = useState<ProbeId | 'all' | null>(null)
  const [archived, setArchived] = useState<Cook | null>(null)
  const [detailPeriod, setDetailPeriod] = useState<Window | null>(null)
  const [toast, setToast] = useState('')
  const audio = useAudio()
  const seen = useRef(new Set<Alarm['id']>())
  const reduced = useMotion()
  const unit = visual ? 'C' : preferences.unit
  const displayPeriod = visual ? '60' : preferences.period
  const period = detailPeriod ?? displayPeriod
  const motion = !visual && !reduced
  const wakeStatus = useWakeLock(preferences.awake && !visual)
  const demo = useDemo(isDemo, visual, displayPeriod, demoConfig)
  const cook = live.state?.cook ?? null
  const currentHistory = useHistory(cook, displayPeriod, !isDemo, live.reachable)
  const pastHistory = useHistory(archived ?? cook, period, !isDemo && !!graph && (!!archived || period !== displayPeriod), live.reachable)
  const history = isDemo ? demo.history : currentHistory
  const detailDemo = useMemo(() => isDemo && graph && period !== displayPeriod
    ? demoHistory(demo.charts, demo.time, period) : null, [isDemo, graph, period, displayPeriod, demo.charts, demo.time])
  const chartHistory = detailDemo ?? (!isDemo && (archived || period !== displayPeriod) ? pastHistory : history)
  const probeConfigs = isDemo ? (visual ? emptyProbes : demoConfig) : live.state?.settings.probes ?? emptyProbes
  const link = live.reachable ? live.state?.connection.state ?? 'reconnecting' : 'disconnected'
  const simulatedGateway = live.state?.connection.devices.length &&
    live.state.connection.devices.every(device => device.source === 'simulated')
  const modeStatus = isDemo ? 'DEMO' : simulatedGateway && (link === 'live' || link === 'polling') ? 'SIMULATED' : statuses[link]
  const alarms = isDemo ? demo.alarms : live.state?.alarms ?? []
  const activeAlarms = alarms.filter(alarm => !alarm.acknowledgedAt && alarm.active !== false)
  const warning = new Set(activeAlarms.flatMap(alarm => alarm.probeId == null ? [] : [alarm.probeId]))
  const probes: Probe[] = ids.map(id => {
    if (!isDemo) {
      const probe = live.state?.probes.find(item => item.id === id)
      if (!live.reachable || !probe) return { id, status: live.reachable ? 'waiting' : 'disconnected', temperatureC: null, observedAt: null }
      return probe
    }
    const point = demo.charts[id].at(-1)
    const status = demo.scenario === 'offline' ? 'disconnected' : demo.unplugged.includes(id) ? 'unplugged' : 'live'
    return { id, status, temperatureC: status === 'live' ? point?.temperatureC ?? null : null, observedAt: point?.at ?? null }
  })
  const thermometerIssue = !isDemo && (link === 'live' || link === 'polling') && live.state
    ? unavailableThermometer(probeConfigs, probes, live.state.connection.devices) : null
  const lastHistory = useHistory(cook, 'all', Boolean(thermometerIssue) && displayPeriod !== 'all', live.reachable, false)
  const lastTelemetry = thermometerIssue?.ids.flatMap(id => [
    lastHistory.stats[id].lastReadingAt,
    currentHistory.stats[id].lastReadingAt,
  ]).filter((at): at is string => Boolean(at)).sort().at(-1)
  const unacknowledged = activeAlarms.find(alarm =>
    !thermometerIssue || alarm.type !== 'probe-disconnected' || alarm.probeId == null || !thermometerIssue.ids.includes(alarm.probeId))
  const seconds = isDemo ? demo.elapsed : cookSeconds(cook, now + live.offset)
  useEffect(() => {
    if (isDemo) return
    const tick = () => { if (!document.hidden) setNow(Date.now()) }
    tick()
    const timer = window.setInterval(tick, 500)
    document.addEventListener('visibilitychange', tick)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [isDemo])
  useEffect(() => {
    if (!preferences.audio || preferences.muted || !audio.ready || visual) return
    const current = new Set(activeAlarms.map(alarm => alarm.id))
    if ([...current].some(id => !seen.current.has(id))) audio.play(preferences.volume)
    seen.current = current
  }, [activeAlarms, audio, preferences.audio, preferences.muted, preferences.volume])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 5000)
    return () => window.clearTimeout(timer)
  }, [toast])

  function changeMode() {
    if (visual) {
      location.replace('/')
      return
    }
    const url = new URL(location.href)
    if (isDemo) url.searchParams.delete('demo')
    else {
      demo.reset()
      url.searchParams.set('demo', '1')
    }
    historyReplace(url)
    setDemoMode(!isDemo)
    setArchived(null)
    setOverlay('settings')
  }
  function openGraph(selection: ProbeId | 'all') {
    setDetailPeriod(null)
    setGraph(selection)
  }
  function closeGraph() {
    setGraph(null)
    setArchived(null)
    setDetailPeriod(null)
  }
  async function acknowledge(id: Alarm['id']) {
    if (isDemo) { demo.acknowledge(id); return }
    try {
      await api(`/alarms/${id}/ack`, 'POST', {})
      await live.refresh()
    } catch (error) { setToast(error instanceof Error ? error.message : 'Could not acknowledge alarm.') }
  }
  async function fullScreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen()
      else setToast('Full screen is unavailable in this browser.')
    } catch { setToast('The browser declined full screen.') }
  }
  const allTones = [probeConfigs[0]?.color ?? colors[0], '#79d7ff', probeConfigs[2]?.color ?? colors[2], '#ff9e71']
  return <main className={motion ? 'screen motion' : 'screen'} data-visual={visual ? true : undefined}>
    <div className="artboard">
      <header className="masthead">
        <img className="site-logo" src="/assets/pitblu-header-logo.png" alt="Pitblu" draggable="false" />
        <h1>Pitblu Simple</h1>
        <div className="mast-actions">
          <button className={`link-status ${thermometerIssue ? 'device-warning' : isDemo || modeStatus === 'SIMULATED' ? 'demo-status' : link}`} type="button" onClick={() => setOverlay('settings')}
            aria-label={thermometerIssue ? 'Gateway online, thermometer readings unavailable' : `${modeStatus}${isDemo ? ' demonstration mode' : ' connection status'}`}>
            <i />{thermometerIssue ? <span className="link-detail">
              <span>{thermometerIssue.recovering ? 'RECONNECTING' : 'NO READINGS'}</span>
              <small>GATEWAY ONLINE</small>
            </span> : modeStatus}{isDemo && demo.scenario === 'offline' && !visual && <span className="demo-offline"> · OFFLINE</span>}
          </button>
          <span className="mast-divider" />
          <button type="button" className="icon-button settings-toggle" aria-label="Settings" onClick={() => setOverlay('settings')}><Icon name="gear" /></button>
        </div>
      </header>
      {!visual && thermometerIssue && !unacknowledged && <aside className="alarm-banner" aria-label="Thermometer connection">
        <button className="alarm-title" type="button" onClick={() => setOverlay('settings')}>
          {thermometerIssue.recovering ? 'Thermometer reconnecting' : 'Thermometer readings unavailable'}
        </button>
        {lastTelemetry && <span>Last recorded {new Date(lastTelemetry).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
      </aside>}
      {!visual && unacknowledged && <aside className="alarm-banner" aria-label="Temperature alarm">
        <button className="alarm-title" type="button" onClick={() => setOverlay('audio')}>{unacknowledged.probeId ? `Probe 0${unacknowledged.probeId} · ` : ''}{alarmLabel(unacknowledged.type)}</button>
        {(isDemo || live.state?.canControl) && <button type="button" onClick={() => void acknowledge(unacknowledged.id)}>Acknowledge</button>}
        <button className="icon-button" type="button" onClick={() => setPreferences({ ...preferences, muted: !preferences.muted })}
          aria-label={preferences.muted ? 'Unmute alarms' : 'Mute alarms'} aria-pressed={preferences.muted}><Icon name="mute" /></button>
      </aside>}
      <div className="probe-panels">
        {ids.map(id => <ProbePanel key={id} config={probeConfigs[id - 1]} sample={probes[id - 1]} points={history.series[id]}
          unit={unit} warning={warning.has(id)} onClick={() => openGraph(id)} />)}
      </div>
      <footer className="dashboard-footer">
        <MainClock seconds={seconds} running={Boolean(cook) || isDemo} onClick={() => setOverlay('session')} />
        <nav className="quick-controls" aria-label="Dashboard controls">
          <button type="button" className="assign-button" onClick={() => setOverlay('probes')}>Assign probes</button>
          <button type="button" className="icon-button" onClick={() => openGraph('all')} aria-label="Combined graph"><Icon name="graph" /></button>
          {!visual && <button type="button" className="icon-button" onClick={() => void fullScreen()} aria-label="Full screen"><Icon name="expand" /></button>}
        </nav>
      </footer>
    </div>
    {toast && <div className="toast" role="status">{toast}</div>}
    {overlay && <Settings key={overlay + isDemo} activeTab={overlay === 'session' ? 'Session' : overlay === 'audio' ? 'Audio' : overlay === 'probes' ? 'Probes' : 'Connection'}
      state={live.state} reachable={live.reachable} preferences={preferences}
      demo={demo} isDemo={isDemo} onClose={() => setOverlay(null)} onPreferences={setPreferences}
      onDemo={changeMode} onRefresh={live.refresh} onAuth={() => setAuthEpoch(value => value + 1)}
      onPastCook={selected => { setOverlay(null); setArchived(selected); setDetailPeriod('all'); setGraph('all') }}
      onAlarm={id => void acknowledge(id)} alarms={alarms} wakeStatus={wakeStatus} audio={audio}
      demoHistory={{ ...demo.history, series: demo.charts }} demoConfig={demoConfig}
      onDemoConfig={config => { saveDemoConfig(config); try { localStorage.setItem('pitblu-simple.demo-probes', JSON.stringify(config)) } catch { /* optional storage */ } }} />}
    {graph && <Dialog title={graph === 'all' ? archived ? 'Historical cook' : 'Combined temperature graph' : `Probe 0${graph} · ${probeConfigs[graph - 1].name}`} onClose={closeGraph}>
      <div className="settings-body graph-panel">
        {isDemo && <p className="diagnostics">DEMO · Simulated readings</p>}
        {archived && <p className="diagnostics">{new Date(archived.startedAt).toLocaleString()}</p>}
        <div className="chart-options">
          <label>Graph window <select value={period} onChange={event => setDetailPeriod(event.target.value as Window)}>
            <option value="15">Last 15 minutes</option><option value="30">Last 30 minutes</option><option value="60">Last 60 minutes</option><option value="all">{cook || archived || isDemo ? 'Entire cook' : 'Last 60 minutes'}</option>
          </select></label>
          {graph !== 'all' && <button type="button" onClick={() => setGraph('all')}>Combined graph</button>}
        </div>
        <Chart detail unit={unit} series={(graph === 'all' ? ids : [graph]).map(id => ({
          id, tone: graph === 'all' ? allTones[id - 1] : probeConfigs[id - 1].color, points: chartHistory.series[id],
        }))} targets={graph === 'all' || archived || probeConfigs[graph - 1].targetC == null ? [] :
          [{ value: probeConfigs[graph - 1].targetC!, tone: probeConfigs[graph - 1].color }]} />
        {(graph === 'all' ? ids : [graph]).every(id => !chartHistory.series[id].some(point => point.temperatureC != null)) &&
          <p className="fine-print">No readings in this window.</p>}
        {graph === 'all' ? <div className="chart-legend">{ids.map(id => <button type="button" key={id}
          style={{ '--tone': allTones[id - 1] } as CSSProperties} disabled={!!archived}
          onClick={() => setGraph(id)}>{archived ? `Probe 0${id}` : probeConfigs[id - 1].name}</button>)}</div> :
          <dl className="about-grid graph-stats">
            <dt>Current temperature</dt><dd>{probes[graph - 1].temperatureC == null ? statusLabels[probes[graph - 1].status] : temperature(probes[graph - 1].temperatureC, unit) + '°' + unit}</dd>
            <dt>Target</dt><dd>{probeConfigs[graph - 1].targetC == null ? 'Unset' : temperature(probeConfigs[graph - 1].targetC, unit) + '°' + unit}</dd>
            <dt>Rate of change</dt><dd>{chartHistory.stats[graph].rateCPerMinute == null ? '—' : (chartHistory.stats[graph].rateCPerMinute * (unit === 'F' ? 1.8 : 1)).toFixed(2) + '°' + unit + '/min'}</dd>
            <dt>Minimum</dt><dd>{temperature(chartHistory.stats[graph].minimumC, unit)}°{unit}</dd>
            <dt>Maximum</dt><dd>{temperature(chartHistory.stats[graph].maximumC, unit)}°{unit}</dd>
            <dt>Last reading</dt><dd>{chartHistory.stats[graph].lastReadingAt ? new Date(chartHistory.stats[graph].lastReadingAt).toLocaleString() : '—'}</dd>
          </dl>}
        {archived && <a className="button-link" href={`/api/cooks/${archived.id}/export.csv`}>Export CSV</a>}
      </div>
    </Dialog>}
  </main>
}
function historyReplace(url: URL) { window.history.replaceState(null, '', url) }
