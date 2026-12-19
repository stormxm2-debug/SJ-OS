/**
 * 복합 설계 — 가입제안서 PDF 페이지를 그림으로 그리고, 뺄 특약 줄에 빨간 X를 그린다.
 * 전부 기기 안에서 처리한다 (PDF·그림이 서버로 올라가지 않는다).
 */

import { loadPdfjs } from '@renderer/services/files/pdfFill'
import type { RowBox } from './proposalParser'

export interface PageImage {
  pageNum: number
  /** 그린 그림 (data: 주소) */
  url: string
  /** PDF 기준 크기 (scale 1) — RowBox 좌표와 같은 단위 */
  width: number
  height: number
}

const RENDER_SCALE = 2

/** 쪽들을 그림으로 그린다 (pageNums 를 안 주면 모든 쪽). pdf.js 가 버퍼를 넘겨 가져가므로 매번 새로 읽은 버퍼를 준다. */
export async function renderPages(file: File, pageNums?: number[]): Promise<PageImage[]> {
  const pdfjs = await loadPdfjs()
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const doc = await task.promise
  const out: PageImage[] = []
  try {
    const nums = pageNums ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)
    for (const pageNum of nums) {
      if (pageNum < 1 || pageNum > doc.numPages) continue
      const page = await doc.getPage(pageNum)
      const base = page.getViewport({ scale: 1 })
      const vp = page.getViewport({ scale: RENDER_SCALE })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(vp.width)
      canvas.height = Math.ceil(vp.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx, viewport: vp, canvas } as Parameters<typeof page.render>[0]).promise
      // 앱 보안 설정(CSP)이 blob: 그림을 막아 data: 주소로 둔다
      out.push({ pageNum, url: canvas.toDataURL('image/png'), width: base.width, height: base.height })
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
  return out
}

/** X 표시 영역 — 담보 줄보다 살짝 넓게 */
/** 쪽에서 담보표가 끝나는 아래쪽 + 여백 (빈 곳 잘라내기용). 표가 없으면 쪽 전체 */
export function contentBottom(page: PageImage, boxes: RowBox[]): number {
  if (boxes.length === 0) return page.height
  return Math.min(page.height, Math.max(...boxes.map((b) => b.bottom)) + 60)
}

export function markRect(box: RowBox): { x: number; y: number; w: number; h: number } {
  const x = box.left - 4
  const y = box.top - 2
  return { x, y, w: box.right - box.left + 8, h: box.bottom - box.top + 4 }
}

function drawMark(ctx: CanvasRenderingContext2D, box: RowBox, s: number): void {
  const r = markRect(box)
  const x = r.x * s
  const y = r.y * s
  const w = r.w * s
  const h = r.h * s
  ctx.save()
  ctx.fillStyle = 'rgba(225, 29, 72, 0.12)'
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = '#e11d48'
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(2, 1.4 * s)
  // 줄 전체를 가로지르는 X
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + w, y + h)
  ctx.moveTo(x, y + h)
  ctx.lineTo(x + w, y)
  ctx.stroke()
  ctx.restore()
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('그림을 불러오지 못했습니다.'))
    img.src = url
  })
}

/**
 * X를 그린 페이지들을 위아래로 이어 붙여 PNG 한 장으로 만든다.
 * 2026-12-18 대표 지시: PDF 원본 그대로 — 쪽 전체·모든 쪽, 머리줄 없이 (title·cropBottom 을 안 주면 그렇게 된다).
 */
export async function markedImage(
  pages: PageImage[],
  marks: { pageNum: number; box: RowBox }[],
  /** 맨 위 머리줄 — 비우면 PDF 원본 그대로(머리줄 없이) */
  title = '',
  /** 쪽마다 이 높이(PDF 기준) 아래의 빈 곳은 잘라낸다 */
  cropBottom: Record<number, number> = {}
): Promise<Blob> {
  const imgs = await Promise.all(pages.map((p) => loadImage(p.url)))
  const width = Math.max(...imgs.map((i) => i.naturalWidth))
  const shownH = pages.map((p, i) => {
    const s = imgs[i].naturalWidth / p.width
    const c = cropBottom[p.pageNum]
    return Math.round(Math.min(imgs[i].naturalHeight, c ? c * s : imgs[i].naturalHeight))
  })
  const headH = title ? 64 : 0
  const gap = 12
  const height = headH + shownH.reduce((n, h) => n + h + gap, 0)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('그림을 만들지 못했습니다.')
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 0, width, height)
  if (title) {
    ctx.fillStyle = '#0e1e3a'
    ctx.fillRect(0, 0, width, headH)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 28px "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(title, 24, headH / 2)
  }

  let y = headH
  pages.forEach((p, i) => {
    const img = imgs[i]
    const h = shownH[i]
    ctx.drawImage(img, 0, 0, img.naturalWidth, h, 0, y, img.naturalWidth, h)
    const s = img.naturalWidth / p.width
    ctx.save()
    ctx.translate(0, y)
    ctx.beginPath()
    ctx.rect(0, 0, img.naturalWidth, h)
    ctx.clip()
    for (const m of marks) if (m.pageNum === p.pageNum) drawMark(ctx, m.box, s)
    ctx.restore()
    y += h + gap
  })
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'))
  if (!blob) throw new Error('그림을 만들지 못했습니다.')
  return blob
}

