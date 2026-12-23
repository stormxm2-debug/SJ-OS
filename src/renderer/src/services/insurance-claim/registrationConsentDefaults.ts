import { normalizeInsurerName } from '@shared/insurance/insurerName'
import type { ClaimFormTemplateSlot } from './claimFormFill'
import {
  REGISTRATION_CONSENT_KB_TARGET,
  REGISTRATION_FAX_DEFAULTS as SHARED_REGISTRATION_FAX_DEFAULTS,
  registrationConsentFaxDigitsForTarget
} from '@shared/insurance/registrationConsentFax'

/**
 * KB손해보험 고객등록 3쪽 동의서 — 공식 양식 기본 좌표와 FAX 기본값.
 *
 * 좌표 출처: 2026-12-23 실측 `kb-consent-slots.json`
 *  - 페이지 비율(0~1, 좌상단 원점) — pdfFill.ts FillItem 규약과 동일.
 *  - kind:'check' 는 (xf,yf)를 왼쪽 위로 sizePt 정사각형 V체크
 *  - 1쪽 동의함 3 · 2쪽 동의함 4 · 3쪽 동의함 2 (총 9곳)
 *  - 3쪽 작성일 YY/MM/DD 3칸 + 서명(인) 1칸
 */

export const REGISTRATION_FAX_DEFAULTS = SHARED_REGISTRATION_FAX_DEFAULTS
export {
  REGISTRATION_CONSENT_KB_TARGET,
  registrationConsentFaxDigitsForTarget
}

/** 13개 슬롯 — 순서는 실측 JSON과 동일(1쪽 → 2쪽 → 3쪽, 각 쪽 위→아래). */
export const REGISTRATION_CONSENT_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽 — 동의함 3곳
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8498, yf: 0.3542, sizePt: 20 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8498, yf: 0.4243, sizePt: 20 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8492, yf: 0.5658, sizePt: 20 },
  // 2쪽 — 동의함 4곳
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8492, yf: 0.2293, sizePt: 20 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8492, yf: 0.3012, sizePt: 20 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8444, yf: 0.433, sizePt: 20 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8184, yf: 0.8402, sizePt: 20 },
  // 3쪽 — 동의함 2곳
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.8456, yf: 0.4173, sizePt: 20 },
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.8456, yf: 0.5382, sizePt: 20 },
  // 3쪽 — 작성일 (이미 인쇄된 '20  년  월  일'의 빈칸)
  { fieldKey: 'registrationYYYY', page: 2, kind: 'text', xf: 0.407, yf: 0.5938, sizePt: 10 },
  { fieldKey: 'registrationMM', page: 2, kind: 'text', xf: 0.4843, yf: 0.5938, sizePt: 10 },
  { fieldKey: 'registrationDD', page: 2, kind: 'text', xf: 0.577, yf: 0.5938, sizePt: 10 },
  // 3쪽 — 서명(인)
  { fieldKey: 'signature', page: 2, kind: 'signature', xf: 0.3006, yf: 0.6933, widthF: 0.1623, heightF: 0.0852 }
]

/**
 * 고객등록 보험사 목록에 KB손해보험이 포함됐는지.
 * KB라이프(생명보험)는 다른 회사이므로 반드시 제외한다.
 */
export function isKbNonlifeRegistration(insurers: readonly string[] | null | undefined): boolean {
  if (!Array.isArray(insurers)) return false
  return insurers.some((i) => normalizeInsurerName(i) === 'kb손해')
}

/** 보험사명(표기 차이 흡수)으로 고객등록 동의서 FAX 기본값 찾기. */
export function registrationFaxDefaultFor(
  insurer: string | null | undefined
): (typeof REGISTRATION_FAX_DEFAULTS)[string] | undefined {
  if (normalizeInsurerName(insurer) === 'kb손해') return REGISTRATION_FAX_DEFAULTS.KB손해보험
  return undefined
}
