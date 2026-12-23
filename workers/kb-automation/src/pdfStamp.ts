import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { fitClaimText } from '../../../src/renderer/src/services/files/pdfTextLayout'
import {
  buildRegistrationConsentValues,
  buildRegistrationConsentItems,
  slotsForAgreedItems,
  PROTECTED_CONSENT_PDF_MESSAGE
} from '../../../src/renderer/src/services/insurance-claim/registrationConsentForm'
import { REGISTRATION_CONSENT_SLOTS } from '../../../src/renderer/src/services/insurance-claim/registrationConsentDefaults'
import type { FillItem } from '../../../src/renderer/src/services/files/pdfFill'

/**
 * KB손해보험 고객등록 3쪽 동의서 — Node(pdf-lib) 13슬롯 자동 채움.
 *
 * 기존 앱 코드를 그대로 재사용한다:
 *  - 13슬롯 실측 좌표: src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts
 *  - 값·항목 생성: registrationConsentForm.ts (buildRegistrationConsentValues / buildRegistrationConsentItems)
 *  - 그리기 규칙: src/renderer/src/services/files/pdfFill.ts 의 fillPdf 와 동일한 좌표·크기 계산
 *    (앱은 한글 폰트를 `?url` 에셋으로 불러오지만, Node 워커는 같은 NanumGothic TTF 파일을 fs 로 읽는다)
 *
 * 13슬롯 = 1쪽 V체크 3 · 2쪽 V체크 4 · 3쪽 V체크 2 (총 9) + 3쪽 작성일 YY/MM/DD 3칸 + 3쪽 서명(인) 1칸.
 * 서명 이미지는 메모리에서만 읽어 PDF 에 심고 어떤 로그에도 남기지 않는다.
 */

export interface StampConsentOptions {
  /** 작성일 — 생략하면 오늘(로컬 날짜) */
  date?: Date | string
  /** 동의함 9곳 V체크 (기본 true) */
  consentChecks?: boolean
  /** 고객이 실제로 동의한 항목 번호(1~9) — 주면 그 항목만 V체크한다 */
  agreedItems?: readonly number[] | null
  /** 서명자(고객) 이름 — 슬롯에 fieldKey 'signerName' 칸이 있을 때만 찍힌다 */
  signerName?: string | null
  /** 이 고객 본인의 서명 PNG 바이트 (선택) */
  signaturePng?: Uint8Array | null
  /** 나눔고딕 TTF 경로 (기본: 저장소 src/renderer/src/assets/fonts/NanumGothic-Regular.ttf) */
  fontPath?: string
}

export interface StampConsentResult {
  bytes: Uint8Array
  pageCount: number
  dateValues: { registrationYYYY: string; registrationMM: string; registrationDD: string }
  counts: { total: number; check: number; text: number; signature: number }
  signatureIncluded: boolean
  /** 서명이 없을 때 경고 문구 */
  warning?: string
}

/** 저장소 루트 기준 나눔고딕 경로 (dist → workers/kb-automation/dist → ../../.. = repo root) */
export function defaultFontPath(): string {
  return resolvePath(__dirname, '../../../src/renderer/src/assets/fonts/NanumGothic-Regular.ttf')
}

