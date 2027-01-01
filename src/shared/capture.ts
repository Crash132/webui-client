/** A part of a screen, where each number is a share of its width or height, from 0 to 1. */
export interface Area { x: number; y: number; width: number; height: number }

/** What the page that lies over a screen can do. */
export interface CaptureBridge {
  /** The picture of the screen that it shows, as a JPEG. */
  shot(): Promise<Uint8Array<ArrayBuffer>>
  /** It is drawn, and can be put in front of the person. */
  ready(): void
  /** What they chose, or null if they want nothing. */
  choose(area: Area | null): void
}

const WHOLE: Area = { x: 0, y: 0, width: 1, height: 1 }
/** Anything smaller than this many pixels is a click that slipped. */
const SLIP = 6

interface Point { x: number; y: number }
interface Size { width: number; height: number }

const within = (n: number, most: number): number => Math.max(0, Math.min(n, most))

/** From where the button went down to where it came up. A click is for the whole screen. */
export function areaBetween(from: Point, to: Point, { width, height }: Size): Area {
  const [left, right] = [within(from.x, width), within(to.x, width)].sort((a, b) => a - b) as [number, number]
  const [top, bottom] = [within(from.y, height), within(to.y, height)].sort((a, b) => a - b) as [number, number]
  if (right - left < SLIP && bottom - top < SLIP) return WHOLE
  return { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height }
}

/** The same part in the pixels of a picture of the screen. It has at least one each way. */
export function pixelsOf(area: Area, { width, height }: Size): Area {
  const x = Math.min(Math.round(area.x * width), width - 1)
  const y = Math.min(Math.round(area.y * height), height - 1)
  return {
    x, y,
    width: Math.max(1, Math.min(Math.round(area.width * width), width - x)),
    height: Math.max(1, Math.min(Math.round(area.height * height), height - y))
  }
}
