import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { fitClaimText } from './pdfTextLayout'
import { ProtectedPdfError } from './pdfProtection'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vite 에셋(?url) 임포트
import koreanFontUrl from '@renderer/assets/fonts/NanumGothic-Regular.ttf?url'

/**
 * PDF 양식 채우기 코어 (전부 브라우저 메모리에서 처리 — 서버 전송 없음).
 *
 * - 좌표는 화면에서 찍은 지점을 페이지 크기의 비율(0~1, 좌상단 원점)로 저장하고,
 *   PDF 좌표(좌하단 원점)로 변환해 원본 PDF 위에 그린다. 원본은 수정하지 않는다.
 * - 한글 텍스트는 나눔고딕(OFL)을 통째로 임베드 — 표준 PDF 폰트는 한글이 안 나온다.
 *   (subset 임베드는 pdf-lib 에서 글자가 빠져 저장되는 문제가 있어 쓰지 않는다.)
 * - 서명은 PNG(투명 배경)로 임베드.
 */

export type FillKind = 'text' | 'check' | 'sign' | 'signature'

/**
 * 박스형 글자 칸(예: 주민등록번호 13칸) 배치.
 * 한 문자열을 글자별로 잘라 1칸=1글자로 칸 가운데에 그린다. 하이픈('-')은 칸을 차지하지 않고,
 * hyphenAfter 칸 뒤에서 hyphenGapF 만큼 자리를 건너뛴다(인쇄된 '-' 자리).
 */
export interface ClaimBoxGrid {
  /** 전체 칸 수 */
  cells: number
  /** 첫 칸 왼쪽 x(페이지 폭 비율) */
  xf: number
  /** 칸 하나의 폭(페이지 폭 비율) */
  cellWF: number
  /** 이웃 칸 왼쪽 사이 간격(페이지 폭 비율) */
  pitchF: number
  /** 앞 몇 칸 뒤에 하이픈 자리를 건너뛴다 (예: 주민등록번호 6, 휴대폰 [3, 7] = 3-4-4) */
  hyphenAfter?: number | number[]
  /** 하이픈 자리에서 더 건너뛸 폭(페이지 폭 비율) — hyphenAfter 와 같은 순서(단일 숫자·배열 모두 가능) */
  hyphenGapF?: number | number[]
  /** 칸 높이(페이지 높이 비율) — 있으면 항목 yf 를 칸 위쪽으로 보고 글자를 세로 가운데에 놓는다 */
  heightF?: number
}

/** 인쇄된 안내문·라벨 자리를 흰색으로 덮고 그 위에 값을 그리는 영역(페이지 비율, 좌상단 원점) */
export interface ClaimFillMask {
  xf: number
  yf: number
  widthF: number
  heightF: number
}

export interface FillItem {
  id: string
  /** 0-based 페이지 번호 */
  page: number
  /** 페이지 가로/세로 대비 비율 (0~1, 좌상단 원점) */
  xf: number
  yf: number
  kind: FillKind
  text?: string
  /** A4(595pt) 기준 포인트 크기 — 페이지 폭에 비례 스케일. check 는 체크 표시 크기(기본 16pt). */
  sizePt?: number
  /** 텍스트가 넘지 않아야 할 폭(페이지 폭 대비 비율). 없으면 페이지 오른쪽 여백 안까지. */
  maxWidthF?: number
  /** 최대 줄 수(기본 1 — 한 줄 양식 칸). 2 이상이면 개행을 보존해 여러 줄로 그린다. */
  maxLines?: number
  /** 여러 줄 글자 블록이 넘지 않아야 할 높이(페이지 높이 비율) */
  maxHeightF?: number
  /** 박스형 글자 칸(주민번호 13칸 등) — 있으면 한 글자씩 칸 가운데에 그린다 */
  boxGrid?: ClaimBoxGrid
  /** 인쇄된 안내문·라벨 자리를 흰색으로 덮는다 */
  mask?: ClaimFillMask
  sign?: { dataUrl: string; wf: number }
  /** 서명 이미지(투명 PNG data URL) — kind:'signature' 에서만 쓴다. 메모리에만 둔다(저장 금지). */
  signatureDataUrl?: string
  /** 서명 이미지가 들어갈 칸 크기(페이지 비율, 좌상단 원점 기준) */
  widthF?: number
  heightF?: number
  /** 양식 자동 배치용 항목 키(예: insuredName) — 있으면 이 위치를 양식 템플릿으로 기억한다. */
  fieldKey?: string
}

