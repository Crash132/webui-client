import { useSyncExternalStore } from 'react'

/**
 * An artifact is drawn by the system on top of this window's page, so nothing of ours can be in front of it. Whatever
 * wants to be, such as a dialog, says so here, and the panel puts a picture in the artifact's place for that long.
 */

/** What is in front, by the part of the window it takes up; null is all of it. */
let covers: { box: Element | null }[] = []
const listeners = new Set<() => void>()
const change = (next: typeof covers): void => {
  covers = next
  for (const listener of listeners) listener()
}

/** Returns what to call once it is gone. */
export function cover(box: Element | null = null): () => void {
  const mine = { box }
  change([...covers, mine])
  return () => change(covers.filter((c) => c !== mine))
}

const overlap = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** Whether anything is in front at all, such as a menu. */
export const useAnyCover = (): boolean =>
  useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => covers.length > 0)

/** Whether something is in front of an element. */
export function useCovered(element: Element | null): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    () => covers.some(({ box }) => !box || (!!element && overlap(box.getBoundingClientRect(), element.getBoundingClientRect()))))
}
