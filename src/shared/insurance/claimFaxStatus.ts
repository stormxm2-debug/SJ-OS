/**
 * 자동청구 팩스(send-claim-fax · claim_fax_targets) 상태 문구와 안전 규칙 — 화면(앱)과 엣지 함수가 함께 쓴다.
 *
 * 상태를 섞어 말하지 않는다(2026-12-26 5팀 판정 2순위 — 팩스 안전):
 *  - 발송(sent)   : 솔라피에 팩스 발송을 "요청"해 접수된 상태. 실제 도착(수신)·보험사 접수와 다르다.
 *  - 수신 확인    : 총무가 팩스가 실제로 도착했는지 확인하고 체크한 상태(receipt_confirmed_at).
 *  - 보험사 접수  : 보험사가 접수했다는 확인. 자동으로 알 수 없어 보험사 안내·조회로만 확인한다.
 *  - 결과불명     : 응답 시간 초과·네트워크 오류·솔라피 5xx 등으로 발송 여부를 확인하지 못한 상태.
 *                   다시 보내면 이중 접수가 될 수 있어 "총무 수신 여부 확인 완료" 체크 전에는
 *                   재발송과 PDF 대체 발송을 막는다.
 *
 * ⚠ 이 파일에는 팩스번호·고객 이름 같은 운영 데이터를 넣지 않는다 — 문구와 판별 규칙만 둔다.
 */

export type ClaimFaxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'unknown'

/**
 * DB status CHECK 제약에 'unknown' 이 아직 없을 때(마이그레이션 전 호환) status='failed' 로 저장하면서
 * error 문구 앞에 붙이는 표식. 이 표식이 있으면 화면·서버 모두 '결과불명'으로 읽는다.
 */
export const RESULT_UNKNOWN_PREFIX = '[결과불명] '

/** 대상 1건의 상태 칩 문구. */
export const CLAIM_FAX_STATUS_LABEL: Record<ClaimFaxStatus, string> = {
  queued: '발송 대기',
  sending: '발송 중',
  sent: '발송 요청 완료',
  failed: '발송 실패',
  unknown: '결과불명 — 수신 확인 필요'
}

/** 네 단계를 구분해 부르는 이름 — 발송 ≠ 수신 확인 ≠ 보험사 접수, 그리고 결과불명. */
export const CLAIM_FAX_STAGE_LABEL = {
  sent: '발송',
  receipt: '수신 확인',
  insurer: '보험사 접수',
  unknown: '결과불명'
} as const

/** 단계별 뜻풀이(화면 안내용). */
export const CLAIM_FAX_STAGE_NOTE = {
  sent: '솔라피에 팩스 발송을 요청해 접수된 상태입니다. 실제 수신·보험사 접수와 다릅니다.',
  receipt: '총무가 팩스를 실제로 받았는지 확인하고 체크한 상태입니다.',
  insurer: '보험사가 접수했다는 것은 자동으로 확인되지 않습니다 — 보험사 안내·조회로 확인해 주세요.',
  unknown:
    '발송 결과를 확인하지 못한 상태입니다. 다시 보내면 이중 접수가 될 수 있어 총무 수신 여부 확인 완료 체크 전에는 재발송·PDF 대체 발송을 할 수 없습니다.'
} as const

/** 결과불명을 풀어 주는 체크박스 문구. */
export const CLAIM_FAX_RECEIPT_CHECKBOX_LABEL = '총무 수신 여부 확인 완료'

export const CLAIM_FAX_UNKNOWN_BLOCK_MESSAGE =
  '결과불명 — 팩스가 실제로 나갔는지 확인하지 못했습니다. 총무 수신 여부 확인 완료를 체크하기 전에는 다시 보내거나 PDF로 대체 발송할 수 없습니다.'

export const CLAIM_FAX_CONFIRM_REQUIRED_MESSAGE = '발송 전에 받는 팩스번호 끝 4자리를 다시 확인해 주세요.'
export const CLAIM_FAX_CONFIRM_MISMATCH_MESSAGE = '확인한 팩스번호 끝 4자리가 발송 대상 번호와 다릅니다. 번호를 다시 확인해 주세요.'

/** 클라이언트가 발송 응답을 받지 못했을 때(네트워크·시간초과) 보여 줄 문구. */
export const CLAIM_FAX_UNKNOWN_ERROR = '발송 결과를 확인하지 못했습니다(결과불명). 총무가 팩스 수신 여부를 확인하기 전에는 다시 보내지 마세요.'

export function digitsOnly(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '')
}

/**
 * DB 행의 status·error → 실제 상태.
 * 마이그레이션 전에는 결과불명이 failed + '[결과불명] …' 로 저장되므로 그것도 unknown 으로 읽는다.
 */
export function effectiveClaimFaxStatus(status: string | null | undefined, error?: string | null): ClaimFaxStatus {
  const s = String(status ?? '')
  if (s === 'unknown') return 'unknown'
  if (s === 'failed' && String(error ?? '').startsWith(RESULT_UNKNOWN_PREFIX)) return 'unknown'
  if (s === 'queued' || s === 'sending' || s === 'sent' || s === 'failed') return s
  return 'queued'
}

/**
 * 이 대상이 '결과불명' 이고 총무 수신 확인이 아직 없어 재발송·PDF 대체 발송을 막아야 하는지.
 */
export function blocksResendUntilReceiptCheck(target: {
  status?: string | null
  error?: string | null
  receiptConfirmedAt?: string | null
}): boolean {
  return effectiveClaimFaxStatus(target.status, target.error) === 'unknown' && !target.receiptConfirmedAt
}

/** 받는 팩스번호 끝 4자리 — 화면 재확인 입력과 서버 확인에 같은 규칙. */
export function faxLast4(fax: string | null | undefined): string {
  return digitsOnly(fax).slice(-4)
}

/** 화면에서 입력한 끝 4자리가 발송 대상 번호(fax)와 맞는지. 4자리가 아니면 항상 false. */
export function faxConfirmLast4Matches(input: unknown, fax: string | null | undefined): boolean {
  const d = digitsOnly(input)
  return d.length === 4 && d === faxLast4(fax)
}

/** 상태 칩에 함께 보여 줄 보조 문구 — '수신 확인' 여부와 '보험사 접수'는 별도임을 분명히 한다. */
export function claimFaxTargetDetail(target: {
  status?: string | null
  error?: string | null
  receiptConfirmedAt?: string | null
}): string {
  const status = effectiveClaimFaxStatus(target.status, target.error)
  if (status === 'unknown') {
    return target.receiptConfirmedAt ? '총무 수신 확인 완료 — 다시 보낼 수 있습니다' : '총무 수신 확인 전 재발송 금지'
  }
  if (status === 'sent') {
    return target.receiptConfirmedAt
      ? `${CLAIM_FAX_STAGE_LABEL.receipt} 완료 · ${CLAIM_FAX_STAGE_LABEL.insurer}는 보험사 확인`
      : `${CLAIM_FAX_STAGE_LABEL.receipt} 전 · ${CLAIM_FAX_STAGE_LABEL.insurer} 미확인`
  }
  if (status === 'failed') return '발송되지 않음 — 다시 보낼 수 있습니다'
  if (status === 'sending') return '발송 중 — 결과를 확인해 주세요'
  return '발송 대기'
}
