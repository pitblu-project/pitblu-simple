import { useEffect, useState, type ReactNode } from 'react'
import { api, celsius, converted, emptyProbes, ids, type Alarm, type Connection, type Cook, type History, type ProbeConfig, type ProbeId, type Settings as GatewaySettings, type State } from './data'
import { scenarios, type useDemo } from './demo'
import { Dialog } from './Dialog'
import type { Preferences, useAudio } from './preferences'

type Tab = 'Connection' | 'Probes' | 'Display' | 'Session' | 'Audio' | 'About'
const tabs: Tab[] = ['Connection', 'Probes', 'Display', 'Session', 'Audio', 'About']
type Props = {
  state: State | null; reachable: boolean; preferences: Preferences; demo: ReturnType<typeof useDemo>; isDemo: boolean;
  onPreferences: (preferences: Preferences) => void; onClose: () => void; onDemo: () => void; onRefresh: () => Promise<void>;
  onAuth: () => void; onPastCook: (cook: Cook) => void; onAlarm: (id: Alarm['id']) => void;
  alarms: Alarm[]; activeTab: Tab; wakeStatus: string; audio: ReturnType<typeof useAudio>; demoHistory: History;
  demoConfig: ProbeConfig[]; onDemoConfig: (config: ProbeConfig[]) => void
}
function Toggle({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="toggle"><span>{label}</span><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} /></label>
}
const dateLabel = (at: string) => new Date(at).toLocaleString()
function demoCsv(history: History) {
  const lines = ['mode,probe,observed_at,temperature_c']
  for (const id of ids) for (const point of history.series[id]) lines.push(`demo,${id},${point.at},${point.temperatureC ?? ''}`)
  const url = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'pitblu-simple-demo.csv'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function Settings(props: Props) {
  const { state, reachable, preferences, demo, isDemo, onPreferences, onClose, onDemo, onRefresh,
    onAuth, onPastCook, onAlarm, alarms, activeTab, wakeStatus, audio, demoConfig, onDemoConfig } = props
  const [tab, setTab] = useState<Tab>(activeTab)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [code, setCode] = useState('')
  const [tested, setTested] = useState<Connection['devices'] | null>(null)
  const [draft, setDraft] = useState(state?.settings)
  const [probeDraft, setProbeDraft] = useState(isDemo ? demoConfig : state?.settings.probes)
  const [cooks, setCooks] = useState<Cook[]>([])
  const [cookReload, setCookReload] = useState(0)
  const [probeId, setProbeId] = useState<ProbeId>(1)
  const [confirm, setConfirm] = useState<'reset' | 'end' | null>(null)
  const canControl = reachable && !!state?.canControl
  const deviceList = tested ?? state?.connection.devices ?? []
  const cook = state?.cook
  const probe = probeDraft?.find(item => item.id === probeId)
  useEffect(() => {
    if (!draft && state) setDraft(state.settings)
    if (!probeDraft && state && !isDemo) setProbeDraft(state.settings.probes)
  }, [state, draft, probeDraft, isDemo])
  useEffect(() => {
    if (tab !== 'Session' || isDemo || !reachable) return
    const controller = new AbortController()
    void api<Cook[]>('/cooks', 'GET', undefined, controller.signal).then(setCooks).catch(error => {
      if (!controller.signal.aborted) setMessage(error.message)
    })
    return () => controller.abort()
  }, [tab, isDemo, reachable, cookReload])
  const change = <K extends keyof Preferences>(key: K, value: Preferences[K]) => onPreferences({ ...preferences, [key]: value })
  function editProbe(patch: Partial<ProbeConfig>) {
    setProbeDraft(previous => previous?.map(item => item.id === probeId ? { ...item, ...patch } : item))
  }
  async function action(run: () => Promise<void>, success?: string) {
    setBusy(true); setMessage('')
    try { await run(); if (success) setMessage(success) }
    catch (error) { setMessage(error instanceof Error ? error.message : 'The request could not be completed.') }
    finally { setBusy(false) }
  }
  async function save(patch: Partial<GatewaySettings>) {
    await api('/settings', 'PATCH', patch)
    await onRefresh()
  }
  async function session(operation: 'start' | 'end' | 'resume' | 'reset', selected = cook) {
    if (operation !== 'start' && !selected) return
    await action(async () => {
      await api(operation === 'start' ? '/cooks' : `/cooks/${selected!.id}/${operation}`, 'POST', {})
      await onRefresh()
      setCookReload(value => value + 1)
      setConfirm(null)
    }, { start: 'Cook started.', end: 'Cook ended.', resume: 'Cook resumed.', reset: 'Cook timer reset.' }[operation])
  }
  const needsSignIn = !canControl && reachable && !isDemo
  const showLogin = <button type="button" onClick={() => { setMessage(''); setTab('Connection') }}>Operator access</button>
  return <Dialog title="Settings" onClose={onClose}>
    <nav className="settings-tabs" aria-label="Settings sections">
      {tabs.map(section => <button type="button" key={section} aria-current={tab === section ? 'page' : undefined}
        onClick={() => { setTab(section); setMessage(''); setConfirm(null) }}>{section}</button>)}
    </nav>
    <div className="settings-body">
      {tab === 'Connection' && <>
        <h3>pitblu-core gateway</h3>
        <p className="diagnostics"><strong>{isDemo ? 'Demonstration mode' : !reachable ? 'Application server unavailable' : state?.connection.state}</strong>
          {state?.connection.reason && !isDemo ? ` · ${state.connection.reason}` : ''}</p>
        <fieldset disabled={busy || !canControl || isDemo}>
          <label>Server address <input type="url" placeholder="http://127.0.0.1:8080" value={draft?.gatewayUrl ?? ''} onChange={event => draft && setDraft({ ...draft, gatewayUrl: event.target.value })}/></label>
          <label>Polling fallback <select value={draft?.pollSeconds ?? 0} onChange={event => draft && setDraft({ ...draft, pollSeconds: +event.target.value })}>
            <option value="0">Disabled</option><option value="5">Every 5 seconds</option><option value="10">Every 10 seconds</option>
            <option value="15">Every 15 seconds</option><option value="30">Every 30 seconds</option><option value="60">Every 60 seconds</option>
          </select></label>
          <Toggle label="Automatically reconnect to gateway" checked={draft?.reconnect ?? true} onChange={reconnect => draft && setDraft({ ...draft, reconnect })}/>
          <Toggle label="Gateway disconnect alerts" checked={draft?.alerts.gateway ?? true}
            onChange={gateway => draft && setDraft({ ...draft, alerts: { ...draft.alerts, gateway } })} />
          <div className="button-row">
            <button type="button" onClick={() => draft && void action(async () => {
              const result = await api<{ ok: boolean; version: string | null; reason: string | null; devices?: Connection['devices'] }>(
                '/connection/test', 'POST', { gatewayUrl: draft.gatewayUrl })
              if (!result.ok) throw new Error(result.reason ?? 'The gateway could not be reached.')
              setTested(result.devices ?? null)
              setMessage(`Gateway reachable${result.version ? ' · v' + result.version : ''}.`)
            })}>Test connection</button>
            <button type="button" onClick={() => draft && void action(() => save({
              gatewayUrl: draft.gatewayUrl, reconnect: draft.reconnect, pollSeconds: draft.pollSeconds, alerts: draft.alerts,
            }), 'Connection settings saved.')}>Save connection</button>
          </div>
        </fieldset>
        {isDemo && <div className="demo-controls">
          <label>Simulation <select value={demo.scenario} onChange={event => demo.setScenario(event.target.value as typeof demo.scenario)}>
            {scenarios.map(scenario => <option value={scenario.value} key={scenario.value}>{scenario.name}</option>)}
          </select></label>
          <div className="button-row">{ids.map(id => <button type="button" key={id} onClick={() => demo.toggleProbe(id)}>
            {demo.unplugged.includes(id) ? 'Reconnect' : 'Remove'} probe 0{id}
          </button>)}</div>
        </div>}
        {!isDemo && deviceList.length > 0 && <ul className="device-list">{deviceList.map(device => <li key={device.id}>
          <strong>{device.name}</strong><span>{device.state} · {device.battery == null ? 'Battery unavailable' : `${device.battery}% battery`}{device.source === 'simulated' ? ' · simulated' : ''}</span>
        </li>)}</ul>}
        <div className="button-row"><button type="button" onClick={onDemo}>{isDemo ? 'Return to hardware' : 'Enable demonstration mode'}</button></div>
        {needsSignIn && state?.operatorAvailable && <form className="operator" onSubmit={event => {
          event.preventDefault()
          void action(async () => {
            await api('/operator/login', 'POST', { code }); setCode(''); onAuth(); await onRefresh()
          }, 'Operator access enabled.')
        }}>
          <label>Operator code <input type="password" autoComplete="current-password" value={code} onChange={event => setCode(event.target.value)} required /></label>
          <button disabled={busy} type="submit">Unlock controls</button>
        </form>}
        {needsSignIn && !state?.operatorAvailable && <p className="fine-print">An operator code is required. Ask the application administrator to configure one.</p>}
        {canControl && !isDemo && state?.operatorAvailable && <button type="button" onClick={() => void action(async () => {
          await api('/operator/logout', 'POST', {}); onAuth(); await onRefresh()
        })}>Lock controls</button>}
      </>}
      {tab === 'Probes' && <>
        <h3>Probe assignments &amp; targets</h3>
        {needsSignIn && showLogin}
        <label>Probe <select value={probeId} onChange={event => setProbeId(Number(event.target.value) as ProbeId)}>{ids.map(id =>
          <option key={id} value={id}>0{id} · {probeDraft?.find(item => item.id === id)?.name ?? 'Probe'}</option>)}</select></label>
        {!isDemo && deviceList.length === 1 && canControl && <div className="button-row">
          <button type="button" onClick={() => setProbeDraft(current => (current ?? state?.settings.probes ?? emptyProbes)
            .map(item => ({ ...item, deviceId: deviceList[0].id, channel: item.id })))}>
            Assign channels 1–4
          </button>
        </div>}
        {probe && <fieldset disabled={busy || (!isDemo && !canControl)}>
          <label>Display name <input value={probe.name} maxLength={40} onChange={event => editProbe({ name: event.target.value })}/></label>
          {!isDemo && <>
            <label>Registered thermometer <select value={probe.deviceId ?? ''} onChange={event => editProbe({ deviceId: event.target.value || null })}>
              <option value="">Unassigned</option>
              {probe.deviceId && !deviceList.some(device => device.id === probe.deviceId) && <option value={probe.deviceId}>{probe.deviceId} · unavailable</option>}
              {deviceList.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select></label>
            <label>Physical channel <select value={probe.channel} disabled={probe.deviceId == null} onChange={event => editProbe({ channel: +event.target.value })}>
              {ids.map(id => <option key={id} value={id}>Channel {id}</option>)}</select></label>
          </>}
          <label>Target °{preferences.unit} <input key={`target-${probeId}-${preferences.unit}`} type="number" step=".1" placeholder="Optional"
            defaultValue={probe.targetC == null ? '' : Number(converted(probe.targetC, preferences.unit).toFixed(1))}
            onChange={event => editProbe({ targetC: event.target.value === '' ? null : celsius(event.target.valueAsNumber, preferences.unit) })}/></label>
          <Toggle label="Probe alerts" checked={probe.alerts} onChange={alerts => editProbe({ alerts })}/>
          <div className="thresholds">
            {([['approachC', 'Approach threshold'], ['aboveC', 'Above target'], ['dropC', 'Drop threshold']] as const).map(([key, label]) =>
              <label key={key}>{label} (°C) <input type="number" min=".1" max="50" step=".1" value={probe[key]}
                onChange={event => editProbe({ [key]: +event.target.value })}/></label>)}
          </div>
          <label>Probe colour <input type="color" value={probe.color} onChange={event => editProbe({ color: event.target.value })}/></label>
          <button type="button" onClick={() => probeDraft && void action(async () => {
            if (isDemo) onDemoConfig(probeDraft)
            else await save({ probes: probeDraft })
          }, 'Probe settings saved.')}>Save probes</button>
        </fieldset>}
        <p className="fine-print">Targets are cooking alerts. Food safety depends on probe placement, temperature and time.</p>
      </>}
      {tab === 'Display' && <>
        <h3>Display</h3>
        <label>Temperature unit <select value={preferences.unit} onChange={event => change('unit', event.target.value as Preferences['unit'])}><option value="C">Celsius</option><option value="F">Fahrenheit</option></select></label>
        <label>Graph window <select value={preferences.period} onChange={event => change('period', event.target.value as Preferences['period'])}>
          <option value="15">Last 15 minutes</option><option value="30">Last 30 minutes</option><option value="60">Last 60 minutes</option><option value="all">Entire cook</option>
        </select></label>
        <Toggle label="Keep screen awake" checked={preferences.awake} onChange={value => change('awake', value)}/>
        {wakeStatus && <p className="fine-print">{wakeStatus}</p>}
        <button type="button" onClick={() => void action(async () => {
          if (document.fullscreenElement) await document.exitFullscreen()
          else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen()
          else throw new Error('Full screen is unavailable on this browser. Try adding the dashboard to your home screen.')
        })}>{document.fullscreenElement ? 'Exit full screen' : 'Enter full screen'}</button>
      </>}
      {tab === 'Session' && <>
        <h3>{isDemo ? 'Demonstration cook' : 'Cook session'}</h3>
        {needsSignIn && showLogin}
        <p className="diagnostics">{isDemo ? (demo.running ? 'Simulation running' : 'Simulation paused') :
          cook ? `Active since ${dateLabel(cook.startedAt)}` : 'No active cook.'}</p>
        {isDemo ? <div className="button-row">
          <button type="button" onClick={() => demo.setRunning(!demo.running)}>{demo.running ? 'Pause demo cook' : 'Resume demo cook'}</button>
          <button type="button" onClick={() => setConfirm('reset')}>Reset demo</button>
          <button type="button" onClick={() => demoCsv(props.demoHistory)}>Export demo CSV</button>
        </div> : <div className="button-row">
          {cook ? <>
            <button type="button" disabled={busy || !canControl} onClick={() => setConfirm('end')}>End cook</button>
            <button type="button" disabled={busy || !canControl} onClick={() => setConfirm('reset')}>Reset timer</button>
            <a className="button-link" href={`/api/cooks/${cook.id}/export.csv`}>Export CSV</a>
          </> : <button type="button" disabled={busy || !canControl} onClick={() => void session('start')}>Start cook</button>}
        </div>}
        {confirm && <div className="confirm-box" role="alert">
          <p>{confirm === 'end' ? 'End this cook and stop recording new readings?' : isDemo ? 'Restart the demonstration cook?' : 'Reset elapsed time? Recorded readings will be retained.'}</p>
          <div className="button-row">
            <button type="button" disabled={busy} onClick={() => { if (isDemo) { demo.reset(); setConfirm(null) } else void session(confirm) }}>Confirm {confirm}</button>
            <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        </div>}
        {!isDemo && <><h3>Past cooks</h3>
          <ul className="cook-list">{cooks.filter(item => item.endedAt && item.id !== cook?.id).map(item => <li key={item.id}>
            <span>{dateLabel(item.startedAt)}<small>Ended {dateLabel(item.endedAt!)}</small></span>
            <div className="button-row"><button type="button" onClick={() => onPastCook(item)}>View</button>
              <a className="button-link" href={`/api/cooks/${item.id}/export.csv`}>CSV</a>
              {canControl && !cook && <button type="button" disabled={busy} onClick={() => void session('resume', item)}>Resume</button>}
            </div>
          </li>)}</ul>
          {!cooks.some(item => item.endedAt && item.id !== cook?.id) && <p className="fine-print">No past cooks.</p>}
        </>}
      </>}
      {tab === 'Audio' && <>
        <h3>Alert audio</h3>
        <Toggle label="Enable alert sound" checked={preferences.audio} onChange={value => {
          change('audio', value)
          if (value) void action(audio.unlock)
        }}/>
        <Toggle label="Mute alerts" checked={preferences.muted} onChange={value => change('muted', value)}/>
        <label>Volume <input type="range" min="0" max="1" step=".05" value={preferences.volume} onChange={event => change('volume', +event.target.value)}/></label>
        <div className="button-row"><button type="button" onClick={() => void action(async () => { await audio.unlock(); audio.play(preferences.volume) })}>Test sound</button>
          {preferences.audio && !audio.ready && <button type="button" onClick={() => void action(audio.unlock)}>Enable sound for this tab</button>}</div>
        <h3>Alarm activity</h3>
        {!alarms.length && <p className="fine-print">No alarm activity.</p>}
        <ul className="alarm-list">{alarms.slice().sort((a, b) => b.at.localeCompare(a.at)).map(alarm => <li key={alarm.id}>
          <span>{alarm.probeId ? `Probe 0${alarm.probeId} · ` : ''}{alarm.type.replace(/[._-]/g, ' ')}<small>{dateLabel(alarm.at)}</small></span>
          {alarm.acknowledgedAt ? <small>Acknowledged</small> : <button disabled={!isDemo && !canControl} type="button" onClick={() => onAlarm(alarm.id)}>Acknowledge</button>}
        </li>)}</ul>
      </>}
      {tab === 'About' && <>
        <h3>Pitblu Simple</h3>
        <dl className="about-grid"><dt>Application version</dt><dd>{state?.version ?? '1.0.0'}</dd>
          <dt>Gateway version</dt><dd>{state?.connection.version ?? 'Unavailable'}</dd>
          <dt>Gateway</dt><dd>{state?.connection.url ?? 'Unavailable'}</dd>
          <dt>Telemetry</dt><dd>{isDemo ? 'Demonstration' : state?.connection.state ?? 'Disconnected'}</dd>
          <dt>Application server</dt><dd>{reachable ? 'Reachable' : 'Unavailable'}</dd>
        </dl>
        <p className="fine-print">Cook targets are configurable alerts. See <a href="https://www.gov.uk/government/publications/cooking-your-food/cooking-your-food" target="_blank" rel="noreferrer">Food Standards Agency cooking guidance</a> for food safety advice.</p>
      </>}
      {message && <p className="settings-message" role="status">{message}</p>}
    </div>
  </Dialog>
}
