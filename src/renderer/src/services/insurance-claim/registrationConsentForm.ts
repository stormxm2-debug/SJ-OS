import type { FillItem } from '@renderer/services/files/pdfFill'
import {
  buildClaimFormItems,
  type BuildClaimFormItemsOptions,
  type ClaimFormTemplateSlot
} from './claimFormFill'
import { REGISTRATION_CONSENT_SLOTS } from './registrationConsentDefaults'

/**
 * KB손해보험 고객등록 3쪽 동의서 순수 자동 채움.
 *
 * - 체크 9곳(기본 ON) · 작성일 YY/MM/DD 3칸 · 서명 1칸을 기존 pdfFill 규약으로 채운다.
 * - 서명 이미지는 넘겨받은 data URL만 쓴다(총무 화면에서 바로 받은 서명 또는 고객 사전 동의 서명). 여기서는 저장하지 않는다.
 * - PDF 생성은 기존 `pdfFill.ts` 의 fillPdf() 를 지연 로드해 재사용한다.
 */

export interface RegistrationConsentValues {
  registrationYYYY: string
  registrationMM: string
  registrationDD: string
}

export interface BuildRegistrationConsentOptions extends BuildClaimFormItemsOptions {
  /** 작성일 — 생략하면 오늘(로컬 날짜) */
  date?: Date | string
  /** 채울 슬롯(테스트·변형용) — 기본은 공식 실측 13슬롯 */
  slots?: ClaimFormTemplateSlot[]
  /** 고객이 실제로 동의한 항목 번호(1~9). 주면 그 항목만 V체크한다. 생략하면 consentChecks 규칙대로. */
  agreedItems?: readonly number[] | null
  /** 서명자(고객) 이름 — 슬롯에 fieldKey 'signerName' 칸이 있을 때만 찍힌다. */
  signerName?: string | null
}

export interface BuildRegistrationConsentPdfOptions extends BuildRegistrationConsentOptions {
  /** 테스트용 주입 — 없으면 pdfFill.fillPdf 사용 */
  fill?: (original: ArrayBuffer, items: FillItem[]) => Promise<Uint8Array>
}

function resolveDate(date: Date | string | undefined): Date {
  if (date instanceof Date) return Number.isNaN(date.getTime()) ? new Date() : date
  if (typeof date === 'string') {
    const m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(date.trim())
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    const parsed = new Date(date)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

/** 작성일 → 3쪽 '20__ 년 __ 월 __ 일' 칸에 넣을 2자리 값(0 채움). */
export function buildRegistrationConsentValues(date: Date | string = new Date()): RegistrationConsentValues {
  const d = resolveDate(date)
  return {
    registrationYYYY: String(d.getFullYear() % 100).padStart(2, '0'),
    registrationMM: String(d.getMonth() + 1).padStart(2, '0'),
    registrationDD: String(d.getDate()).padStart(2, '0')
  }
}

/** 동의한 항목 번호(1~9, 동의함 순서)에 해당하는 체크 칸만 남긴다. 체크가 아닌 칸은 그대로 둔다. */
export function slotsForAgreedItems(
  slots: ClaimFormTemplateSlot[],
  agreedItems: readonly number[] | null | undefined
): ClaimFormTemplateSlot[] {
  if (!agreedItems) return slots
  let no = 0
  return slots.filter((s) => {
    if (s.kind !== 'check') return true
    no += 1
    return agreedItems.includes(no)
  })
}

/** 슬롯 + 값 → 편집기/그리기 항목. 체크는 consentChecks!==false 일 때만, 서명은 전달 시에만 넣는다. */
export function buildRegistrationConsentItems(
  slots: ClaimFormTemplateSlot[],
  values: RegistrationConsentValues | Record<string, string>,
  opts: BuildClaimFormItemsOptions = {}
): FillItem[] {
  const valueMap: Record<string, string> = { ...values }
  return buildClaimFormItems(slots, valueMap, opts)
}

/**
 * 보안(암호화)된 PDF 는 pdf-lib 가 복호화하지 못해, 채우면 열리지 않거나 체크·서명이 빠진 파일이 된다.
 * 깨진 동의서가 팩스로 나가지 않도록 채우기 전에 멈춘다.
 */
export const PROTECTED_CONSENT_PDF_MESSAGE =
  '보안이 걸린 PDF라 체크·서명을 넣을 수 없습니다. 동의서를 인쇄 → "Microsoft Print to PDF"로 다시 저장해서 사용해 주세요.'

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/**
 * 업로드한 3쪽 동의서 PDF 원본(메모리)에 체크·작성일·서명을 그려 새 PDF를 만든다.
 * 이 함수는 원본 파일·서명을 저장하지 않는다.
 */
export async function buildRegistrationConsentPdf(
  pdfBytes: ArrayBuffer | Uint8Array,
  opts: BuildRegistrationConsentPdfOptions = {}
): Promise<Uint8Array> {
  const byteLength = pdfBytes instanceof Uint8Array ? pdfBytes.byteLength : pdfBytes.byteLength
  if (!byteLength) throw new Error('동의서 PDF 파일이 비어 있습니다.')

  const values = { ...buildRegistrationConsentValues(opts.date ?? new Date()), signerName: opts.signerName ?? '' }
  const slots = slotsForAgreedItems(opts.slots ?? REGISTRATION_CONSENT_SLOTS, opts.agreedItems)
  const items = buildRegistrationConsentItems(slots, values, {
    consentChecks: opts.consentChecks,
    signatureDataUrl: opts.signatureDataUrl
  })
  if (items.length === 0) throw new Error('동의서에 채울 항목이 없습니다.')

  const original = pdfBytes instanceof Uint8Array ? toArrayBuffer(pdfBytes) : pdfBytes
  if (opts.fill) return opts.fill(original, items)
  const { PDFDocument } = await import('pdf-lib')
  if ((await PDFDocument.load(original, { ignoreEncryption: true })).isEncrypted) {
    throw new Error(PROTECTED_CONSENT_PDF_MESSAGE)
  }
  return (await import('@renderer/services/files/pdfFill')).fillPdf(original, items)
}
