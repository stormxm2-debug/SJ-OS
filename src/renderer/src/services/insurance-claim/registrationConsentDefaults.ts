import { normalizeInsurerName } from '@shared/insurance/insurerName'
import type { ClaimFormTemplateSlot } from './claimFormFill'
import {
  REGISTRATION_CONSENT_KB_TARGET,
  REGISTRATION_FAX_DEFAULTS as SHARED_REGISTRATION_FAX_DEFAULTS,
  registrationConsentFaxDigitsForTarget,
  registrationConsentFaxForInsurer,
  registrationFaxDefaultForInsurer
} from '@shared/insurance/registrationConsentFax'
import { registrationInsurerDef } from '@shared/insurance/registrationInsurerRegistry'

/**
 * 손해보험 11곳 고객등록 동의서 — 공식 양식 실측 좌표와 FAX 기본값.
 *
 * 좌표 출처: 2026-12-24 손보 11곳 동의서 실측 `nonlife-11-summary.json`
 *  - 페이지 비율(0~1, 좌상단 원점) — pdfFill.ts FillItem 규약과 동일.
 *  - kind:'check' 는 (xf,yf)를 왼쪽 위로 sizePt 정사각형 V체크.
 *  - 작성일은 보험사마다 표기가 달라 슬롯 `format` 으로 적는다(2자리 연도 YY, 4자리 YYYY,
 *    단일 날짜칸 YYYY-MM-DD · YYYY/MM/DD · YYYY년 MM월 DD일).
 *  - KB손해보험(스캔 3쪽, 13슬롯)은 PR #499 실측 슬롯을 그대로 유지한다.
 *
 * ⚠ 이 파일에는 고객 이름·발급자·QR 같은 개인정보를 넣지 않는다.
 */

export const REGISTRATION_FAX_DEFAULTS = SHARED_REGISTRATION_FAX_DEFAULTS
export {
  REGISTRATION_CONSENT_KB_TARGET,
  registrationConsentFaxDigitsForTarget,
  registrationConsentFaxForInsurer,
  registrationFaxDefaultForInsurer
}

/** 13개 슬롯 — 순서는 실측 JSON과 동일(1쪽 → 2쪽 → 3쪽, 각 쪽 위→아래). KB손해보험 */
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

/** NH농협손해보험 (2쪽 · 동의함 10곳 · 4자리 연도) */
const NH_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.7439, yf: 0.2935, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.7439, yf: 0.3406, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.7439, yf: 0.4481, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.7439, yf: 0.6739, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.7439, yf: 0.7177, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.7439, yf: 0.8059, sizePt: 8.7 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.7439, yf: 0.4033, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.7439, yf: 0.5895, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.7439, yf: 0.6366, sizePt: 8.7 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.7439, yf: 0.7241, sizePt: 8.7 },
  { fieldKey: 'registrationYYYY', page: 1, kind: 'text', xf: 0.3681, yf: 0.7568, sizePt: 10, format: 'YYYY' },
  { fieldKey: 'registrationMM', page: 1, kind: 'text', xf: 0.4655, yf: 0.7568, sizePt: 10 },
  { fieldKey: 'registrationDD', page: 1, kind: 'text', xf: 0.5437, yf: 0.7568, sizePt: 10 },
  { fieldKey: 'signature', page: 1, kind: 'signature', xf: 0.119, yf: 0.817, widthF: 0.1254, heightF: 0.0236 }
]

/** DB손해보험 (2쪽 · 동의함 11곳 · 단일 날짜칸 YYYY-MM-DD) */
const DB_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9311, yf: 0.3045, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9304, yf: 0.3483, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9271, yf: 0.4776, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.931, yf: 0.6964, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9332, yf: 0.74, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9332, yf: 0.8455, sizePt: 9.1 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9344, yf: 0.3308, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9336, yf: 0.3993, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9235, yf: 0.5998, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.925, yf: 0.6409, sizePt: 9.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9256, yf: 0.7545, sizePt: 9.1 },
  { fieldKey: 'registrationDate', page: 1, kind: 'text', xf: 0.1117, yf: 0.8385, sizePt: 14, format: 'YYYY-MM-DD' },
  { fieldKey: 'signature', page: 1, kind: 'signature', xf: 0.4149, yf: 0.8158, widthF: 0.0838, heightF: 0.0485 }
]

