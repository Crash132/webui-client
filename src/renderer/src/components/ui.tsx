import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cover } from '../lib/covers'

export function Dialog({ title, onClose, children, className = '' }: {
  title: string; onClose: () => void; children: ReactNode; className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  useEffect(() => cover(), [])
  return (
    <dialog ref={ref} className={`dialog ${className}`} aria-label={title} onClose={onClose}
      onMouseDown={(e) => { if (e.target === ref.current) ref.current?.close() }}>
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} /></button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function Confirm({ title, text, action, onConfirm, onClose }: {
  title: string; text: string; action: string; onConfirm: () => void; onClose: () => void
}) {
  return (
    <Dialog title={title} onClose={onClose} className="confirm">
      <p>{text}</p>
      <div className="actions">
        <button className="button" onClick={onClose}>Cancel</button>
        <button className="button danger" autoFocus onClick={() => { onConfirm(); onClose() }}>{action}</button>
      </div>
    </Dialog>
  )
}

/**
 * A button with a popup below or above it. Closes on Escape, on an outside click, and when focus leaves. An event
 * called `opensOn` opens it from elsewhere.
 */
export function Popup({ label, button, className = '', panelClass = '', opensOn, children }: {
  label: string; button: ReactNode; className?: string; panelClass?: string; opensOn?: string; children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!opensOn) return
    const show = (): void => setOpen(true)
    addEventListener(opensOn, show)
    return () => removeEventListener(opensOn, show)
  }, [opensOn])
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const box = panel.current!
    const place = (): void => {
      const at = trigger.current!.getBoundingClientRect()
      // Fixed, so a scrolling list can't cut it off; kept inside the window.
      box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.offsetWidth - 8))}px`
      const below = at.bottom + 6
      box.style.top = `${below + box.offsetHeight < innerHeight - 8 ? below : Math.max(8, at.top - box.offsetHeight - 6)}px`
    }
    place()
    box.style.visibility = 'visible'
    // The small window gets taller to make room for it.
    addEventListener('resize', place)
    const uncover = cover(box)
    box.querySelector<HTMLElement>('input, button')?.focus()
    const outside = (e: MouseEvent): void => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('mousedown', outside)
    // Clicks in an artifact don't get here, but they do take the focus away from this window's page.
    const left = (): void => setOpen(false)
    addEventListener('blur', left)
    return () => { uncover(); removeEventListener('resize', place); removeEventListener('mousedown', outside); removeEventListener('blur', left) }
  }, [open])
  const close = (): void => { setOpen(false); trigger.current?.focus() }
  return (
    <div ref={root} className={`popup ${open ? 'open' : ''} ${className}`}
      onBlur={(e) => { if (e.relatedTarget && !root.current?.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => {
        if (!open) return
        if (e.key === 'Escape') { e.stopPropagation(); close() }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const items = [...panel.current!.querySelectorAll<HTMLElement>('input, button:not(:disabled)')]
          const at = items.indexOf(document.activeElement as HTMLElement)
          items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
          e.preventDefault()
        }
      }}>
      <button ref={trigger} type="button" aria-label={label} aria-haspopup="true" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open) }}>{button}</button>
      {open && <div ref={panel} className={`panel ${panelClass}`}>{children(close)}</div>}
    </div>
  )
}