function resolveFontPath(explicit?: string): string {
  if (explicit && existsSync(explicit)) return explicit
  const fallback = defaultFontPath()
  if (existsSync(fallback)) return fallback
  return explicit ?? fallback
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/** 13슬롯 항목 생성 (서명 제외 — 서명은 PNG 바이트로 따로 그린다). 로그·요약용으로 항목 메타만 돌려준다. */
export function buildStampItems(
  date: Date | string = new Date(),
  opts: Pick<StampConsentOptions, 'consentChecks' | 'agreedItems' | 'signerName'> = {}
): { items: FillItem[]; dateValues: { registrationYYYY: string; registrationMM: string; registrationDD: string } } {
  const dateValues = buildRegistrationConsentValues(date)
  const slots = slotsForAgreedItems(REGISTRATION_CONSENT_SLOTS, opts.agreedItems)
  const items = buildRegistrationConsentItems(slots, { ...dateValues, signerName: opts.signerName ?? '' }, {
    consentChecks: opts.consentChecks !== false,
    signatureDataUrl: null
  })
  return { items, dateValues }
}

/**
 * 원본 3쪽 동의서 PDF(메모리)에 체크 9 · 작성일 3 · 서명 1 을 그려 새 PDF 바이트를 만든다.
 * 원본 파일은 수정하지 않는다.
 */
export async function stampConsentPdf(
  pdfBytes: ArrayBuffer | Uint8Array,
  opts: StampConsentOptions = {}
): Promise<StampConsentResult> {
  const input = pdfBytes instanceof Uint8Array ? toArrayBuffer(pdfBytes) : pdfBytes
  if (!input || input.byteLength === 0) throw new Error('동의서 PDF 파일이 비어 있습니다.')

  const { items, dateValues } = buildStampItems(opts.date ?? new Date(), {
    consentChecks: opts.consentChecks,
    agreedItems: opts.agreedItems,
    signerName: opts.signerName
  })

  // 고객 서명이 없으면 경고만 남기고 서명 칸은 비운다.
  const signatureBytes = opts.signaturePng && opts.signaturePng.byteLength > 0 ? opts.signaturePng : null
  const warning = signatureBytes ? undefined : '고객 서명이 없어 서명 칸을 비워 둡니다.'

  const doc = await PDFDocument.load(input, { ignoreEncryption: true })
  if (doc.isEncrypted) throw new Error(PROTECTED_CONSENT_PDF_MESSAGE)
  const pages = doc.getPages()

  // 한글 텍스트(작성일 3칸)가 있으면 나눔고딕을 통째로 임베드 (앱 pdfFill 과 동일 — subset:false)
  let font: Awaited<ReturnType<typeof doc.embedFont>> | undefined
  if (items.some((i) => i.kind === 'text' && (i.text ?? '').trim())) {
    const fontPath = resolveFontPath(opts.fontPath)
    if (!existsSync(fontPath)) throw new Error(`한글 폰트 파일을 찾을 수 없습니다: ${fontPath}`)
    doc.registerFontkit(fontkit)
    font = await doc.embedFont(await readFile(fontPath), { subset: false })
  }

  for (const it of items) {
    const page = pages[it.page]
    if (!page) continue
    const { width, height } = page.getSize()
    const x = it.xf * width
    const yTop = it.yf * height
    const scale = width / 595 // A4 폭 기준 비례 (pdfFill 과 동일)

    if (it.kind === 'text' && it.text?.trim() && font) {
      const baseSize = (it.sizePt ?? 14) * scale
      const text = String(it.text).normalize('NFC')
      const maxWidthF =
        typeof it.maxWidthF === 'number' && it.maxWidthF > 0
          ? Math.min(it.maxWidthF, Math.max(0, 1 - it.xf))
          : Math.max(0.05, 1 - it.xf - 0.04)
      const fitted = fitClaimText(text, {
        fontSize: baseSize,
        maxWidth: Math.max(8, maxWidthF * width),
        maxLines: it.maxLines ?? 1,
        minFontSize: Math.min(baseSize, 5 * scale),
        measure: (t, size) => font!.widthOfTextAtSize(t, size)
      })
      fitted.lines.forEach((line, idx) => {
        const y = height - yTop - fitted.size - idx * fitted.lineHeight
        if (y < 0) return
        page.drawText(line, { x, y, size: fitted.size, font, color: rgb(0.08, 0.1, 0.14) })
      })
    } else if (it.kind === 'check') {
      const s = (it.sizePt ?? 16) * scale
      const stroke = { thickness: Math.max(1.2, s * 0.16), color: rgb(0.05, 0.35, 0.85) }
      page.drawLine({
        start: { x, y: height - yTop - s * 0.55 },
        end: { x: x + s * 0.35, y: height - yTop - s * 0.95 },
        ...stroke
      })
      page.drawLine({
        start: { x: x + s * 0.35, y: height - yTop - s * 0.95 },
        end: { x: x + s, y: height - yTop - s * 0.05 },
        ...stroke
      })
    }
  }

  // 서명(인) 1칸 — 실측 슬롯(kind:'signature') 위치에 투명 PNG 를 비율 유지로 가운데 배치
  let signatureIncluded = false
  if (signatureBytes) {
    const sigSlot = REGISTRATION_CONSENT_SLOTS.find((s) => s.kind === 'signature')
    const page = sigSlot ? pages[sigSlot.page] : undefined
    if (sigSlot && page) {
      const png = await doc.embedPng(signatureBytes)
      const { width, height } = page.getSize()
      const x = sigSlot.xf * width
      const yTop = sigSlot.yf * height
      const boxW = Math.max(12, (sigSlot.widthF ?? 0.14) * width)
      const boxH = Math.max(8, (sigSlot.heightF ?? 0.04) * height)
      const ratio = Math.min(boxW / png.width, boxH / png.height)
      const drawW = png.width * ratio
      const drawH = png.height * ratio
      const dx = x + (boxW - drawW) / 2
      const dyTop = yTop + (boxH - drawH) / 2
      page.drawImage(png, { x: dx, y: height - dyTop - drawH, width: drawW, height: drawH })
      signatureIncluded = true
    }
  }

  const bytes = await doc.save()
  const counts = {
    total: items.length + (signatureIncluded ? 1 : 0),
    check: items.filter((i) => i.kind === 'check').length,
    text: items.filter((i) => i.kind === 'text').length,
    signature: signatureIncluded ? 1 : 0
  }
  return { bytes, pageCount: pages.length, dateValues, counts, signatureIncluded, warning }
}

/** 파일 경로 입출력 래퍼 */
export async function stampConsentPdfFile(
  inputPath: string,
  outputPath: string,
  opts: StampConsentOptions = {}
): Promise<StampConsentResult> {
  const raw = await readFile(inputPath)
  const res = await stampConsentPdf(new Uint8Array(raw), opts)
  await writeFile(outputPath, res.bytes)
  return res
}