/** 라이나손해보험 (2쪽 · 동의함 9곳 · 단일 날짜칸 YYYY년 MM월 DD일) */
const LINA_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8433, yf: 0.4327, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8433, yf: 0.4758, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8433, yf: 0.5732, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8433, yf: 0.8026, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8433, yf: 0.8476, sizePt: 7.4 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8433, yf: 0.1531, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8433, yf: 0.4362, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8433, yf: 0.4803, sizePt: 7.4 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8433, yf: 0.5994, sizePt: 7.4 },
  { fieldKey: 'registrationDate', page: 1, kind: 'text', xf: 0.603, yf: 0.6474, sizePt: 10, format: 'YYYY년 MM월 DD일' },
  { fieldKey: 'signature', page: 1, kind: 'signature', xf: 0.8114, yf: 0.6653, widthF: 0.1284, heightF: 0.0368 }
]

/** 롯데손해보험 (2쪽 · 동의함 12곳 · 좌우 2열 체크박스 · 단일 날짜칸 YYYY/MM/DD) */
const LOTTE_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.4529, yf: 0.3866, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9146, yf: 0.459, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.4529, yf: 0.4757, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9146, yf: 0.5517, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.4529, yf: 0.6823, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9146, yf: 0.6981, sizePt: 17.1 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.4261, yf: 0.1716, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9101, yf: 0.1716, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9086, yf: 0.2614, sizePt: 18.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.4261, yf: 0.2643, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.4261, yf: 0.4281, sizePt: 17.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9101, yf: 0.5529, sizePt: 17.1 },
  { fieldKey: 'registrationDate', page: 1, kind: 'text', xf: 0.7496, yf: 0.6319, sizePt: 9, format: 'YYYY/MM/DD' },
  { fieldKey: 'signature', page: 1, kind: 'signature', xf: 0.8336, yf: 0.5956, widthF: 0.1193, heightF: 0.0285 }
]

/** 메리츠화재 (3쪽 · 동의함 10곳 · 라벨 아래 흰칸 · '20' 고정 2자리 연도) */
const MERITZ_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9161, yf: 0.3716, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9161, yf: 0.4417, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.9161, yf: 0.5759, sizePt: 9.3 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9161, yf: 0.1317, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9161, yf: 0.1958, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9161, yf: 0.2885, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.9161, yf: 0.8432, sizePt: 9.3 },
  // 3쪽
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.9161, yf: 0.3443, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.9161, yf: 0.406, sizePt: 9.3 },
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.9161, yf: 0.526, sizePt: 9.3 },
  { fieldKey: 'registrationYYYY', page: 2, kind: 'text', xf: 0.2572, yf: 0.5984, sizePt: 10 },
  { fieldKey: 'registrationMM', page: 2, kind: 'text', xf: 0.3202, yf: 0.5984, sizePt: 10 },
  { fieldKey: 'registrationDD', page: 2, kind: 'text', xf: 0.383, yf: 0.5984, sizePt: 10 },
  { fieldKey: 'signature', page: 2, kind: 'signature', xf: 0.3444, yf: 0.5701, widthF: 0.1545, heightF: 0.0238 }
]

/** 삼성화재 (3쪽 · 동의함 9곳 · '동의자(인)' 한 칸 · '20' 고정 2자리 연도) */
const SAMSUNG_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8524, yf: 0.3849, sizePt: 14.1 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8525, yf: 0.457, sizePt: 14.0 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8524, yf: 0.5532, sizePt: 14.1 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8524, yf: 0.1068, sizePt: 14.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8524, yf: 0.1768, sizePt: 14.1 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8525, yf: 0.257, sizePt: 14.0 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8524, yf: 0.6947, sizePt: 14.1 },
  // 3쪽
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.8524, yf: 0.2765, sizePt: 14.1 },
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.8524, yf: 0.4233, sizePt: 14.1 },
  { fieldKey: 'registrationYYYY', page: 2, kind: 'text', xf: 0.7227, yf: 0.9071, sizePt: 9 },
  { fieldKey: 'registrationMM', page: 2, kind: 'text', xf: 0.7709, yf: 0.9071, sizePt: 9 },
  { fieldKey: 'registrationDD', page: 2, kind: 'text', xf: 0.8276, yf: 0.9071, sizePt: 9 },
  { fieldKey: 'signature', page: 2, kind: 'signature', xf: 0.2778, yf: 0.888, widthF: 0.1556, heightF: 0.0502 }
]

