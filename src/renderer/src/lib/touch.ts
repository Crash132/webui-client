/** What a finger can pull around on a phone: the list of chats, an artifact, and what comes up from below. */

/** How far a finger goes before it is clear what it is up to. */
const SLOP = 9
/** In pixels per millisecond: a flick counts however short it was. */
const FLICK = 0.35
/** So close to the side a finger means the list, or the way back to the chat, even on a wide table that could be scrolled. */
const EDGE = 24
/** The way iOS itself moves such things. */
export const EASING = 'cubic-bezier(.32, .72, 0, 1)'

interface Gesture {
  /** Whether it is for this, once its direction is clear: 1 for right and down, -1 for left and up. */
  begin(direction: 1 | -1, target: Element, from: number): boolean
  move(distance: number): void
  /** `flicked` is the direction of a finger that was still fast when it left. */
  end(distance: number, flicked: 1 | -1 | 0): void
}

/**
 * Tells `on` what becomes of the finger that came down with this. What is under a finger may be replaced while it is there,
 * such as the words of a reply that is still being written. Then the page hears nothing more of it, only what was there does.
 */
export function watch(start: TouchEvent, on: (e: TouchEvent) => void, options: AddEventListenerOptions): void {
  for (const type of ['touchmove', 'touchend', 'touchcancel']) start.target!.addEventListener(type, on as (e: Event) => void, options)
}

/** Follows a finger along one axis. Returns what to call to stop that. */
function follow(area: HTMLElement, axis: 'x' | 'y', { begin, move, end }: Gesture): () => void {
  let touched: { id: number; x: number; y: number; at: number; target: Element } | null = null
  let going = false
  let trail: { to: number; at: number }[] = []
  const over = new AbortController()
  const place = (touch: Touch): number => (axis === 'x' ? touch.clientX : touch.clientY)
  const mine = (e: TouchEvent): Touch | undefined => [...e.changedTouches].find((touch) => touch.identifier === touched?.id)
  const stop = (distance = 0, flicked: 1 | -1 | 0 = 0): void => {
    touched = null
    if (!going) return
    going = false
    end(distance, flicked)
  }

  const onStart = (e: TouchEvent): void => {
    stop()
    const touch = e.touches[0]!
    const target = e.target as Element
    // Two fingers, one that moves the ends of a selection, or one that moves the cursor.
    if (e.touches.length > 1 || !getSelection()!.isCollapsed || target === document.activeElement) return
    touched = { id: touch.identifier, x: touch.clientX, y: touch.clientY, at: e.timeStamp, target }
    watch(e, onLost, { passive: false, signal: over.signal })
  }
  const onLost = (e: TouchEvent): void => {
    if (!area.contains(e.target as Element)) (e.type === 'touchmove' ? onMove : onEnd)(e)
  }
  const onMove = (e: TouchEvent): void => {
    const touch = mine(e)
    if (!touch || !touched) return
    if (!going) {
      const [x, y] = [touch.clientX - touched.x, touch.clientY - touched.y]
      const [along, across] = axis === 'x' ? [x, y] : [y, x]
      if (Math.max(Math.abs(x), Math.abs(y)) < SLOP) return
      // One that rests first is about to select text.
      const clear = Math.abs(along) > Math.abs(across) * 1.3 && e.timeStamp - touched.at < 500 && e.cancelable
      if (!clear || !begin(along > 0 ? 1 : -1, touched.target, touched.x)) { touched = null; return }
      going = true
      trail = []
      touched = { ...touched, x: touch.clientX, y: touch.clientY }
    }
    e.preventDefault()
    trail = [...trail.filter(({ at }) => e.timeStamp - at < 100), { to: place(touch), at: e.timeStamp }]
    move(place(touch) - touched[axis])
  }
  const onEnd = (e: TouchEvent): void => {
    const touch = mine(e)
    if (!touch || !touched) return
    if (e.type === 'touchcancel') return stop()
    const since = trail[0]
    const speed = since ? (place(touch) - since.to) / Math.max(1, e.timeStamp - since.at) : 0
    if (going) e.preventDefault() // Otherwise it would also be a tap on whatever is there now.
    stop(place(touch) - touched[axis], Math.abs(speed) < FLICK ? 0 : speed > 0 ? 1 : -1)
  }

  area.addEventListener('touchstart', onStart, { passive: true })
  area.addEventListener('touchmove', onMove, { passive: false })
  area.addEventListener('touchend', onEnd)
  area.addEventListener('touchcancel', onEnd)
  return () => {
    stop()
    over.abort()
    area.removeEventListener('touchstart', onStart)
    area.removeEventListener('touchmove', onMove)
    area.removeEventListener('touchend', onEnd)
    area.removeEventListener('touchcancel', onEnd)
  }
}

