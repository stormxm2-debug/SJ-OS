import { REGISTRATION_CONSENT_SLOTS, registrationConsentSlotsFor } from './registrationConsentDefaults'
import type { ClaimFormTemplateSlot } from './claimFormFill'

/**
 * 손해보험 고객등록 서명 — 직원 휴대폰의 SJ 앱에서 받은 고객 서명과 동의 항목.
 *
 * 동의 내용은 직원이 동의서 PDF 를 직접 보여주고, 앱에서는 서명만 받는다.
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

export interface PreConsent {
  registrationId: string
  signerName: string
  agreedItems: number[]
  signatureDataUrl: string
  signedAt: string
}

const normName = (s: string | null | undefined): string => String(s ?? '').normalize('NFC').replace(/\s+/g, '')

/** 서명한 고객이 지금 등록할 고객과 같은지(띄어쓰기 차이는 무시) — 서명 뒤 고객 이름이 바뀐 경우를 거른다. */
export function isSameSigner(signerName: string | null | undefined, customerName: string | null | undefined): boolean {
  const a = normName(signerName)
  return a !== '' && a === normName(customerName)
}

export type PreConsentCheck = { ok: true; consent: PreConsent } | { ok: false; reason: string }

/**
 * DB 행 → 동의서에 넣어도 되는 서명인지 검사. 하나라도 어긋나면 쓰지 않는다.
 * maxItems 는 그 보험사 동의서의 동의함 개수(기본 KB 9).
 */
export function checkPreConsentRow(
  row: Record<string, unknown>,
  customerName: string,
  maxItems: number = KB_CONSENT_ITEM_COUNT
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
  if (!signature.startsWith('data:image/png;base64,') || Number.isNaN(Date.parse(signedAt))) {
    return { ok: false, reason: '서명 기록이 올바르지 않습니다.' }
  }
  return {
    ok: true,
    consent: {
      registrationId: String(row.registration_id ?? ''),
      signerName: String(row.signer_name).trim(),
      agreedItems: [...new Set(agreed)].sort((a, b) => a - b),
      signatureDataUrl: signature,
      signedAt
    }
  }
}
