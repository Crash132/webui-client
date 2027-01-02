import { LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cover } from '../lib/covers'
import { isPhone } from '../lib/platform'
import { EASING, pullDown } from '../lib/touch'

/** In place of something that is still on its way, which `label` tells. */
export const Loading = ({ label }: { label: string }) => <div className="center"><LoaderCircle className="spin" aria-label={label} /></div>

/** On a phone it is a sheet that comes up from below, unless it only asks something (`confirm`) or shows a picture (`image`). */
export function Dialog({ title, onClose, children, className = '' }: {
  title: string; onClose: () => void; children: ReactNode | ((close: () => void) => ReactNode); className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const sheet = isPhone && !/confirm|image/.test(className)
  const close = (): void => {
    const box = ref.current
    if (!box || !sheet || matchMedia('(prefers-reduced-motion: reduce)').matches) return box?.close()
    box.classList.add('leaving')
    void box.animate([{ transform: box.style.transform || 'none' }, { transform: 'translateY(100%)' }], { duration: 250, easing: EASING, fill: 'forwards' })
      .finished.then(() => box.close(), () => {})
  }
  useEffect(() => { ref.current?.showModal() }, [])
  useEffect(() => cover(), [])
  useEffect(() => { if (sheet) return pullDown(ref.current!, close) }, [])
  const outside = (e: { target: EventTarget }): void => { if (e.target === ref.current) close() }
  return (
    <dialog ref={ref} className={`dialog ${sheet ? 'sheet' : ''} ${className}`} aria-label={title} onClose={onClose}
      onMouseDown={isPhone ? undefined : outside} onClick={isPhone ? outside : undefined}>
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}><X size={18} /></button>
        </header>
        {typeof children === 'function' ? children(close) : children}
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

/** How much of the screen's edge a phone keeps for itself; see ios/web/phone.css. */
const keptAt = (side: 'top' | 'right' | 'bottom' | 'left'): number =>
  (isPhone && parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--safe-${side}`))) || 0

/**
 * A button with a popup below or above it. Closes on Escape, on an outside click, and when focus leaves. An event
 * called `opensOn` opens it from elsewhere. What is too much for a small popup on a phone is a `sheet` there. `name` is
 * what the button is called if it also shows what was chosen.
 */
export function Popup({ label, name = label, button, className = '', panelClass = '', opensOn, sheet = false, children }: {
  label: string; name?: string; button: ReactNode; className?: string; panelClass?: string; opensOn?: string; sheet?: boolean; children: (close: () => void) => ReactNode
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
  const fromBelow = sheet && isPhone
  useEffect(() => {
    if (!open || fromBelow) return
    const box = panel.current!
    const place = (): void => {
      const at = trigger.current!.getBoundingClientRect()
      const [top, right, bottom, left] = (['top', 'right', 'bottom', 'left'] as const).map((side) => keptAt(side) + 8) as [number, number, number, number]
      // Fixed, so a scrolling list can't cut it off; kept inside the window.
      box.style.left = `${Math.max(left, Math.min(at.left, innerWidth - box.offsetWidth - right))}px`
      const below = at.bottom + 6
      box.style.top = `${below + box.offsetHeight < innerHeight - bottom ? below : Math.max(top, at.top - box.offsetHeight - 6)}px`
    }
    place()
    box.style.visibility = 'visible'
    // The small window gets taller to make room for it.
    addEventListener('resize', place)
    const uncover = cover(box)
    // A phone's keyboard stays as it is, whether it is there or not.
    if (!isPhone) box.querySelector<HTMLElement>('input, button')?.focus()
    const outside = (e: MouseEvent): void => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('mousedown', outside)
    // Clicks in an artifact don't get here, but they do take the focus away from this window's page.
    const left = (): void => setOpen(false)
    addEventListener('blur', left)
    return () => { uncover(); removeEventListener('resize', place); removeEventListener('mousedown', outside); removeEventListener('blur', left) }
  }, [open])
  const close = (): void => { setOpen(false); if (!isPhone) trigger.current?.focus() }
  return (
    <div ref={root} className={`popup ${open ? 'open' : ''} ${className}`}
      onBlur={(e) => { if (e.relatedTarget && !root.current?.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => {
        if (!open || fromBelow) return
        if (e.key === 'Escape') { e.stopPropagation(); close() }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const items = [...panel.current!.querySelectorAll<HTMLElement>('input, button:not(:disabled)')]
          const at = items.indexOf(document.activeElement as HTMLElement)
          items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
          e.preventDefault()
        }
      }}>
      <button ref={trigger} type="button" aria-label={name} aria-haspopup="true" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open) }}>{button}</button>
      {open && (fromBelow ? <Dialog title={label} className={panelClass} onClose={() => setOpen(false)}>{children}</Dialog> : <>
        {/* Takes the tap that closes it, or that would also press whatever is there. */}
        {isPhone && <div className="shade" onClick={() => setOpen(false)} />}
        <div ref={panel} className={`panel ${panelClass}`}>{children(close)}</div>
      </>)}
    </div>
  )
}
