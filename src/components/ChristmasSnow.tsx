import { useEffect, useRef, useState } from 'react'
import { copy } from '../copy'
import {
  hasSeenChristmasSnowNotice,
  isChristmasSnowSeason,
  markChristmasSnowNoticeSeen,
  useChristmasSnowDisabled,
} from '../lib/christmas-snow'
import { useAppReducedMotion } from '../lib/motion-preference'
import { useOptionalTheme } from '../lib/theme'
import './ChristmasSnow.css'

type SnowLayerName = 'back' | 'front'
type SnowPalette = 'light' | 'dark'
type Rgb = readonly [number, number, number]

type LayerSpec = {
  areaPerFlake: number
  minFlakes: number
  maxFlakes: number
  minSize: number
  maxSize: number
  minSpeed: number
  maxSpeed: number
  minOpacity: number
  maxOpacity: number
  minSway: number
  maxSway: number
  maxSpin: number
}

// 背景层：细小、缓慢、低透明度的雪点；前景层：更大、更快、会旋转的六角雪花。
const LAYER_SPECS: Record<SnowLayerName, LayerSpec> = {
  back: {
    areaPerFlake: 24000, minFlakes: 14, maxFlakes: 56,
    minSize: 3.2, maxSize: 7.6, minSpeed: 10, maxSpeed: 26,
    minOpacity: 0.22, maxOpacity: 0.5, minSway: 6, maxSway: 20, maxSpin: 0.3,
  },
  front: {
    areaPerFlake: 78000, minFlakes: 7, maxFlakes: 18,
    minSize: 10, maxSize: 24, minSpeed: 30, maxSpeed: 68,
    minOpacity: 0.55, maxOpacity: 0.92, minSway: 12, maxSway: 36, maxSpin: 0.75,
  },
}

// 深色主题用白雪；浅色主题用冰蓝，保证在浅底上仍然可见。
const PALETTE: Record<SnowPalette, Record<SnowLayerName, Rgb>> = {
  dark: { back: [255, 255, 255], front: [255, 255, 255] },
  light: { back: [92, 132, 196], front: [70, 110, 176] },
}

type Flake = {
  x: number
  y: number
  size: number
  speed: number
  opacity: number
  swayAmplitude: number
  swayFrequency: number
  phase: number
  rotation: number
  spin: number
}

