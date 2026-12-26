import { normalizeInsurerName } from './insurerName.ts'
import { REGISTRATION_CONSENT_TARGET_SUFFIX } from './registrationInsurerRegistry.ts'

/**
 * 보험사 고객등록 동의서 접수 FAX — 클라이언트와 send-claim-fax 엣지 함수가 공유한다.
 *
 * - 고객등록 동의서는 보험금 청구서와 접수 번호가 다르다. 특히 KB손해보험은
 *   청구 대표 FAX(0505-136-6500)가 아니라 공식 동의서 하단에 인쇄된
 *   고객등록 접수 번호(0505-136-4943)로 보내야 한다.
 * - 엣지 함수는 클라이언트가 보낸 임의 번호를 신뢰하지 않는다. 아래의 고정
 *   대상 이름일 때만 이 파일의 공식 번호를 사용한다.
 * - **공식 동의서 인쇄값으로 확인된 8곳만** 화이트리스트에 들어간다(KB + 손보 7곳).
 *   메리츠화재·한화손해보험·현대해상 3곳은 공식 접수 FAX를 확인하지 못해
 *   `confirmed: false`·`fax: ''` — 자동 채움은 되지만 팩스 발송 대상에서는 빠진다.
 * - 문서에 인쇄된 고객 이름·발급자·QR 내용은 여기에 남기지 않는다.
 */

export interface RegistrationFaxDefault {
  insurer: string
  /** 하이픈 포함 표시용 FAX — 미확인 보험사는 '' */
  fax: string
  /** 공식 동의서에 인쇄된 발급자 (기록하지 않는 보험사는 '') */
  issuer: string
  /** 화면 참고 메모 */
  memo: string
  /** 번호를 확인한 공식 자료 */
  source: string
  /** 확인일 YYYY-MM-DD */
  verifiedAt: string
  /** 공식 접수 FAX 확인 완료 여부 — false 면 화이트리스트·발송 대상에서 빠진다 */
  confirmed: boolean
}

/** send-claim-fax의 claim_fax_targets.insurer에 기록하는 고정 대상 이름. */
export const REGISTRATION_CONSENT_KB_TARGET = 'KB손해보험 고객등록동의서'

