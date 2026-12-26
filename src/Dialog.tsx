import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from './Hud'

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="hud-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="dialog-frame">
      <header className="dialog-header"><h2 id={heading}>{title}</h2><button type="button" className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></header>
      {children}
    </div>
  </dialog>
}