function rgba([red, green, blue]: Rgb, alpha: number): string {
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

/** 六角雪花晶体：预渲染成精灵图，逐帧只做缩放、透明度和旋转。 */
function createCrystalSprite(color: Rgb): HTMLCanvasElement {
  const size = 96
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return canvas
  const radius = size * 0.42
  context.translate(size / 2, size / 2)
  context.strokeStyle = rgba(color, 1)
  context.fillStyle = rgba(color, 1)
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (let index = 0; index < 6; index += 1) {
    context.save()
    context.rotate((index * Math.PI) / 3)
    context.lineWidth = 3
    context.beginPath()
    context.moveTo(0, 0)
    context.lineTo(0, -radius)
    context.stroke()
    context.lineWidth = 2.2
    context.beginPath()
    for (const [distance, length] of [[0.54, 0.3], [0.82, 0.18]] as const) {
      const base = radius * distance
      const arm = radius * length
      const spread = Math.sin(Math.PI / 3) * arm
      const raise = Math.cos(Math.PI / 3) * arm
      context.moveTo(0, -base)
      context.lineTo(-spread, -base - raise)
      context.moveTo(0, -base)
      context.lineTo(spread, -base - raise)
    }
    context.stroke()
    context.restore()
  }
  context.beginPath()
  context.arc(0, 0, size * 0.045, 0, Math.PI * 2)
  context.fill()
  return canvas
}

/** 背景层用的柔和雪点。 */
function createSoftDotSprite(color: Rgb): HTMLCanvasElement {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return canvas
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  gradient.addColorStop(0, rgba(color, 1))
  gradient.addColorStop(0.45, rgba(color, 0.72))
  gradient.addColorStop(1, rgba(color, 0))
  context.fillStyle = gradient
  context.fillRect(0, 0, size, size)
  return canvas
}

function startSnowfall(canvas: HTMLCanvasElement, layer: SnowLayerName, palette: SnowPalette): () => void {
  const initialContext = canvas.getContext('2d')
  if (!initialContext) return () => undefined
  // 显式固定为非空类型，闭包里的动画帧才能安全复用。
  const context: CanvasRenderingContext2D = initialContext
  const spec = LAYER_SPECS[layer]
  const sprite = layer === 'front' ? createCrystalSprite(PALETTE[palette][layer]) : createSoftDotSprite(PALETTE[palette][layer])
  let width = 0
  let height = 0
  let ratio = 1
  let flakes: Flake[] = []
  let frame = 0
  let previous = 0
  let elapsed = 0

  function spawn(initial: boolean): Flake {
    const size = randomBetween(spec.minSize, spec.maxSize)
    return {
      x: randomBetween(-0.05, 1.05) * width,
      y: initial ? Math.random() * height : -size - Math.random() * 24,
      size,
      speed: randomBetween(spec.minSpeed, spec.maxSpeed),
      opacity: randomBetween(spec.minOpacity, spec.maxOpacity),
      swayAmplitude: randomBetween(spec.minSway, spec.maxSway),
      swayFrequency: randomBetween(0.35, 1.05),
      phase: Math.random() * Math.PI * 2,
      rotation: Math.random() * Math.PI * 2,
      spin: randomBetween(-spec.maxSpin, spec.maxSpin),
    }
  }

  function resize() {
    const nextWidth = Math.max(1, window.innerWidth)
    const nextHeight = Math.max(1, window.innerHeight)
    const nextRatio = Math.min(window.devicePixelRatio || 1, 2)
    if (nextWidth === width && nextHeight === height && nextRatio === ratio) return
    width = nextWidth
    height = nextHeight
    ratio = nextRatio
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const count = Math.max(spec.minFlakes, Math.min(spec.maxFlakes, Math.round((width * height) / spec.areaPerFlake)))
    flakes = Array.from({ length: count }, () => spawn(true))
  }

  function tick(now: number) {
    frame = 0
    if (document.visibilityState === 'hidden') return
    const delta = previous === 0 ? 0 : Math.min(64, now - previous) / 1000
    previous = now
    elapsed += delta
    // 缓慢变化的全局风，让两层雪花保持同一风向。
    const wind = Math.sin(elapsed * 0.11) * 12
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, width, height)
    for (const flake of flakes) {
      flake.x += (wind + Math.sin(elapsed * flake.swayFrequency + flake.phase) * flake.swayAmplitude) * delta
      flake.y += flake.speed * delta
      flake.rotation += flake.spin * delta
      if (flake.y - flake.size > height) {
        Object.assign(flake, spawn(false))
        continue
      }
      if (flake.x < -flake.size * 2) flake.x = width + flake.size * 2
      else if (flake.x > width + flake.size * 2) flake.x = -flake.size * 2
      context.save()
      context.globalAlpha = flake.opacity
      context.translate(flake.x, flake.y)
      context.rotate(flake.rotation)
      context.drawImage(sprite, -flake.size / 2, -flake.size / 2, flake.size, flake.size)
      context.restore()
    }
    frame = window.requestAnimationFrame(tick)
  }

  function start() {
    if (frame || document.visibilityState === 'hidden') return
    previous = 0
    frame = window.requestAnimationFrame(tick)
  }

  function stop() {
    if (frame) window.cancelAnimationFrame(frame)
    frame = 0
    previous = 0
  }

  function handleVisibility() {
    if (document.visibilityState === 'hidden') stop()
    else start()
  }

  resize()
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', handleVisibility)
  start()
  return () => {
    stop()
    window.removeEventListener('resize', resize)
    document.removeEventListener('visibilitychange', handleVisibility)
  }
}

function SnowLayer({ layer, palette }: { layer: SnowLayerName; palette: SnowPalette }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!canvas.current) return
    return startSnowfall(canvas.current, layer, palette)
  }, [layer, palette])
  return <canvas ref={canvas} className={`christmas-snow christmas-snow--${layer}`} />
}

export default function ChristmasSnow() {
  const reducedMotion = useAppReducedMotion()
  const snowDisabled = useChristmasSnowDisabled()
  const theme = useOptionalTheme()
  const [inSeason] = useState(() => isChristmasSnowSeason())
  const [noticeOpen, setNoticeOpen] = useState(false)
  const noticeShown = useRef(false)
  const active = inSeason && !snowDisabled && !reducedMotion
  const palette: SnowPalette = theme?.resolvedTheme === 'dark' ? 'dark' : 'light'

  useEffect(() => {
    if (!active) {
      setNoticeOpen(false)
      return
    }
    if (noticeShown.current || hasSeenChristmasSnowNotice()) return
    noticeShown.current = true
    markChristmasSnowNoticeSeen()
    setNoticeOpen(true)
  }, [active])

  useEffect(() => {
    if (!noticeOpen) return
    const timer = window.setTimeout(() => setNoticeOpen(false), 9000)
    return () => window.clearTimeout(timer)
  }, [noticeOpen])

  return <>
    {active && <div aria-hidden="true">
      <SnowLayer layer="back" palette={palette} />
      <SnowLayer layer="front" palette={palette} />
    </div>}
    {noticeOpen && <div className="pointer-events-none fixed inset-x-4 top-4 z-[70] flex justify-center sm:inset-x-auto sm:right-6 sm:top-6" role="status" aria-live="polite" aria-atomic="true">
      <div className="tool-alert tool-alert--info pointer-events-auto flex w-full max-w-md items-center gap-3 bg-surface-1 shadow-lg">
        <p className="min-w-0 flex-1 text-sm font-medium leading-6">{copy.common.christmasSnowNotice}</p>
        <button type="button" className="-my-2 -mr-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-lg text-ink-muted hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          onClick={() => setNoticeOpen(false)} aria-label={copy.common.animationDismissToast}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </div>}
  </>
}
