import { useEffect, useRef, useState } from 'react'
import { readLocal, writeLocal, type Unit, type Window } from './data'

export type Preferences = {
  unit: Unit; period: Window; awake: boolean; audio: boolean; volume: number; muted: boolean
}
const defaults: Preferences = { unit: 'C', period: '60', awake: false, audio: false, volume: .35, muted: false }

export function usePreferences() {
  const [preferences, setPreferences] = useState<Preferences>(() => ({ ...defaults, ...readLocal('pitblu-simple.display', {}) }))
  useEffect(() => { writeLocal('pitblu-simple.display', preferences) }, [preferences])
  return [preferences, setPreferences] as const
}
export function useMotion() {
  const [reduce, setReduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduce(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  return reduce
}
export function useWakeLock(enabled: boolean) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!enabled) return
    if (!navigator.wakeLock) {
      setStatus('Wake lock requires a supported browser and a secure address.')
      return
    }
    let lock: WakeLockSentinel | undefined
    let disposed = false
    let pending = false
    const acquire = async () => {
      if (document.hidden || (lock && !lock.released) || pending) return
      pending = true
      try {
        const next = await navigator.wakeLock.request('screen')
        if (disposed) void next.release()
        else {
          lock = next
          setStatus('Screen wake lock active.')
          next.addEventListener('release', () => { if (!disposed) setStatus('Screen wake lock paused.') }, { once: true })
        }
      } catch { if (!disposed) setStatus('The browser declined screen wake lock.') }
      finally { pending = false }
    }
    void acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => { disposed = true; document.removeEventListener('visibilitychange', acquire); void lock?.release() }
  }, [enabled])
  return enabled ? status : ''
}

export function useAudio() {
  const context = useRef<AudioContext | null>(null)
  const [ready, setReady] = useState(false)
  async function unlock() {
    if (!window.AudioContext) throw new Error('This browser does not support Web Audio.')
    context.current ??= new AudioContext()
    await context.current.resume()
    setReady(context.current.state === 'running')
  }
  function play(volume: number) {
    const audio = context.current
    if (!audio || audio.state !== 'running') return
    for (const [index, frequency] of [440, 554.37, 659.25].entries()) {
      const source = audio.createOscillator()
      const gain = audio.createGain()
      const start = audio.currentTime + index * .145
      source.type = 'sine'
      source.frequency.value = frequency
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime(Math.max(.0001, volume * .16), start + .032)
      gain.gain.exponentialRampToValueAtTime(.0001, start + .45)
      source.connect(gain).connect(audio.destination)
      source.start(start)
      source.stop(start + .46)
      source.onended = () => { source.disconnect(); gain.disconnect() }
    }
  }
  return { ready, unlock, play }
}