/** 하나손해보험 (3쪽 · 동의함 8곳 · 라벨 왼쪽 빈칸 · '20' 없음 4자리 연도) */
const HANA_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8346, yf: 0.2707, sizePt: 12.0 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8346, yf: 0.4468, sizePt: 12.0 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8346, yf: 0.7557, sizePt: 12.0 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8344, yf: 0.163, sizePt: 12.0 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8346, yf: 0.6381, sizePt: 12.0 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8358, yf: 0.77, sizePt: 12.0 },
  // 3쪽
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.8342, yf: 0.3278, sizePt: 12.0 },
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.8342, yf: 0.5062, sizePt: 12.0 },
  { fieldKey: 'registrationYYYY', page: 2, kind: 'text', xf: 0.2928, yf: 0.7369, sizePt: 10, format: 'YYYY' },
  { fieldKey: 'registrationMM', page: 2, kind: 'text', xf: 0.4317, yf: 0.7369, sizePt: 10 },
  { fieldKey: 'registrationDD', page: 2, kind: 'text', xf: 0.5604, yf: 0.7369, sizePt: 10 },
  { fieldKey: 'signature', page: 2, kind: 'signature', xf: 0.3761, yf: 0.7778, widthF: 0.1238, heightF: 0.0303 }
]

/** 한화손해보험 (2쪽 · 동의함 12곳 · '20' 고정 2자리 연도) */
const HANWHA_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8401, yf: 0.3208, sizePt: 14.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8401, yf: 0.3778, sizePt: 14.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.84, yf: 0.4823, sizePt: 14.9 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8401, yf: 0.7805, sizePt: 14.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8401, yf: 0.8375, sizePt: 14.8 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.84, yf: 0.1759, sizePt: 14.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.84, yf: 0.2222, sizePt: 14.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8401, yf: 0.2804, sizePt: 14.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8401, yf: 0.385, sizePt: 14.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.84, yf: 0.6427, sizePt: 14.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.84, yf: 0.7014, sizePt: 14.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8401, yf: 0.8339, sizePt: 14.8 },
  { fieldKey: 'registrationYYYY', page: 1, kind: 'text', xf: 0.1774, yf: 0.872, sizePt: 10 },
  { fieldKey: 'registrationMM', page: 1, kind: 'text', xf: 0.2365, yf: 0.872, sizePt: 10 },
  { fieldKey: 'registrationDD', page: 1, kind: 'text', xf: 0.2955, yf: 0.872, sizePt: 10 },
  { fieldKey: 'signature', page: 1, kind: 'signature', xf: 0.556, yf: 0.8623, widthF: 0.1228, heightF: 0.038 }
]

/** 현대해상 (2쪽 · 동의함 10곳 · 단일 날짜칸 YYYY년 MM월 DD일) */
const HYUNDAI_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8574, yf: 0.3053, sizePt: 11.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8573, yf: 0.3535, sizePt: 11.9 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8574, yf: 0.4747, sizePt: 11.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8574, yf: 0.7073, sizePt: 11.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8573, yf: 0.7539, sizePt: 11.9 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.8574, yf: 0.853, sizePt: 11.8 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8573, yf: 0.23, sizePt: 11.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8573, yf: 0.5145, sizePt: 11.9 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.8574, yf: 0.5691, sizePt: 11.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.856, yf: 0.7019, sizePt: 11.8 },
  { fieldKey: 'registrationDate', page: 1, kind: 'text', xf: 0.4237, yf: 0.8027, sizePt: 9.9, format: 'YYYY년 MM월 DD일' },
  { fieldKey: 'signature', page: 1, kind: 'signature', xf: 0.2775, yf: 0.8255, widthF: 0.0805, heightF: 0.0271 }
]

