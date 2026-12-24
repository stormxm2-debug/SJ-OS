import { PDFDocument } from 'pdf-lib'
import { ProtectedPdfError } from '../files/pdfProtection'

/**
 * 모바일팩스용 청구서류 PDF 묶음 — 전부 브라우저 메모리에서 만든다(서버 호출·비용 없음).
 *
 * 보험사별로 체크한 서류(이미지 PNG/JPEG + PDF)를 pdf-lib 로 1개의 PDF로 병합한다.
 *  - PDF 서류: 원본 페이지를 그대로 순서대로 복사
 *  - 이미지 서류: A4 1장에 비율을 유지해 여백 안에 맞춰 그린다(사진 1장 = 1페이지)
 *  - PC: 브라우저 파일 다운로드
 *  - 모바일(PWA): 파일 공유를 지원하면 navigator.share 로 모바일팩스·파일 앱에 바로 넘기고,
 *    지원하지 않으면 다운로드로 폴백한다(공유 취소 AbortError 는 조용히 무시).
 */

/** A4 크기(pt). */
const A4_WIDTH = 595.28
const A4_HEIGHT = 841.89
/** 이미지 페이지 여백(pt) — 팩스로 보내도 잘리지 않을 정도의 최소 여백. */
const IMAGE_MARGIN = 16

export interface ClaimPdfInput {
  name: string
  /** 원본 MIME 타입(있으면 매직바이트 판별 실패 시 보조로 쓴다). */
  type?: string
  bytes: Uint8Array | ArrayBuffer
}

export type ClaimPdfKind = 'pdf' | 'png' | 'jpg'

function toBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input)
}

function startsWithBytes(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[i] !== signature[i]) return false
  }
  return true
}

/** 파일 내용(매직바이트) 우선, 없으면 MIME/확장자로 서류 종류 판별. */
export function detectClaimPdfKind(doc: ClaimPdfInput): ClaimPdfKind | null {
  const bytes = toBytes(doc.bytes)
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46])) return 'pdf' // %PDF
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'jpg'
  const type = String(doc.type ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (type === 'application/pdf' || /\.pdf$/i.test(doc.name)) return 'pdf'
  if (type === 'image/png') return 'png'
  if (type === 'image/jpeg' || type === 'image/jpg') return 'jpg'
  return null
}

/**
 * 서류들을 순서대로 1개의 PDF로 병합한다.
 * 지원하지 않는 형식이거나 읽을 수 없는 PDF가 있으면 해당 파일명을 포함한 Error를 던진다.
 * 보안(암호화) PDF는 복사하면 빈 쪽이 되므로 합치지 않고, 해당 파일을 모두 모아 한 번에 알린다.
 */
export async function mergeClaimDocuments(docs: ClaimPdfInput[]): Promise<Uint8Array> {
  if (docs.length === 0) throw new Error('PDF로 저장할 서류가 없습니다.')
  const out = await PDFDocument.create()
  const protectedNames: string[] = []

  for (const doc of docs) {
    const bytes = toBytes(doc.bytes)
    const kind = detectClaimPdfKind({ ...doc, bytes })
    if (kind === 'pdf') {
      try {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
        if (src.isEncrypted) {
          protectedNames.push(doc.name)
          continue
        }
        const copied = await out.copyPages(src, src.getPageIndices())
        copied.forEach((page) => out.addPage(page))
      } catch {
        throw new Error(`"${doc.name}" PDF를 읽을 수 없습니다. 암호가 걸렸거나 손상된 파일입니다.`)
      }
      continue
    }
    if (kind === 'png' || kind === 'jpg') {
      let image: Awaited<ReturnType<PDFDocument['embedPng']>>
      try {
        image = kind === 'png' ? await out.embedPng(bytes) : await out.embedJpg(bytes)
      } catch {
        throw new Error(`"${doc.name}" 이미지를 PDF로 넣을 수 없습니다. JPG 또는 PNG로 다시 저장해 주세요.`)
      }
      const page = out.addPage([A4_WIDTH, A4_HEIGHT])
      const maxW = A4_WIDTH - IMAGE_MARGIN * 2
      const maxH = A4_HEIGHT - IMAGE_MARGIN * 2
      const scale = Math.min(maxW / image.width, maxH / image.height)
      const width = image.width * scale
      const height = image.height * scale
      page.drawImage(image, {
        x: (A4_WIDTH - width) / 2,
        y: (A4_HEIGHT - height) / 2,
        width,
        height
      })
      continue
    }
    throw new Error(`"${doc.name}" 파일은 PDF·JPG·PNG만 PDF로 합칠 수 있습니다.`)
  }

  if (protectedNames.length > 0) throw new ProtectedPdfError(protectedNames)
  if (out.getPageCount() === 0) throw new Error('PDF로 만들 페이지가 없습니다.')
  return await out.save()
}

