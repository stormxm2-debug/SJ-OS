import { REGISTRATION_CONSENT_SLOTS, registrationConsentSlotsFor } from './registrationConsentDefaults'
import type { ClaimFormTemplateSlot } from './claimFormFill'
import { kstDayKey } from '../schedule/calendarMonth'

/**
 * 손해보험 고객등록 서명 — 직원 휴대폰·PC의 SJ 앱에서 받은 **일괄** 고객 서명과 동의 항목.
 *
 * 동의 내용은 직원이 동의서 PDF 를 직접 보여주고, 앱에서는 서명을 한 번만 받는다.
 * 손해보험 11곳의 동의함 개수는 8~12곳으로 달라(롯데·한화 12 · 하나 8 …),
 * 한 번 받은 일괄 서명(1~12)을 각 보험사 동의함 개수에 맞춰 매핑해 모두 재사용한다.
 * 앱과 워커가 같은 규칙을 쓰도록 순수 함수만 둔다.
 */

export interface RegistrationConsentCheck {
  no: number
  page: number
  label: string
}

/** 슬롯의 동의함 체크 순서(1쪽 위 → 마지막 쪽 아래)를 번호표로 바꾼다. */
export function buildRegistrationConsentChecks(slots: readonly ClaimFormTemplateSlot[]): RegistrationConsentCheck[] {
  return slots
    .filter((s) => s.kind === 'check')
    .map((s, i, all) => ({
      no: i + 1,
      page: s.page + 1,
      label: `${s.page + 1}쪽 ${all.slice(0, i + 1).filter((x) => x.page === s.page).length}번째`
    }))
}

/** 보험사 동의서의 동의함 번호표 — 모르는 보험사는 KB 로 떨어뜨리지 않고 빈 목록. */
export function registrationConsentChecksFor(insurer: string | null | undefined): RegistrationConsentCheck[] {
  const slots = insurer ? registrationConsentSlotsFor(insurer) : REGISTRATION_CONSENT_SLOTS
  return slots ? buildRegistrationConsentChecks(slots) : []
}

/** KB손해보험 동의서의 동의함 9곳 — 번호는 1쪽 위 → 3쪽 아래 순서. */
export const KB_CONSENT_CHECKS: readonly RegistrationConsentCheck[] = buildRegistrationConsentChecks(REGISTRATION_CONSENT_SLOTS)
export const KB_CONSENT_ITEM_COUNT = KB_CONSENT_CHECKS.length

/**
 * 손해보험 11곳 고객등록 동의서의 동의함 최대 개수(롯데·한화 12곳).
 * registration_pre_consents.agreed_items 상한 — 20261224_registration_pre_consents_max12.sql 기준.
 */
export const REGISTRATION_CONSENT_MAX_ITEMS = 12

/** 손해보험 11곳 중 가장 적은 동의함 개수(하나 8곳). */
export const REGISTRATION_CONSENT_MIN_ITEMS = 8

/** 1..count 번호표. */
export function agreedItemsRange(count: number): number[] {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  return Array.from({ length: n }, (_, i) => i + 1)
}

/**
 * 저장된 일괄 동의 항목(1~12)을 그 보험사의 동의함 개수(checkCount)에 맞춘다.
 *
 * 보험사마다 동의함 개수가 달라(8~12) 12곳짜리 보험사에서 받은 전체 동의([1..12])를
 * 9곳짜리 KB 동의서에도 그대로 써야 한다 — 이 보험사에 없는 번호(예: KB의 10~12)는 버리고
 * 남은 번호만 V체크한다. 결과는 중복 없는 오름차순. 잘못된 값은 무시한다.
 */