/** Whether something under the finger would scroll that way instead, or is a slider. */
function scrolls(target: Element, axis: 'x' | 'y', direction: 1 | -1): boolean {
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
    if (axis === 'x' && el.matches('input[type="range"]')) return true
    const [at, room, overflow] = axis === 'x' ? [el.scrollLeft, el.scrollWidth - el.clientWidth, 'overflowX' as const] : [el.scrollTop, el.scrollHeight - el.clientHeight, 'overflowY' as const]
    if (room > 1 && /auto|scroll/.test(getComputedStyle(el)[overflow]) && (direction > 0 ? at > 0 : at < room - 1)) return true
  }
  return false
}

/** Takes the keyboard away. */
export const leaveText = (): void => (document.activeElement as HTMLElement | null)?.blur()

/**
 * The list of chats comes in from the side and pushes the chat away, wherever in the window a finger pulls it. The style
 * sheet moves it the rest of the way. `settle` gets whether it is to stay there.
 */
export function pullList(workspace: HTMLElement, open: boolean, settle: (open: boolean) => void): () => void {
  const [list, scrim, chat] = ['.sidebar', '.scrim', 'main'].map((name) => workspace.querySelector<HTMLElement>(`:scope > ${name}`)!) as [HTMLElement, HTMLElement, HTMLElement]
  const shown = (distance: number): number => Math.max(0, Math.min(1, (open ? 1 : 0) + distance / list.offsetWidth))
  const draw = (share: number | null): void => {
    workspace.classList.toggle('pulled', share !== null)
    list.style.transform = share === null ? '' : `translateX(${(share - 1) * 100}%)`
    chat.style.transform = share === null ? '' : `translateX(${share * list.offsetWidth}px)`
    scrim.style.opacity = share === null ? '' : String(share)
  }
  return follow(workspace, 'x', {
    begin(direction, target, from) {
      if (direction > 0 === open || target.closest('dialog, .panel, .shade') || (from > EDGE && scrolls(target, 'x', direction))) return false
      leaveText()
      return true
    },
    move: (distance) => draw(shown(distance)),
    end(distance, flicked) {
      draw(null)
      settle(flicked ? flicked > 0 : shown(distance) > 0.5)
    }
  })
}

/**
 * From the edge, a finger pulls what covers the chat away from it. An artifact's own page is in a view of its own, which
 * hears about that from `pulled`.
 */
export function pullBack(cover: HTMLElement, close: () => void): () => void {
  const workspace = cover.parentElement!
  let frame = 0
  const draw = (distance: number): void => {
    workspace.classList.toggle('pulled', distance > 0)
    workspace.style.setProperty('--pulled', `${distance}px`)
    dispatchEvent(new Event('pulled'))
  }
  /** The rest of the way, once the finger is gone. */
  function glide(from: number, to: number, then = (): void => {}): void {
    const start = performance.now()
    const step = (): void => {
      const left = Math.max(0, 1 - (performance.now() - start) / 250) ** 3
      draw(to + (from - to) * left)
      frame = left ? requestAnimationFrame(step) : 0
      if (!left) then()
    }
    step()
  }
  const unfollow = follow(cover, 'x', {
    begin: (direction, target, from) => direction > 0 && from <= EDGE && !frame && !target.closest('dialog, .panel, .shade'),
    move: (distance) => draw(Math.max(0, distance)),
    end(distance, flicked) {
      const gone = flicked ? flicked > 0 : distance > cover.offsetWidth / 3
      if (gone) glide(distance, cover.offsetWidth, close)
      else glide(Math.max(0, distance), 0)
    }
  })
  return () => {
    unfollow()
    cancelAnimationFrame(frame)
    draw(0)
  }
}

/** Something that came up from below goes back there when it is pulled down. */
export function pullDown(sheet: HTMLElement, close: () => void): () => void {
  return follow(sheet, 'y', {
    begin: (direction, target) => direction > 0 && !scrolls(target, 'y', direction),
    move: (distance) => { sheet.style.transform = `translateY(${Math.max(0, distance)}px)` },
    end(distance, flicked) {
      if (flicked ? flicked > 0 : distance > sheet.offsetHeight / 3) return close()
      sheet.animate([{ transform: sheet.style.transform }, { transform: 'none' }], { duration: 250, easing: EASING })
      sheet.style.transform = ''
    }
  })
}