// ── 파일명 ──────────────────────────────────────────────────────────────────────

/** Windows·macOS·모바일에서 금지되는 파일명 문자(제어문자 포함). */
const FORBIDDEN_FILENAME_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/g

/** 파일명 한 조각 정리 — 금지 문자 제거, 공백·앞뒤 점 정리, 길이 제한. */
export function sanitizeFilenamePart(value: string | null | undefined, fallback: string): string {
  let s = String(value ?? '')
    .replace(FORBIDDEN_FILENAME_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  s = s.replace(/^\.+/, '').replace(/\.+$/, '').trim()
  if (!s) return fallback
  const cut = s.slice(0, 40).trim()
  return cut || fallback
}

/** 현지 날짜 → YYYYMMDD. */
export function formatClaimDateStamp(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

/** 청구서류_{고객명}_{보험사}_{YYYYMMDD}.pdf */
export function buildClaimPdfFilename(input: {
  customerName?: string | null
  insurer: string
  date?: Date
}): string {
  const customer = sanitizeFilenamePart(input.customerName, '고객')
  const insurer = sanitizeFilenamePart(input.insurer, '보험사')
  const stamp = formatClaimDateStamp(input.date ?? new Date())
  return `청구서류_${customer}_${insurer}_${stamp}.pdf`
}

// ── 저장 · 공유 (브라우저) ──────────────────────────────────────────────────────

export type SaveClaimPdfResult =
  | { mode: 'share' }
  | { mode: 'download' }
  | { mode: 'cancelled' }

export interface SaveClaimPdfOptions {
  /** 모바일이 아닌 환경에서도 공유를 시도하도록 강제(테스트·특수 환경용). */
  forceShare?: boolean
}

/** 모바일(PWA·폰 브라우저)인지 — PC 에서는 공유시트 대신 다운로드로 저장한다. */
export function isMobileNavigator(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true
  // iPadOS 13+ 는 데스크톱(Macintosh) UA + 멀티터치로 온다
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1
}

function isAbortError(err: unknown): boolean {
  return Boolean(err) && (err as { name?: string }).name === 'AbortError'
}

/** 브라우저 파일 다운로드 (`<a download>` + object URL). */
export function downloadClaimPdf(bytes: Uint8Array, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/**
 * PDF 저장 — 모바일에서 파일 공유가 가능하면 navigator.share 로 넘기고,
 * 그 외에는 다운로드한다. 공유 창을 닫은 경우는 cancelled 로 반환한다(오류 아님).
 */
export async function saveClaimPdf(
  bytes: Uint8Array,
  filename: string,
  opts: SaveClaimPdfOptions = {}
): Promise<SaveClaimPdfResult> {
  const mobile = opts.forceShare ?? isMobileNavigator()
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { canShare?: (data: ShareData) => boolean })
      : null
  if (mobile && nav && typeof File !== 'undefined' && typeof nav.share === 'function' && typeof nav.canShare === 'function') {
    const file = new File([bytes as BlobPart], filename, { type: 'application/pdf' })
    let shareable = false
    try {
      shareable = nav.canShare({ files: [file] })
    } catch {
      shareable = false
    }
    if (shareable) {
      try {
        await nav.share({ files: [file], title: filename })
        return { mode: 'share' }
      } catch (err) {
        if (isAbortError(err)) return { mode: 'cancelled' }
        // 공유 실패(권한·미지원 등) → 다운로드로 폴백
      }
    }
  }
  downloadClaimPdf(bytes, filename)
  return { mode: 'download' }
}
