import { areaBetween, type CaptureBridge } from '../../shared/capture'
import './capture.css'

/** Lies over a whole screen with a picture of it, for someone to draw a box on. See src/main/capture.ts. */
const { capture } = window as unknown as { capture: CaptureBridge }
const shot = document.querySelector<HTMLImageElement>('#shot')!
const box = document.querySelector<HTMLElement>('#box')!
let from: { x: number; y: number } | null = null

const size = () => ({ width: innerWidth, height: innerHeight })

addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return capture.choose(null)
  from = { x: e.clientX, y: e.clientY }
  document.documentElement.setPointerCapture(e.pointerId)
})
addEventListener('pointermove', (e) => {
  if (!from) return
  const area = areaBetween(from, { x: e.clientX, y: e.clientY }, size())
  document.body.classList.add('drawing')
  box.classList.add('drawn')
  Object.assign(box.style, { left: `${area.x * 100}%`, top: `${area.y * 100}%`, width: `${area.width * 100}%`, height: `${area.height * 100}%` })
})
addEventListener('pointerup', (e) => {
  if (from && e.button === 0) capture.choose(areaBetween(from, { x: e.clientX, y: e.clientY }, size()))
})
addEventListener('contextmenu', (e) => e.preventDefault())
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') capture.choose(null)
  if (e.key === 'Enter') capture.choose({ x: 0, y: 0, width: 1, height: 1 })
})

shot.src = URL.createObjectURL(new Blob([await capture.shot()], { type: 'image/jpeg' }))
await shot.decode()
capture.ready()