/** 흥국화재 (3쪽 · 동의함 11곳 · 큰 검정 박스 · '20' 없음 4자리 연도) */
const HEUNGKUK_NONLIFE_SLOTS: ClaimFormTemplateSlot[] = [
  // 1쪽
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.837, yf: 0.3299, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.837, yf: 0.4083, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.837, yf: 0.5033, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 0, kind: 'check', xf: 0.837, yf: 0.8454, sizePt: 19.8 },
  // 2쪽
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.837, yf: 0.1716, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.837, yf: 0.2643, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.837, yf: 0.5529, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.837, yf: 0.6265, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 1, kind: 'check', xf: 0.837, yf: 0.7951, sizePt: 19.8 },
  // 3쪽
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.837, yf: 0.628, sizePt: 19.8 },
  { fieldKey: 'consentCheck', page: 2, kind: 'check', xf: 0.837, yf: 0.7729, sizePt: 19.8 },
  { fieldKey: 'registrationYYYY', page: 2, kind: 'text', xf: 0.3965, yf: 0.8556, sizePt: 10, format: 'YYYY' },
  { fieldKey: 'registrationMM', page: 2, kind: 'text', xf: 0.4637, yf: 0.8556, sizePt: 10 },
  { fieldKey: 'registrationDD', page: 2, kind: 'text', xf: 0.5239, yf: 0.8556, sizePt: 10 },
  { fieldKey: 'signature', page: 2, kind: 'signature', xf: 0.8908, yf: 0.8361, widthF: 0.0672, heightF: 0.0261 }
]

/** 슬롯 테이블이 등록된 손해보험 11곳 — normalizeInsurerName 키 순서. */
export const REGISTRATION_CONSENT_INSURER_ENTRIES: readonly {
  key: string
  name: string
  slots: ClaimFormTemplateSlot[]
}[] = [
  { key: 'kb손해', name: 'KB손해보험', slots: REGISTRATION_CONSENT_SLOTS },
  { key: '농협손해', name: 'NH농협손해보험', slots: NH_NONLIFE_SLOTS },
  { key: 'db손해', name: 'DB손해보험', slots: DB_NONLIFE_SLOTS },
  { key: '라이나손해', name: '라이나손해보험', slots: LINA_NONLIFE_SLOTS },
  { key: '롯데손해', name: '롯데손해보험', slots: LOTTE_NONLIFE_SLOTS },
  { key: '메리츠손해', name: '메리츠화재', slots: MERITZ_NONLIFE_SLOTS },
  { key: '삼성손해', name: '삼성화재', slots: SAMSUNG_NONLIFE_SLOTS },
  { key: '하나손해', name: '하나손해보험', slots: HANA_NONLIFE_SLOTS },
  { key: '한화손해', name: '한화손해보험', slots: HANWHA_NONLIFE_SLOTS },
  { key: '현대손해', name: '현대해상', slots: HYUNDAI_NONLIFE_SLOTS },
  { key: '흥국손해', name: '흥국화재', slots: HEUNGKUK_NONLIFE_SLOTS }
]

/** 보험사별 슬롯 세트 — normalizeInsurerName 키 → 슬롯. */
export const REGISTRATION_CONSENT_SLOTS_BY_INSURER: Record<string, ClaimFormTemplateSlot[]> = Object.fromEntries(
  REGISTRATION_CONSENT_INSURER_ENTRIES.map((e) => [e.key, e.slots])
)

export interface RegistrationConsentInsurer {
  /** normalizeInsurerName 결과 — 예: '삼성손해' */
  key: string
  /** INSURER_CATALOG 표시명 — 예: '삼성화재' */
  name: string
  /** 파일명·로그용 ASCII 슬러그 — 예: 'samsung' */
  slug: string
  /** claim_fax_targets.insurer 고정 대상명 — 예: '삼성화재 고객등록동의서' */
  target: string
  /** 동의서 쪽수 */
  pages: number
  /** 동의함 체크 개수 */
  checkCount: number
  /** 실측 슬롯 세트 */
  slots: ClaimFormTemplateSlot[]
  /** 확인된 공식 접수 FAX (미확인은 '') */
  fax: string
  /** 공식 접수 FAX 확인 여부 */
  faxConfirmed: boolean
  faxMemo: string
}

function buildRegistrationConsentInsurer(entry: {
  key: string
  name: string
  slots: ClaimFormTemplateSlot[]
}): RegistrationConsentInsurer {
  const def = registrationInsurerDef(entry.name)
  const faxDef = registrationFaxDefaultForInsurer(entry.name)
  const faxConfirmed = faxDef?.confirmed === true && !!faxDef.fax
  return {
    key: def?.key ?? entry.key,
    name: def?.name ?? entry.name,
    slug: def?.slug ?? '',
    target: def?.target ?? `${entry.name} 고객등록동의서`,
    pages: Math.max(...entry.slots.map((s) => s.page)) + 1,
    checkCount: entry.slots.filter((s) => s.kind === 'check').length,
    slots: entry.slots,
    fax: faxConfirmed ? (faxDef?.fax ?? '') : '',
    faxConfirmed,
    faxMemo: faxDef?.memo ?? ''
  }
}