/**
 * 클립보드에 그림을 넣는다 (카톡 채팅창에 바로 붙여넣기).
 * Safari 는 클릭한 그 순간에 ClipboardItem 을 만들어야 해서 Blob 대신 Promise 를 넘긴다.
 */
export async function copyImage(make: () => Promise<Blob>): Promise<boolean> {
  try {
    const CI = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem
    if (!navigator.clipboard?.write || !CI) return false
    await navigator.clipboard.write([new CI({ 'image/png': make() })])
    return true
  } catch {
    return false
  }
}

/** 공유창(카톡 등)으로 보내기. 공유창이 없으면 파일로 저장한다. */
export async function shareImage(blob: Blob, fileName: string): Promise<'shared' | 'saved' | 'failed'> {
  const file = new File([blob], fileName, { type: 'image/png' })
  if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return 'shared'
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'shared'
    }
  }
  return saveImage(blob, fileName) ? 'saved' : 'failed'
}

export function saveImage(blob: Blob, fileName: string): boolean {
  try {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
    return true
  } catch {
    return false
  }
}

/** 보낼 그림의 한 조각 — 쪽 번호와 PDF 기준(scale 1) 자를 영역 */
export interface CropRegion {
  pageNum: number
  x: number
  y: number
  w: number
  h: number
}

/**
 * 담보 부분만 자를 영역 (2026-12-19 대표 지시: "X 친 거 보낼 때는 담보 부분만").
 * 쪽마다 담보 줄들을 감싸고, 위로는 표 머리글(가입금액·보험료 줄)까지 조금 더 넣는다.
 */
export function tableRegions(
  pages: { pageNum: number; width: number; height: number }[],
  boxesByPage: Record<number, RowBox[]>
): CropRegion[] {
  const out: CropRegion[] = []
  for (const p of pages) {
    const boxes = boxesByPage[p.pageNum] ?? []
    if (boxes.length === 0) continue
    const top = Math.max(0, Math.min(...boxes.map((b) => b.top)) - 36)
    // 아래로는 합계 줄까지 보이게
    const bottom = Math.min(p.height, Math.max(...boxes.map((b) => b.bottom)) + 30)
    const left = Math.max(0, Math.min(...boxes.map((b) => b.left)) - 12)
    const right = Math.min(p.width, Math.max(...boxes.map((b) => b.right)) + 12)
    out.push({ pageNum: p.pageNum, x: left, y: top, w: right - left, h: bottom - top })
  }
  return out
}

/** 보낼 그림은 화면용보다 선명하게 다시 그린다 (카톡이 줄여도 글자가 읽히게) */
const SEND_SCALE = 3.2

/**
 * 영역들을 PDF에서 새로 선명하게 그려 자르고, X를 그려 위아래로 이어 붙인 PNG.
 * 영역이 없으면(담보표를 못 읽은 PDF) null.
 */
export async function croppedImage(file: File, regions: CropRegion[], marks: { pageNum: number; box: RowBox }[]): Promise<Blob | null> {
  if (regions.length === 0) return null
  const pdfjs = await loadPdfjs()
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const doc = await task.promise
  const pieces: HTMLCanvasElement[] = []
  try {
    for (const r of regions) {
      if (r.pageNum < 1 || r.pageNum > doc.numPages) continue
      const page = await doc.getPage(r.pageNum)
      const vp = page.getViewport({ scale: SEND_SCALE })
      const full = document.createElement('canvas')
      full.width = Math.ceil(vp.width)
      full.height = Math.ceil(vp.height)
      const fctx = full.getContext('2d')
      if (!fctx) continue
      fctx.fillStyle = '#ffffff'
      fctx.fillRect(0, 0, full.width, full.height)
      await page.render({ canvasContext: fctx, viewport: vp, canvas: full } as Parameters<typeof page.render>[0]).promise
      for (const m of marks) if (m.pageNum === r.pageNum) drawMark(fctx, m.box, SEND_SCALE)
      const piece = document.createElement('canvas')
      piece.width = Math.round(r.w * SEND_SCALE)
      piece.height = Math.round(r.h * SEND_SCALE)
      piece.getContext('2d')?.drawImage(full, r.x * SEND_SCALE, r.y * SEND_SCALE, piece.width, piece.height, 0, 0, piece.width, piece.height)
      pieces.push(piece)
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
  if (pieces.length === 0) return null
  const gap = 24
  const out = document.createElement('canvas')
  out.width = Math.max(...pieces.map((p) => p.width))
  out.height = pieces.reduce((n, p) => n + p.height, 0) + gap * (pieces.length - 1)
  const ctx = out.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, out.width, out.height)
  let y = 0
  for (const p of pieces) {
    ctx.drawImage(p, 0, y)
    y += p.height + gap
  }
  return new Promise<Blob | null>((res) => out.toBlob(res, 'image/png'))
}

/** 공유창으로 여러 장 보내기 (PDF 전체는 쪽마다 한 장씩 — 긴 한 장은 카톡이 잘라 버린다) */
export async function shareImages(blobs: Blob[], baseName: string): Promise<'shared' | 'saved' | 'failed'> {
  const files = blobs.map((b, i) => new File([b], blobs.length > 1 ? `${baseName}_${i + 1}.png` : `${baseName}.png`, { type: 'image/png' }))
  if (typeof navigator.share === 'function' && navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files })
      return 'shared'
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'shared'
    }
  }
  let ok = true
  files.forEach((f) => {
    ok = saveImage(f, f.name) && ok
  })
  return ok ? 'saved' : 'failed'
}