/** 고객등록 동의서 공식 FAX 기본값 (보험사명으로 조회). */
export const REGISTRATION_FAX_DEFAULTS: Record<string, RegistrationFaxDefault> = {
  KB손해보험: {
    insurer: 'KB손해보험',
    fax: '0505-136-4943',
    issuer: '김세종(4611801)',
    memo: 'KB손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(3쪽) 하단 인쇄값(0505-136-4943)',
    source: 'KB손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(3쪽) 하단 인쇄값',
    verifiedAt: '2026-12-23',
    confirmed: true
  },
  NH농협손해보험: {
    insurer: 'NH농협손해보험',
    fax: '0505-060-5531',
    issuer: '',
    memo: 'NH농협손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(2쪽) 하단 인쇄값 — 가입설계전용팩스',
    source: 'NH농협손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(2쪽) 하단 인쇄값',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  DB손해보험: {
    insurer: 'DB손해보험',
    fax: '0505-181-6424',
    issuer: '',
    memo: 'DB손해보험 [필수] 고객정보관리및가입설계를위한 상세 동의서(2쪽) 하단 인쇄값 — 동의서 전용 FAX',
    source: 'DB손해보험 [필수] 고객정보관리및가입설계를위한 상세 동의서(2쪽) 하단 인쇄값',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  라이나손해보험: {
    insurer: '라이나손해보험',
    fax: '02-6742-5696',
    issuer: '',
    memo: '라이나손해보험 상세 동의서(2쪽) 하단 접수 팩스 3개(02-6742-5696 / 5697 / 5698) 중 대표번호 1번 사용',
    source: '라이나손해보험 고객정보관리 및 가입설계를 위한 상세 동의서(필수)(2쪽) 하단 접수 팩스번호',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  롯데손해보험: {
    insurer: '롯데손해보험',
    fax: '0507-333-0507',
    issuer: '',
    memo: '롯데손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(2쪽) 하단 인쇄값 — 전용팩스',
    source: '롯데손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(2쪽) 하단 인쇄값',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  삼성화재: {
    insurer: '삼성화재',
    fax: '0505-166-1025',
    issuer: '',
    memo: '삼성화재 [필수] 고객정보관리 및 가입설계를 위한 상세동의서(3쪽) 전 페이지 하단 인쇄값 — 자동반영 FAX번호',
    source: '삼성화재 [필수] 고객정보관리 및 가입설계를 위한 상세동의서(3쪽) 하단 인쇄값',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  하나손해보험: {
    insurer: '하나손해보험',
    fax: '02-6355-2500',
    issuer: '',
    memo: '하나손해보험 [필수] 고객정보관리및가입설계를위한상세동의서(3쪽) 전 페이지 하단 인쇄값 — 동의서전용FAX',
    source: '하나손해보험 [필수] 고객정보관리및가입설계를위한상세동의서(3쪽) 하단 인쇄값',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  흥국화재: {
    insurer: '흥국화재',
    fax: '0508-130-5915',
    issuer: '',
    memo: '흥국화재 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(3쪽) 제목 옆 [FAX] 인쇄값',
    source: '흥국화재 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(3쪽) 제목 옆 [FAX] 인쇄값',
    verifiedAt: '2026-12-24',
    confirmed: true
  },
  메리츠화재: {
    insurer: '메리츠화재',
    fax: '',
    issuer: '',
    memo: 'FAX 미확인 — 메리츠화재 상세 동의서(3쪽)에 FAX 번호 미기재(고객콜센터 1566-7711만 인쇄). 공식 접수처 확인 필요',
    source: '메리츠화재 [필수] 고객정보관리 및 가입설계를 위한 개인(신용)정보 처리 상세 동의서(3쪽)',
    verifiedAt: '2026-12-24',
    confirmed: false
  },
  한화손해보험: {
    insurer: '한화손해보험',
    fax: '',
    issuer: '',
    memo: 'FAX 미확인 — 한화손해보험 상세 동의서(2쪽) 인쇄값은 "동의수령자(지점)" 줄의 지점 FAX로 보임. 공식 접수처 확인 필요',
    source: '한화손해보험 고객정보 관리 및 가입설계를 위한 상세 동의서 [회사용] [필수](2쪽)',
    verifiedAt: '2026-12-24',
    confirmed: false
  },
  현대해상: {
    insurer: '현대해상',
    fax: '',
    issuer: '',
    memo: 'FAX 미확인 — 현대해상 상세 동의서(2쪽) 인쇄값은 "수신 FAX (지점)" 표기. 지점별 번호 상이 가능, 공식 접수처 확인 필요',
    source: '현대해상 [필수] 고객정보 관리 및 가입설계를 위한 개인(신용)정보 처리 상세 동의서(2쪽)',
    verifiedAt: '2026-12-24',
    confirmed: false
  }
}

function digitsOf(fax: string): string {
  return String(fax ?? '').replace(/\D/g, '')
}

/** 보험사명(표기 차이 흡수)으로 고객등록 동의서 FAX 기본값 찾기. */
export function registrationFaxDefaultForInsurer(
  insurer: string | null | undefined
): RegistrationFaxDefault | undefined {
  const raw = String(insurer ?? '').trim()
  if (!raw) return undefined
  const direct = REGISTRATION_FAX_DEFAULTS[raw]
  if (direct) return direct
  const key = normalizeInsurerName(raw)
  if (!key) return undefined
  for (const def of Object.values(REGISTRATION_FAX_DEFAULTS)) {
    if (normalizeInsurerName(def.insurer) === key) return def
  }
  return undefined
}

/** 확인된 공식 접수 FAX(하이픈 포함) — 미확인 보험사는 ''. */
export function registrationConsentFaxForInsurer(insurer: string | null | undefined): string {
  const def = registrationFaxDefaultForInsurer(insurer)
  return def && def.confirmed && def.fax ? def.fax : ''
}

/**
 * 서버가 목적지 FAX를 정할 때 쓰는 화이트리스트.
 * 고객등록 동의서 전용 대상이면 공식 확인 번호(숫자만)를, 아니면 ''를 돌려준다.
 * 공식 번호를 확인하지 못한 보험사(`confirmed: false`)는 화이트리스트에 없다.
 */
export function registrationConsentFaxDigitsForTarget(target: string | null | undefined): string {
  const t = String(target ?? '').trim()
  if (!t.endsWith(REGISTRATION_CONSENT_TARGET_SUFFIX)) return ''
  const insurer = t.slice(0, -REGISTRATION_CONSENT_TARGET_SUFFIX.length).trim()
  const def = REGISTRATION_FAX_DEFAULTS[insurer]
  if (!def || def.confirmed !== true || !def.fax) return ''
  return digitsOf(def.fax)
}