export const REGISTRATION_CONSENT_INSURERS: readonly RegistrationConsentInsurer[] =
  REGISTRATION_CONSENT_INSURER_ENTRIES.map(buildRegistrationConsentInsurer)

const INSURER_BY_KEY = new Map<string, RegistrationConsentInsurer>(
  REGISTRATION_CONSENT_INSURERS.map((i) => [i.key, i])
)

/** 보험사명·정규화 키·고정 대상명 어느 것이든 받아 슬롯이 등록된 보험사 정보를 찾는다. */
export function registrationConsentInsurerFor(input: string | null | undefined): RegistrationConsentInsurer | undefined {
  const raw = String(input ?? '').trim()
  if (!raw) return undefined
  const def = registrationInsurerDef(raw)
  const key = def?.key ?? normalizeInsurerName(raw)
  return key ? INSURER_BY_KEY.get(key) : undefined
}

/** 슬롯 세트 (없으면 undefined). KB손해보험은 기존 13슬롯 그대로. */
export function registrationConsentSlotsFor(insurer: string | null | undefined): ClaimFormTemplateSlot[] | undefined {
  return registrationConsentInsurerFor(insurer)?.slots
}

/**
 * 만 14세 미만 동의서의 법정대리인(부모) 칸 — 본인 서명 칸에는 '법정대리인란에 서명'이 인쇄되어 나온다.
 * 자리를 실제 동의서에서 잰 보험사만 둔다.
 */
const GUARDIAN_SLOTS_BY_INSURER: Record<string, ClaimFormTemplateSlot[]> = {
  // 3쪽 '법정대리인(친권자)1' 칸 — 2027-01-02 실제 동의서에서 쟀다. 점선 아래 안내문은 가리지 않는다.
  kb손해: [
    { fieldKey: 'guardianName', page: 2, kind: 'text', xf: 0.478, yf: 0.693, sizePt: 10, maxWidthF: 0.16 },
    { fieldKey: 'signature', page: 2, kind: 'signature', xf: 0.495, yf: 0.707, widthF: 0.18, heightF: 0.038 }
  ]
}

/** 이 고객의 동의서에 쓸 슬롯 — 만 14세 미만이면 본인 서명 칸을 빼고 법정대리인 칸을 쓴다(잰 곳이 없으면 서명 칸 없음). */
export function consentSlotsForCustomer(
  insurer: { key: string; slots: ClaimFormTemplateSlot[] },
  under14: boolean
): ClaimFormTemplateSlot[] {
  if (!under14) return insurer.slots
  return [...insurer.slots.filter((s) => s.kind !== 'signature'), ...(GUARDIAN_SLOTS_BY_INSURER[insurer.key] ?? [])]
}

/** 고객등록 보험사 목록에 슬롯이 등록된 손해보험사가 있는지 — 요청 순서 유지, 중복 제거. */
export function registrationConsentInsurersFor(
  insurers: readonly string[] | null | undefined
): RegistrationConsentInsurer[] {
  if (!Array.isArray(insurers)) return []
  const out: RegistrationConsentInsurer[] = []
  const seen = new Set<string>()
  for (const name of insurers) {
    const spec = registrationConsentInsurerFor(name)
    if (!spec || seen.has(spec.key)) continue
    seen.add(spec.key)
    out.push(spec)
  }
  return out
}

/** 고객등록 보험사 목록에 슬롯이 등록된 손해보험사가 하나라도 있는지. */
export function hasRegistrationConsentInsurer(insurers: readonly string[] | null | undefined): boolean {
  return registrationConsentInsurersFor(insurers).length > 0
}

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
  return registrationFaxDefaultForInsurer(insurer)
}

/**
 * 이 고객에게 본인 서명을 받을 보험사. 성인은 모두, 미성년은 본인 서명만으로 등록되는 것이 확인된 KB손해보험만.
 * (다른 보험사는 미성년 방식이 확인되면 여기에 더한다.)
 */
export function selfSignInsurers(specs: RegistrationConsentInsurer[], isMinor: boolean): RegistrationConsentInsurer[] {
  return isMinor ? specs.filter((s) => s.key === 'kb손해') : specs
}
