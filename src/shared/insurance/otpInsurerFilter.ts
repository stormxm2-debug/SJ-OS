import { normalizeInsurerName } from './insurerName'

/**
 * otp_codes 행 → 보험사별 필터.
 *
 * 앱의 SJ 인증번호 스트립(OtpLiveStrip)과 자동화 워커(sjClient)가 같은 규칙을 쓴다.
 *  - otp_codes 에서 보험사 문자열이 들어오는 컬럼은 `insurer`(otp-ingest 가 body.insurer 또는
 *    문자 원문에서 보험사명을 찾아 저장)이고, `sender` 는 발신 표시명(예: 'KB손해보험'·'문자')이다.
 *  - 두 값 중 하나라도 normalizeInsurerName 결과가 대상 보험사 키와 같으면 그 보험사 OTP로 본다.
 *    (예: 'KB손해보험' · 'KB손보' · 'KB' · '케이비손해보험' → 'kb손해')
 *  - 'KB라이프'·'KB생명'은 키가 'kb라이프'·'kb생명' 이라 절대 통과하지 않는다.
 *  - 보험사를 알 수 없는 행(다른 보험사·insurer null·sender '문자' 등)은 제외한다 —
 *    다른 보험사 번호로 폴백하지 않는다.
 */

export interface OtpInsurerFields {
  insurer?: string | null
  sender?: string | null
}

/** 이 otp_codes 행이 지정 보험사의 인증번호인가. */
export function otpMatchesInsurer(
  row: OtpInsurerFields | null | undefined,
  insurer: string | null | undefined
): boolean {
  const want = normalizeInsurerName(insurer)
  if (!want || !row) return false
  return [row.insurer, row.sender].some((v) => normalizeInsurerName(v) === want)
}

/**
 * 행 목록에서 지정 보험사 OTP만 남긴다.
 * insurer 가 비어 있으면 필터하지 않고 원본 순서 그대로 돌려준다(하위 호환).
 */
export function filterOtpsByInsurer<T extends OtpInsurerFields>(
  rows: readonly T[] | null | undefined,
  insurer: string | null | undefined
): T[] {
  const list = rows ?? []
  if (!String(insurer ?? '').trim()) return [...list]
  return list.filter((r) => otpMatchesInsurer(r, insurer))
}