/** 한글 입력(IME)이 자소 분리된 채로 들어와도 PDF에는 항상 완성형(NFC)으로 그린다. */
export function normalizePdfText(raw: string | null | undefined): string {
  return String(raw ?? '').normalize('NFC')
}

let fontCache: ArrayBuffer | null = null

/** 한글 폰트 로드 (최초 1회만 네트워크, 이후 메모리 캐시). */
export async function loadKoreanFont(): Promise<ArrayBuffer> {
  if (fontCache) return fontCache
  const res = await fetch(koreanFontUrl as string)
  if (!res.ok) throw new Error('한글 폰트를 불러오지 못했습니다.')
  fontCache = await res.arrayBuffer()
  return fontCache
}

/** pdf.js 지연 로드 (+worker 연결) — 편집기를 열 때만 내려받는다. */
export async function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
  const pdfjs = await import('pdfjs-dist')
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — vite 에셋(?url) 임포트
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default as string
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  return pdfjs
}

/** 원본 PDF 위에 입력 항목들을 그려 새 PDF 바이트를 만든다. 보안(암호화) PDF면 ProtectedPdfError. */
export async function fillPdf(original: ArrayBuffer, items: FillItem[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original, { ignoreEncryption: true })
  if (doc.isEncrypted) throw new ProtectedPdfError()
  let font: Awaited<ReturnType<typeof doc.embedFont>> | undefined
  if (items.some((i) => i.kind === 'text' && (i.text ?? '').trim())) {
    doc.registerFontkit(fontkit)
    font = await doc.embedFont(await loadKoreanFont(), { subset: false })
  }
  const pages = doc.getPages()

  for (const it of items) {
    const page = pages[it.page]
    if (!page) continue
    const { width, height } = page.getSize()
    const x = it.xf * width
    const yTop = it.yf * height
    const scale = width / 595 // A4 폭 기준 비례

    // 안내문·서명 라벨 자리를 흰색으로 덮고 값(글자·서명)을 그 위에 그린다.
    if (it.mask && (it.kind === 'text' || it.kind === 'signature')) {
      const mx = it.mask.xf * width
      const myTop = it.mask.yf * height
      const mw = it.mask.widthF * width
      const mh = it.mask.heightF * height
      page.drawRectangle({ x: mx, y: height - myTop - mh, width: mw, height: mh, color: rgb(1, 1, 1) })
    }

    if (it.kind === 'text' && it.text?.trim() && font) {
      const baseSize = (it.sizePt ?? 14) * scale
      const text = normalizePdfText(it.text)
      if (it.boxGrid && it.boxGrid.cells > 0 && it.boxGrid.cellWF > 0) {
        drawBoxGridText(page, it, text, font, width, height, baseSize)
        continue
      }
      // 칸 폭: 항목에 지정된 폭 → 없으면 페이지 오른쪽 여백(4%) 안까지
      const maxWidthF =
        typeof it.maxWidthF === 'number' && it.maxWidthF > 0
          ? Math.min(it.maxWidthF, Math.max(0, 1 - it.xf))
          : Math.max(0.05, 1 - it.xf - 0.04)
      // 한 줄 칸은 개행을 공백으로 합치고, 폭을 넘으면 글자 크기를 줄이거나 '…'로 자른다.
      // (maxLines>=2 인 칸만 개행을 보존해 여러 줄로 나눈다.)
      const fitted = fitClaimText(text, {
        fontSize: baseSize,
        maxWidth: Math.max(8, maxWidthF * width),
        maxLines: it.maxLines ?? 1,
        maxHeight:
          typeof it.maxHeightF === 'number' && it.maxHeightF > 0 ? it.maxHeightF * height : undefined,
        minFontSize: Math.min(baseSize, 5 * scale),
        measure: (t, size) => font.widthOfTextAtSize(t, size)
      })
      fitted.lines.forEach((line, idx) => {
        const y = height - yTop - fitted.size - idx * fitted.lineHeight
        if (y < 0) return // 페이지 아래로는 그리지 않는다
        page.drawText(line, { x, y, size: fitted.size, font, color: rgb(0.08, 0.1, 0.14) })
      })
    } else if (it.kind === 'check') {
      // sizePt 로 체크 표시 크기를 정할 수 있다(동의함 네모 안에 맞춰 작게: 11pt 등). 기본 16pt.
      const s = (it.sizePt ?? 16) * scale
      const stroke = { thickness: Math.max(1.2, s * 0.16), color: rgb(0.05, 0.35, 0.85) }
      page.drawLine({ start: { x, y: height - yTop - s * 0.55 }, end: { x: x + s * 0.35, y: height - yTop - s * 0.95 }, ...stroke })
      page.drawLine({ start: { x: x + s * 0.35, y: height - yTop - s * 0.95 }, end: { x: x + s, y: height - yTop - s * 0.05 }, ...stroke })
    } else if (it.kind === 'signature' && it.signatureDataUrl) {
      // 투명 PNG 서명 — 정해진 칸(widthF×heightF) 안에 비율을 유지한 채 가운데 배치한다.
      const png = await doc.embedPng(it.signatureDataUrl)
      const boxW = Math.max(12, (it.widthF ?? 0.14) * width)
      const boxH = Math.max(8, (it.heightF ?? 0.04) * height)
      const ratio = Math.min(boxW / png.width, boxH / png.height)
      const drawW = png.width * ratio
      const drawH = png.height * ratio
      const dx = x + (boxW - drawW) / 2
      const dyTop = yTop + (boxH - drawH) / 2
      page.drawImage(png, { x: dx, y: height - dyTop - drawH, width: drawW, height: drawH })
    } else if (it.kind === 'sign' && it.sign) {
      const png = await doc.embedPng(it.sign.dataUrl)
      const w = Math.max(24, (it.sign.wf || 0.25) * width)
      const h = w * (png.height / png.width)
      page.drawImage(png, { x, y: height - yTop - h, width: w, height: h })
    }
  }
  return doc.save()
}

