import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { fitClaimText } from '../../../src/renderer/src/services/files/pdfTextLayout'
import {
  buildRegistrationConsentValuesForSlots,
  buildRegistrationConsentItems,
  slotsForAgreedItems,
  PROTECTED_CONSENT_PDF_MESSAGE,
  type RegistrationDateValues
} from '../../../src/renderer/src/services/insurance-claim/registrationConsentForm'
import type { ClaimFormTemplateSlot } from '../../../src/renderer/src/services/insurance-claim/claimFormFill'
import { REGISTRATION_CONSENT_SLOTS } from '../../../src/renderer/src/services/insurance-claim/registrationConsentDefaults'
import type { FillItem } from '../../../src/renderer/src/services/files/pdfFill'
import { buildCustomerValues, digitsOnly, type KbCustomerSource } from './customerValues'

/**
 * 보험사 고객등록 동의서 — Node(pdf-lib) 슬롯 자동 채움.
 *
 * - 슬롯은 보험사별로 넘긴다(`opts.slots`). 생략하면 기존 KB손해보험 13슬롯
 *   (src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts).
 * - 값·항목 생성은 앱과 같은 규칙(registrationConsentForm.ts)을 재사용한다.
 * - 슬롯 종류: check(동의함 V체크) · text(작성일·고객 정보 등) · signature(서명 이미지, 여러 곳 지원)
 * - 서명 이미지는 메모리에서만 읽어 PDF 에 심고 어떤 로그에도 남기지 않는다.
 *
 * KB 13슬롯 = 1쪽 V체크 3 · 2쪽 V체크 4 · 3쪽 V체크 2 (총 9) + 3쪽 작성일 YY/MM/DD 3칸 + 3쪽 서명(인) 1칸.
 */

export interface StampConsentOptions {
  /** 작성일 — 생략하면 오늘(로컬 날짜) */
  date?: Date | string
  /** 동의함 V체크 (기본 true) */
  consentChecks?: boolean
  /** 고객이 실제로 동의한 항목 번호(1~N, 체크 슬롯 순서) — 주면 그 항목만 V체크한다 */
  agreedItems?: readonly number[] | null
  /** 서명자(고객) 이름 — 슬롯에 fieldKey 'signerName' 칸이 있을 때만 찍힌다 */
  signerName?: string | null
  /** 이 고객 본인의 서명 PNG 바이트 (선택) */
  signaturePng?: Uint8Array | null
  /** 나눔고딕 TTF 경로 (기본: 저장소 src/renderer/src/assets/fonts/NanumGothic-Regular.ttf) */
  fontPath?: string
  /** 보험사별 양식 슬롯 — 생략하면 KB손해보험 13슬롯 */
  slots?: ClaimFormTemplateSlot[]
  /** 고객 정보 (고객 이름·주민번호·전화·주소·이메일·생년월일 슬롯 값으로 쓰임) */
  customer?: KbCustomerSource | null
  /** 추가로 넣을 텍스트 값 (보험사 양식 전용 fieldKey) — 마지막에 덮어쓴다 */
  extraValues?: Record<string, string> | null
}

