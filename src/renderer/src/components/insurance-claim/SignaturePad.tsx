import { useEffect, useRef, useState } from 'react'
import { Eraser, PenLine } from 'lucide-react'

/**
 * 서명 패드 — 마우스·터치·펜(Pointer Events)으로 이름을 쓰면
 * 투명 배경 PNG(data URL)로 만들어 위쪽 화면의 **메모리 state** 로만 넘긴다.
 *
 * - 저장 금지: 이 컴포넌트는 localStorage·DB에 아무것도 쓰지 않는다.
 *   새로고침하거나 화면을 벗어나면 서명은 사라진다.
 * - 여백은 잘라내 서명란(작은 칸)에 들어갈 때 글씨가 꽉 차 보이게 한다.
 */
export default function SignaturePad({
  value,
  onChange,
  hint = '본인(서명권자)이 직접 서명한 이미지가 아래 서명란에 들어갑니다 · 새로고침 시 초기화',
  width = 360,
  height = 120
}: {
  value: string | null
  onChange: (dataUrl: string | null) => void
  hint?: string
  /** 화면에 보이는 패드 크기(CSS px). 캔버스는 2배 해상도로 그린다. */
  width?: number
  height?: number
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const hasInk = useRef(false)
  const [ready, setReady] = useState(Boolean(value))

  const ctxOf = (): CanvasRenderingContext2D | null => canvasRef.current?.getContext('2d') ?? null

  const clearCanvas = (): void => {
    const c = canvasRef.current
    const ctx = c?.getContext('2d')
    if (c && ctx) ctx.clearRect(0, 0, c.width, c.height)
    hasInk.current = false
    setReady(false)
  }

  // 바깥에서 서명을 비우면(초기화 등) 캔버스도 같이 비운다.
  useEffect(() => {
    if (value === null) clearCanvas()
  }, [value])

  const pos = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * e.currentTarget.width,
      y: ((e.clientY - rect.top) / rect.height) * e.currentTarget.height
    }
  }

  const exportTrimmedPng = (): string | null => {
    const c = canvasRef.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return null
    const { width: w, height: h } = c
    const data = ctx.getImageData(0, 0, w, h).data
    let minX = w
    let minY = h
    let maxX = -1
    let maxY = -1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    if (maxX < 0) return null
    const pad = 10
    minX = Math.max(0, minX - pad)
    minY = Math.max(0, minY - pad)
    maxX = Math.min(w - 1, maxX + pad)
    maxY = Math.min(h - 1, maxY + pad)
    const out = document.createElement('canvas')
    out.width = maxX - minX + 1
    out.height = maxY - minY + 1
    const octx = out.getContext('2d')
    if (!octx) return null
    octx.drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height)
    return out.toDataURL('image/png')
  }

  const start = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const ctx = ctxOf()
    if (!ctx) return
    e.preventDefault()
    drawing.current = true
    hasInk.current = true
    const p = pos(e)
    ctx.strokeStyle = '#101828'
    ctx.lineWidth = 6
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
    ctx.lineTo(p.x + 0.01, p.y + 0.01)
    ctx.stroke()
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const move = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!drawing.current) return
    const ctx = ctxOf()
    if (!ctx) return
    e.preventDefault()
    const p = pos(e)
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
  }

  // 일부 안드로이드 웹뷰는 pointercancel 없이 touchcancel 로 끊긴다 — 그려 둔 서명은 살리고 입력만 끝낸다.
  const cancel = (e: React.SyntheticEvent<HTMLCanvasElement>): void => {
    if (!drawing.current) return
    e.preventDefault()
    end()
  }

  const end = (): void => {
    if (!drawing.current) return
    drawing.current = false
    if (!hasInk.current) return
    const url = exportTrimmedPng()
    if (url) {
      setReady(true)
      onChange(url)
    }
  }

  const clear = (): void => {
    clearCanvas()
    onChange(null)
  }

  return (
    <div>
      <div className="rounded-xl border border-[#cbd5e1] bg-[#f8fafc] p-2">
        <canvas
          ref={canvasRef}
          width={width * 2}
          height={height * 2}
          aria-label="서명 입력 패드 (마우스 또는 손가락으로 이름을 써 주세요)"
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onTouchCancel={cancel}
          onPointerLeave={(e) => {
            if (drawing.current && e.buttons === 0) end()
          }}
          className="block w-full cursor-crosshair touch-none select-none rounded-lg bg-white"
          // 모바일 터치 드래그(touch-action: none)로 서명하는 동안 페이지·모달이 스크롤되지 않게 한다.
          style={{ maxWidth: width, aspectRatio: `${width} / ${height}`, touchAction: 'none' }}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1 text-[12px] font-bold text-[#475569]">
            <PenLine className="h-3.5 w-3.5" />
            {ready ? '서명 입력됨 — 서명란에 자동으로 들어갑니다' : '마우스·손가락으로 여기에 이름을 써 주세요'}
          </span>
          <button
            type="button"
            onClick={clear}
            disabled={!ready && !value}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-40"
          >
            <Eraser className="h-3.5 w-3.5" /> 지우기
          </button>
        </div>
      </div>
      <p className="mt-1 text-[12px] leading-4 text-[#64748b]">{hint}</p>
    </div>
  )
}
