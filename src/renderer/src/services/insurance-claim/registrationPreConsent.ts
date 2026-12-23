import { REGISTRATION_CONSENT_SLOTS } from './registrationConsentDefaults'

/**
 * KB손해보험 고객등록 사전 동의 — 등록 요청 때 고객이 직접 남긴 항목별 동의·이름·서명.
 *
 * 앱(고객 화면·총무 패널)과 KB 워커가 같은 규칙을 쓰도록 순수 함수만 둔다.
 * 항목 번호(no)는 동의서의 동의함 순서(1쪽 위 → 3쪽 아래, 1~9)이며 REGISTRATION_CONSENT_SLOTS 의 체크 순서와 같다.
 */

export interface KbConsentItem {
  no: number
  title: string
  /** 고객에게 보여줄 동의 문구 — KB 공식 동의서 원문 그대로 */
  body: string
  required: boolean
}

/**
 * ⚠ KB 공식 동의서 원문이 아직 저장소에 없다. 고객에게 보여주지 않은 내용에 서명을 받을 수 없으므로,
 *   아래 두 값이 실제 동의서대로 채워지기 전에는 사전 동의 화면·조회가 전부 꺼져 있다(isKbPreConsentReady).
 *   문구가 바뀌면 버전도 바꾼다 — 예전 문구로 받은 서명은 쓰지 않는다.
 */
export const KB_CONSENT_FORM_VERSION = ''
export const KB_CONSENT_ITEMS: readonly KbConsentItem[] = []

export const KB_CONSENT_ITEM_COUNT = REGISTRATION_CONSENT_SLOTS.filter((s) => s.kind === 'check').length

/** 동의함 9곳의 문구가 모두 준비됐는지. */
export function isKbPreConsentReady(
  items: readonly KbConsentItem[] = KB_CONSENT_ITEMS,
  formVersion: string = KB_CONSENT_FORM_VERSION
): boolean {
  return (
    formVersion.trim() !== '' &&
    items.length === KB_CONSENT_ITEM_COUNT &&
    items.every((it, i) => it.no === i + 1 && it.title.trim() !== '' && it.body.trim() !== '')
  )
}

export interface PreConsent {
  registrationId: string
  signerName: string
  agreedItems: number[]
  signatureDataUrl: string
  signedAt: string
}

const normName = (s: string | null | undefined): string => String(s ?? '').normalize('NFC').replace(/\s+/g, '')

/** 서명자 이름이 등록할 고객 이름과 같은지(띄어쓰기 차이는 무시). */
export function isSameSigner(signerName: string | null | undefined, customerName: string | null | undefined): boolean {
  const a = normName(signerName)
  return a !== '' && a === normName(customerName)
}

/** 고객 화면 제출 전 검사 — 문제가 없으면 null, 있으면 고객에게 보여줄 안내. */
export function preConsentProblem(input: {
  items: readonly KbConsentItem[]
  agreedItems: readonly number[]
  signerName: string
  customerName: string
  signatureDataUrl: string | null
}): string | null {
  const missing = input.items.filter((it) => it.required && !input.agreedItems.includes(it.no)).map((it) => it.no)
  if (missing.length > 0) return `필수 항목 ${missing.join(', ')}번에 동의해야 등록할 수 있습니다.`
  if (input.agreedItems.length === 0) return '동의한 항목이 없습니다.'
  if (!input.signerName.trim()) return '이름을 입력해 주세요.'
  if (!isSameSigner(input.signerName, input.customerName)) return '입력한 이름이 등록할 고객 이름과 다릅니다.'
  if (!input.signatureDataUrl) return '서명을 해 주세요.'
  return null
}

export type PreConsentCheck = { ok: true; consent: PreConsent } | { ok: false; reason: string }

/** DB 행 → 동의서에 넣어도 되는 사전 동의인지 검사. 하나라도 어긋나면 쓰지 않는다. */
export function checkPreConsentRow(
  row: Record<string, unknown>,
  expected: { customerName: string; formVersion?: string }
): PreConsentCheck {
  const agreed = Array.isArray(row.agreed_items) ? row.agreed_items.map(Number) : []
  const signature = String(row.signature_png ?? '')
  const signedAt = String(row.signed_at ?? '')
  if (String(row.form_version ?? '') !== (expected.formVersion ?? KB_CONSENT_FORM_VERSION)) {
    return { ok: false, reason: '예전 동의 문구로 받은 서명입니다.' }
  }
  if (!isSameSigner(String(row.signer_name ?? ''), expected.customerName)) {
    return { ok: false, reason: '서명자 이름이 고객 이름과 다릅니다.' }
  }
  if (agreed.length === 0 || agreed.some((n) => !Number.isInteger(n) || n < 1 || n > KB_CONSENT_ITEM_COUNT)) {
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