export interface StampConsentResult {
  bytes: Uint8Array
  pageCount: number
  dateValues: RegistrationDateValues
  counts: { total: number; check: number; text: number; signature: number }
  /** 서명 이미지를 1곳 이상 넣었는지 */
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

function resolveStampDate(date?: Date | string): Date {
  if (date instanceof Date) return Number.isNaN(date.getTime()) ? new Date() : date
  if (typeof date === 'string') {
    const m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(date.trim())
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    const parsed = new Date(date)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

/**
 * 슬롯에 채울 텍스트 값 맵.
 * - 작성일(기존 KB: registrationYYYY/MM/DD, 범용: claimDate·consentDate 파생값)
 * - 고객 정보(customerName·customerRrn·customerPhone·customerAddress·customerEmail·customerBirth + buildCustomerValues 키)
 * - 서명자 이름(signerName) · 호출자 추가 값(extraValues)
 */
export function buildStampValueMap(
  date: Date | string | undefined,
  opts: Pick<StampConsentOptions, 'signerName' | 'customer' | 'extraValues'> = {}
): Record<string, string> {
  const d = resolveStampDate(date)
  const yyyy = String(d.getFullYear())
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const yy = yyyy.slice(2)
  const iso = `${yyyy}-${mm}-${dd}`
  const values: Record<string, string> = {
    registrationYYYY: yy,
    registrationMM: mm,
    registrationDD: dd,
    claimDate: iso,
    claimYYYY: yyyy,
    claimYY: yy,
    claimMM: mm,
    claimDD: dd,
    consentDate: iso,
    consentYYYY: yyyy,
    consentYY: yy,
    consentMM: mm,
    consentDD: dd,
    signerName: opts.signerName ? String(opts.signerName).trim() : ''
  }
  const c = opts.customer
  if (c) {
    values.customerName = String(c.name ?? '').trim()
    values.customerPhone = String(c.phone ?? '').trim()
    values.customerRrn = digitsOnly(c.rrn)
    values.customerBirth = String(c.birthDate ?? '').trim() || digitsOnly(c.rrn).slice(0, 6)
    values.customerAddress = String(c.address ?? '').trim()
    values.customerEmail = String(c.email ?? '').trim()
    const decomposed = buildCustomerValues(c)
    for (const [k, v] of Object.entries(decomposed)) {
      if (v && !values[k]) values[k] = v
    }
  }
  if (opts.extraValues) {
    for (const [k, v] of Object.entries(opts.extraValues)) {
      if (typeof v === 'string') values[k] = v
    }
  }
  return values
}

/** 슬롯 항목 생성 (서명 제외 — 서명은 PNG 바이트로 따로 그린다). 로그·요약용으로 항목 메타만 돌려준다. */
export function buildStampItems(
  date: Date | string = new Date(),
  opts: Pick<
    StampConsentOptions,
    'consentChecks' | 'agreedItems' | 'signerName' | 'slots' | 'customer' | 'extraValues'
  > = {}
): { items: FillItem[]; dateValues: RegistrationDateValues } {
  const slots = opts.slots ?? REGISTRATION_CONSENT_SLOTS
  const dateValues = buildRegistrationConsentValuesForSlots(date, slots)
  const chosen = slotsForAgreedItems(slots, opts.agreedItems)
  const values = buildStampValueMap(date, opts)
  const items = buildRegistrationConsentItems(chosen, { ...values, ...dateValues }, {
    consentChecks: opts.consentChecks !== false,
    signatureDataUrl: null
  })
  return { items, dateValues }
}

/**
 * 원본 동의서 PDF(메모리)에 체크·작성일·서명을 그려 새 PDF 바이트를 만든다.
 * 원본 파일은 수정하지 않는다.
 */
export async function stampConsentPdf(
  pdfBytes: ArrayBuffer | Uint8Array,
  opts: StampConsentOptions = {}
): Promise<StampConsentResult> {
  const input = pdfBytes instanceof Uint8Array ? toArrayBuffer(pdfBytes) : pdfBytes
  if (!input || input.byteLength === 0) throw new Error('동의서 PDF 파일이 비어 있습니다.')

  const slots = opts.slots ?? REGISTRATION_CONSENT_SLOTS
  const { items, dateValues } = buildStampItems(opts.date ?? new Date(), {
    consentChecks: opts.consentChecks,
    agreedItems: opts.agreedItems,
    signerName: opts.signerName,
    slots,
    customer: opts.customer,
    extraValues: opts.extraValues
  })

  // 고객 서명이 없으면 경고만 남기고 서명 칸은 비운다.
  const signatureBytes = opts.signaturePng && opts.signaturePng.byteLength > 0 ? opts.signaturePng : null
  const warning = signatureBytes ? undefined : '고객 서명이 없어 서명 칸을 비워 둡니다.'

  const doc = await PDFDocument.load(input, { ignoreEncryption: true })
  if (doc.isEncrypted) throw new Error(PROTECTED_CONSENT_PDF_MESSAGE)
  const pages = doc.getPages()
  // 쪽이 모자란 PDF(다 열리기 전에 저장된 경우)에 채우면 서명·체크가 빠진 동의서가 나간다.
  const needed = Math.max(0, ...slots.map((s) => s.page + 1))
  if (pages.length < needed) {
    throw new Error(`동의서 PDF 가 ${pages.length}쪽뿐입니다(${needed}쪽 필요). 동의서 창에 모든 쪽이 열린 뒤 다시 저장해 주세요.`)
  }

  // 한글 텍스트가 있으면 나눔고딕을 통째로 임베드 (앱 pdfFill 과 동일 — subset:false)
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

  // 서명(인) 슬롯 — kind:'signature' 전체(보험사 양식에 따라 여러 곳). 투명 PNG 를 비율 유지로 가운데 배치
  let signatureCount = 0
  if (signatureBytes) {
    const sigSlots = slots.filter((s) => s.kind === 'signature')
    if (sigSlots.length > 0) {
      const png = await doc.embedPng(signatureBytes)
      for (const sigSlot of sigSlots) {
        const page = pages[sigSlot.page]
        if (!page) continue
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
        signatureCount += 1
      }
    }
  }
  const signatureIncluded = signatureCount > 0

  const bytes = await doc.save()
  const counts = {
    total: items.length + signatureCount,
    check: items.filter((i) => i.kind === 'check').length,
    text: items.filter((i) => i.kind === 'text').length,
    signature: signatureCount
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