/**
 * 박스형 글자 칸(주민번호 13칸 등) — 문자열의 글자를 '-'·공백을 빼고 1칸씩 칸 가운데에 그린다.
 * 앞 6자리만 있는 값은 첫 6칸만 채운다.
 */
function drawBoxGridText(
  page: PDFPage,
  it: FillItem,
  text: string,
  font: PDFFont,
  width: number,
  height: number,
  baseSize: number
): void {
  const g = it.boxGrid
  if (!g) return
  const chars = Array.from(text.replace(/[\s-]/g, ''))
  const cellW = g.cellWF * width
  const cellH = typeof g.heightF === 'number' && g.heightF > 0 ? g.heightF * height : undefined
  const hyphens = g.hyphenAfter === undefined ? [] : Array.isArray(g.hyphenAfter) ? g.hyphenAfter : [g.hyphenAfter]
  const hyphenGaps = g.hyphenGapF === undefined ? [] : Array.isArray(g.hyphenGapF) ? g.hyphenGapF : [g.hyphenGapF]
  for (let i = 0; i < chars.length && i < g.cells; i++) {
    const ch = chars[i]
    const hyphenGap = hyphens.reduce((acc, h, k) => acc + (i >= h ? hyphenGaps[k] ?? 0 : 0), 0)
    const leftF = g.xf + i * g.pitchF + hyphenGap
    const cx = leftF * width + cellW / 2
    let size = baseSize
    let tw = font.widthOfTextAtSize(ch, size)
    if (tw > cellW * 0.92) {
      size = Math.max(1, (size * cellW * 0.92) / tw)
      tw = font.widthOfTextAtSize(ch, size)
    }
    const tx = cx - tw / 2
    let ty: number
    if (cellH !== undefined) {
      const cellTop = it.yf * height
      const top = cellTop + (cellH - size) / 2
      ty = height - top - size
    } else {
      ty = height - it.yf * height - size
    }
    if (ty < 0) continue
    page.drawText(ch, { x: tx, y: ty, size, font, color: rgb(0.08, 0.1, 0.14) })
  }
}

/** 여러 PDF를 순서대로 한 파일로 합친다. 보안(암호화) PDF가 섞이면 ProtectedPdfError. */
export async function mergePdfs(parts: (ArrayBuffer | Uint8Array)[]): Promise<Uint8Array> {
  const out = await PDFDocument.create()
  for (const part of parts) {
    const src = await PDFDocument.load(part, { ignoreEncryption: true })
    if (src.isEncrypted) throw new ProtectedPdfError()
    const pages = await out.copyPages(src, src.getPageIndices())
    pages.forEach((pg) => out.addPage(pg))
  }
  return out.save()
}