export function agreedItemsForInsurer(
  agreedItems: readonly (number | string)[] | null | undefined,
  checkCount: number
): number[] {
  const max = Math.max(0, Math.floor(Number(checkCount) || 0))
  if (!Array.isArray(agreedItems) || max === 0) return []
  const out = new Set<number>()
  for (const raw of agreedItems) {
    const n = Number(raw)
    if (Number.isInteger(n) && n >= 1 && n <= max) out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

/** 이 보험사의 동의함 checkCount곳 **전부**에 동의했는지(일괄 서명 1건이 이 보험사에 꽉 차는지). */
export function isAllAgreedForInsurer(
  agreedItems: readonly (number | string)[] | null | undefined,
  checkCount: number
): boolean {
  const n = Math.max(0, Math.floor(Number(checkCount) || 0))
  if (n === 0) return false
  return agreedItemsForInsurer(agreedItems, n).length === n
}

/**
 * 선택한 보험사 전체에 대한 '일괄 동의' 항목 — 가장 많은 동의함 개수(8~12)까지 1..N 전체.
 * 예: KB+삼성 → [1..9] · 농협 포함 → [1..10] · 롯데·한화 포함 → [1..12].
 * 이 하나의 배열이면 각 보험사에서 agreedItemsForInsurer 로 매핑했을 때 동의함 전체가 채워진다.
 */
export function batchAgreedItemsForCheckCounts(checkCounts: readonly number[] | null | undefined): number[] {
  if (!Array.isArray(checkCounts) || checkCounts.length === 0) return []
  const max = Math.max(...checkCounts.map((n) => Math.floor(Number(n) || 0)))
  const capped = Math.min(Math.max(max, 0), REGISTRATION_CONSENT_MAX_ITEMS)
  return agreedItemsRange(capped)
}

/**
 * 저장된 동의 항목이 구 DB 제약(1~9 · 카디널리티 1~9 — max12 마이그레이션 전)으로도
 * 저장할 수 있는 범위인지. 10곳 이상 보험사가 낀 일괄 서명은 마이그레이션이 필요하다.
 */
export function fitsLegacyAgreedItems(agreedItems: readonly (number | string)[] | null | undefined): boolean {
  if (!Array.isArray(agreedItems)) return false
  const nums = agreedItems.map(Number)
  return (
    nums.length >= 1 &&
    nums.length <= 9 &&
    nums.every((n) => Number.isInteger(n) && n >= 1 && n <= 9)
  )
}

/** 동의서 법정대리인 서명을 받을 수 있는 관계 — DB 제약(20270102_registration_guardian_signature.sql)과 같다 */
export const GUARDIAN_RELATIONS = ['부', '모', '후견인'] as const
export type GuardianRelation = (typeof GUARDIAN_RELATIONS)[number]

/** 만 14세 미만 고객의 법정대리인(부모) 서명 */
export interface GuardianConsent {
  name: string
  relation: GuardianRelation
  signatureDataUrl: string
}

/** 만 14세 미만인지(한국 날짜) — 보험사 동의서에 법정대리인 서명이 필요한 나이. 주민번호를 알 수 없으면 false. */
export function isUnder14(rrn: string | null | undefined, now: Date = new Date()): boolean {
  const m = /^(\d{2})(\d{2})(\d{2})([1-8])\d{6}$/.exec(String(rrn ?? '').replace(/\D/g, ''))
  if (!m) return false
  const birth = Number(`${/[3478]/.test(m[4]) ? 20 : 19}${m[1]}${m[2]}${m[3]}`)
  const today = Number(new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, ''))
  return today - birth < 140_000
}

/** 이 고객의 동의서에 쓸 수 있는 서명이 있는지 — 없으면 이유. 만 14세 미만은 부모 서명, 그 밖에는 본인 서명만 쓴다. */
export function missingSignatureReason(consent: PreConsent, rrn: string | null | undefined): string | null {
  if (isUnder14(rrn)) {
    return consent.guardian ? null : '만 14세 미만 고객이라 부모 서명이 필요합니다. SJ 앱에서 [부모 서명 받기]를 눌러 주세요.'
  }
  return consent.signatureDataUrl ? null : '고객 본인 서명이 없습니다. 대표·총무가 [서명 지우고 다시 받기]를 눌러 주세요.'
}

export interface PreConsent {
  registrationId: string
  signerName: string
  agreedItems: number[]
  /** 본인 서명 — 부모 서명만 받은 만 14세 미만이면 빈 글자 */
  signatureDataUrl: string
  signedAt: string
  guardian?: GuardianConsent
}

const normName = (s: string | null | undefined): string => String(s ?? '').normalize('NFC').replace(/\s+/g, '')

/** 서명한 고객이 지금 등록할 고객과 같은지(띄어쓰기 차이는 무시) — 서명 뒤 고객 이름이 바뀐 경우를 거른다. */
export function isSameSigner(signerName: string | null | undefined, customerName: string | null | undefined): boolean {
  const a = normName(signerName)
  return a !== '' && a === normName(customerName)
}

/**
 * 서명한 날(한국시간)이 오늘인지. 보험사 동의서는 처리하는 날 발급되고 작성일에는 서명한 날을 적으므로,
 * 하루라도 지난 서명을 쓰면 발급일보다 앞선 작성일이 찍힌다 — 그때는 다시 서명받는다.
 */
export function isSignedToday(signedAt: string | null | undefined, now: Date = new Date()): boolean {
  const day = kstDayKey(String(signedAt ?? ''))
  return day !== '' && day === kstDayKey(now)
}

/** 안내용 서명일 'MM/DD'(한국시간). */
export function signedDayLabel(signedAt: string): string {
  return kstDayKey(signedAt).slice(5).replace('-', '/')
}

/**
 * [팩스 이미 보냄 · KB 고객등록만 진행] 버튼을 보여 줄지 — consent_faxed_at 이 비어 있는 '대기' KB 요청일 때.
 *  · 팩스 접수(consent_faxed_at)가 이미 있으면 [KB 승인됨 · 고객등록 진행] 버튼이 맡는다.
 *  · 고객등록 진행 요청·KB 부분 완료가 이미 있으면 버튼 대신 배지가 보인다.
 */
export interface ManualFaxRegisterVisibility {
  registrationStatus?: string | null
  /** 이 요청에 KB손해보험이 포함됐는지 */
  includesKb: boolean
  /** 관리자·총무(백오피스) 카드에서만 true */
  allowPostFaxRegister: boolean
  /** 서명·팩스 상태 조회가 끝났는지(undefined/null 이면 아직) */
  statusLoaded: boolean
  /** customer_registrations.consent_faxed_at (목록 행) */
  consentFaxedAt?: string | null
  /** registration_pre_consent_status.faxed_at (RPC) */
  faxedAt?: string | null
  registerRequestedAt?: string | null
  kbRegisteredAt?: string | null
}

export function showManualFaxRegisterButton(v: ManualFaxRegisterVisibility): boolean {
  return (
    v.allowPostFaxRegister &&
    v.includesKb &&
    v.registrationStatus === 'requested' &&
    v.statusLoaded &&
    !v.consentFaxedAt &&
    !v.faxedAt &&
    !v.registerRequestedAt &&
    !v.kbRegisteredAt
  )
}

export type PreConsentCheck = { ok: true; consent: PreConsent } | { ok: false; reason: string }

/**
 * DB 행 → 동의서에 넣어도 되는 서명인지 검사. 하나라도 어긋나면 쓰지 않는다.
 *
 * maxItems 는 저장된 동의 번호의 상한이다 — 기본은 손해보험 공통 상한 12.
 * 일괄 서명 1건을 11곳이 함께 쓰므로 보험사별 개수(8~12)가 아니라 공통 상한으로 검사하고,
 * 보험사별 매핑은 agreedItemsForInsurer() 로 따로 한다.
 */
export function checkPreConsentRow(
  row: Record<string, unknown>,
  customerName: string,
  maxItems: number = REGISTRATION_CONSENT_MAX_ITEMS
): PreConsentCheck {
  const agreed = Array.isArray(row.agreed_items) ? row.agreed_items.map(Number) : []
  const signature = String(row.signature_png ?? '')
  const signedAt = String(row.signed_at ?? '')
  if (!isSameSigner(String(row.signer_name ?? ''), customerName)) {
    return { ok: false, reason: '서명받은 뒤 고객 이름이 바뀌었습니다.' }
  }
  if (agreed.length === 0 || agreed.some((n) => !Number.isInteger(n) || n < 1 || n > maxItems)) {
    return { ok: false, reason: '동의 항목 기록이 올바르지 않습니다.' }
  }
  const isPng = (v: string): boolean => v.startsWith('data:image/png;base64,')
  const guardianName = String(row.guardian_name ?? '').trim()
  const guardianSignature = String(row.guardian_signature_png ?? '')
  const relation = GUARDIAN_RELATIONS.find((r) => r === row.guardian_relation)
  const guardian = guardianName && relation && isPng(guardianSignature) ? { name: guardianName, relation, signatureDataUrl: guardianSignature } : undefined
  if (!(isPng(signature) || (signature === '' && guardian)) || Number.isNaN(Date.parse(signedAt))) {
    return { ok: false, reason: '서명 기록이 올바르지 않습니다.' }
  }
  return {
    ok: true,
    consent: {
      registrationId: String(row.registration_id ?? ''),
      signerName: String(row.signer_name).trim(),
      agreedItems: [...new Set(agreed)].sort((a, b) => a - b),
      signatureDataUrl: signature,
      signedAt,
      ...(guardian ? { guardian } : {})
    }
  }
}
