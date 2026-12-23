/**
 * 보험사 고객등록 동의서 접수 FAX — 클라이언트와 send-claim-fax 엣지 함수가 공유한다.
 *
 * - 고객등록 동의서는 보험금 청구서와 접수 번호가 다르다. 특히 KB손해보험은
 *   청구 대표 FAX(0505-136-6500)가 아니라 공식 동의서 하단에 인쇄된
 *   고객등록 접수 번호(0505-136-4943)로 보내야 한다.
 * - 엣지 함수는 클라이언트가 보낸 임의 번호를 신뢰하지 않는다. 아래의 고정
 *   대상 이름일 때만 이 파일의 공식 번호를 사용한다.
 */

export interface RegistrationFaxDefault {
  insurer: string
  /** 하이픈 포함 표시용 FAX */
  fax: string
  /** 공식 동의서에 인쇄된 발급자 */
  issuer: string
  /** 화면 참고 메모 */
  memo: string
  /** 번호를 확인한 공식 자료 */
  source: string
  /** 확인일 YYYY-MM-DD */
  verifiedAt: string
}

/** send-claim-fax의 claim_fax_targets.insurer에 기록하는 고정 대상 이름. */
export const REGISTRATION_CONSENT_KB_TARGET = 'KB손해보험 고객등록동의서'

/** 고객등록 동의서 공식 FAX 기본값 (보험사명으로 조회). */
export const REGISTRATION_FAX_DEFAULTS: Record<string, RegistrationFaxDefault> = {
  KB손해보험: {
    insurer: 'KB손해보험',
    fax: '0505-136-4943',
    issuer: '김세종(4611801)',
    memo:
      'KB손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(3쪽) 하단 인쇄값 · 원플러스사업단 시트 0505-045-2387 참고 · 총무 02-6916-5077',
    source: 'KB손해보험 [필수] 고객정보 관리 및 가입설계를 위한 상세 동의서(3쪽) 하단 인쇄값',
    verifiedAt: '2026-12-23'
  }
}

function digitsOf(fax: string): string {
  return String(fax ?? '').replace(/\D/g, '')
}

/**
 * 서버가 목적지 FAX를 정할 때 쓰는 화이트리스트.
 * 고객등록 동의서 전용 대상이면 공식 번호(숫자만)를, 아니면 ''를 돌려준다.
 */
export function registrationConsentFaxDigitsForTarget(target: string | null | undefined): string {
  if (String(target ?? '').trim() !== REGISTRATION_CONSENT_KB_TARGET) return ''
  return digitsOf(REGISTRATION_FAX_DEFAULTS.KB손해보험.fax)
}
