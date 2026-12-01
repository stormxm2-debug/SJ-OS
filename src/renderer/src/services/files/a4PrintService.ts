import { PDFDocument } from 'pdf-lib'
import { loadPdfjs } from './pdfFill'

/**
 * 서류 A4 인쇄/PDF — 이미지·PDF를 받아 A4 한 장에 꽉 차게(비율 유지) 배치한다.
 *
 * - 입력: 이미지(jpg/png/webp/…) + PDF(각 페이지를 이미지로 렌더).
 * - 배치: 한 장에 1·2·4·6칸(세로/가로), 각 칸에 '비율 유지 최대'로 채움.
 * - 출력: 화면 미리보기(= 인쇄), pdf-lib로 실제 A4 PDF 파일.
 * - 파일은 브라우저 안에서만 처리 — 밖으로 나가지 않는다(보안).
 */

export type PerPage = 1 | 2 | 4 | 6
export type Orientation = 'portrait' | 'landscape'

export interface A4Item {
  id: string
  name: string
  dataUrl: string
  isJpeg: boolean
  width: number
  height: number
}

/** 칸 수 + 방향 → (열, 행). */
export function gridFor(perPage: PerPage, orientation: Orientation): { cols: number; rows: number } {
  const portrait: Record<PerPage, [number, number]> = { 1: [1, 1], 2: [1, 2], 4: [2, 2], 6: [2, 3] }
  const landscape: Record<PerPage, [number, number]> = { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2] }
  const [cols, rows] = (orientation === 'portrait' ? portrait : landscape)[perPage]
  return { cols, rows }
}

let seq = 0
const uid = (): string => `it-${Date.now()}-${seq++}`

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('파일을 읽지 못했습니다.'))
    r.readAsDataURL(file)
  })
}

function imageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth || 1, height: img.naturalHeight || 1 })
    img.onerror = () => resolve({ width: 1, height: 1 })
    img.src = dataUrl
  })
}

/** jpeg/png가 아니면(예: webp·gif) canvas로 png 변환해 pdf-lib 임베드를 보장. */
async function normalizeImage(file: File): Promise<A4Item> {
  const raw = await readDataUrl(file)
  const { width, height } = await imageSize(raw)
  const isJpeg = file.type === 'image/jpeg' || file.type === 'image/jpg'
  const isPng = file.type === 'image/png'
  if (isJpeg || isPng) {
    return { id: uid(), name: file.name, dataUrl: raw, isJpeg, width, height }
  }
  // 변환
  const img = new Image()
  await new Promise<void>((res, rej) => {
    img.onload = () => res()
    img.onerror = () => rej(new Error('이미지를 열지 못했습니다.'))
    img.src = raw
  })
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth || width
  canvas.height = img.naturalHeight || height
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.drawImage(img, 0, 0)
  const png = canvas.toDataURL('image/png')
  return { id: uid(), name: file.name, dataUrl: png, isJpeg: false, width: canvas.width, height: canvas.height }
}

/** PDF 각 페이지 → png 이미지 아이템. */
async function pdfToItems(file: File): Promise<A4Item[]> {
  const buf = await file.arrayBuffer()
  const pdfjs = await loadPdfjs()
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise
  const out: A4Item[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const base = page.getViewport({ scale: 1 })
    // A4 150~200dpi 수준의 선명도: 가로폭 1240px 목표(최대 2.5배).
    const scale = Math.min(2.5, Math.max(1, 1240 / base.width))
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) continue
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await page.render({ canvas, canvasContext: ctx as any, viewport } as any).promise
    out.push({
      id: uid(),
      name: `${file.name} (${p}/${doc.numPages})`,
      dataUrl: canvas.toDataURL('image/png'),
      isJpeg: false,
      width: canvas.width,
      height: canvas.height
    })
  }
  return out
}

/** 파일들 → A4 아이템 배열(이미지 그대로, PDF는 페이지별로 펼침). 순서 유지. */
export async function loadItems(files: File[]): Promise<{ items: A4Item[]; skipped: string[] }> {
  const items: A4Item[] = []
  const skipped: string[] = []
  for (const f of files) {
    try {
      if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
        items.push(...(await pdfToItems(f)))
      } else if (f.type.startsWith('image/')) {
        items.push(await normalizeImage(f))
      } else {
        skipped.push(f.name)
      }
    } catch {
      skipped.push(f.name)
    }
  }
  return { items, skipped }
}

/** 아이템들을 A4 PDF 바이트로 — 미리보기와 같은 격자·'비율 유지 최대'. */
export async function buildA4Pdf(items: A4Item[], perPage: PerPage, orientation: Orientation): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const { cols, rows } = gridFor(perPage, orientation)
  // A4 pt: 595.28 x 841.89 (세로). 여백 ~6mm=17pt, 칸 간격 10pt.
  const P = orientation === 'portrait' ? { w: 595.28, h: 841.89 } : { w: 841.89, h: 595.28 }
  const margin = 17
  const gap = 10
  const cellW = (P.w - 2 * margin - (cols - 1) * gap) / cols
  const cellH = (P.h - 2 * margin - (rows - 1) * gap) / rows
  const perPageCount = cols * rows

  for (let i = 0; i < items.length; i += perPageCount) {
    const slice = items.slice(i, i + perPageCount)
    const page = doc.addPage([P.w, P.h])
    for (let k = 0; k < slice.length; k++) {
      const it = slice[k]
      const c = k % cols
      const r = Math.floor(k / cols)
      const cellX = margin + c * (cellW + gap)
      const cellYTop = P.h - margin - r * (cellH + gap) // 셀 상단 y(위에서 아래로)
      let img
      try {
        img = it.isJpeg ? await doc.embedJpg(it.dataUrl) : await doc.embedPng(it.dataUrl)
      } catch {
        continue
      }
      const scale = Math.min(cellW / img.width, cellH / img.height)
      const drawW = img.width * scale
      const drawH = img.height * scale
      const x = cellX + (cellW - drawW) / 2
      const y = cellYTop - cellH + (cellH - drawH) / 2 // pdf 원점 좌하단
      page.drawImage(img, { x, y, width: drawW, height: drawH })
    }
  }
  return doc.save()
}

/** 다운로드 트리거. */
export function downloadBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
