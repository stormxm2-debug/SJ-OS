/**
 * 고객등록 동의서 팩스 실패 안내 — 워커가 요청 메모(customer_registrations.note)에 남기는 문구를 만들고,
 * SJ 앱 화면이 그 메모에서 "팩스가 아직 안 나갔다 · 발송 확인 필요" 상태를 읽어 재시도 안내를 보여 준다.
 *
 *  · not_sent    — 발송되지 않은 것이 확실한 실패(사람 확인 대기 10분 초과 · 로그인 실패 · 첨부 실패 등).
 *                  저장된 고객 서명이 그대로 남아 있으므로 PC 워커를 다시 실행하면 다시 보낼 수 있다.
 *  · unconfirmed — [팩스보내기]는 눌렀지만 완료를 확인하지 못함. 이미 나갔을 수 있어
 *                  엔팩스 발송결과를 먼저 확인한 뒤에만 다시 보내야 한다(중복 발송 금지).
 *
 * ⚠ 이 파일에는 고객 이름·팩스번호 같은 값을 넣지 않는다 — 문구와 판별 규칙만 둔다.
 */

export type RegistrationFaxFailureKind = 'not_sent' | 'unconfirmed'

export interface RegistrationFaxFailure {
  kind: RegistrationFaxFailureKind
  /** 메모에서 상태 문구를 뺀 상세 설명 */
  detail: string
}

const AUTOMATION_TAG_RE = /\[[^\]]*자동화\]/
// 예: "동의서 팩스 발송 실패(엔팩스) — …", "동의서 팩스 발송 확인 필요(엔팩스) — …", "동의서 팩스 미발송(엔팩스) — …"
const FAILURE_MARKER_RE =
  /동의서\s*팩스\s*(발송\s*확인\s*필요|발송\s*실패|미발송)\s*(?:\([^)]*\))?\s*(?:[—–-]\s*)?/

export interface RegistrationFaxFailureNoteInput {
  /** '[KB자동화]' 안쪽 태그 — 보험사 표시용 이름 뒤에 '자동화'가 붙는다 */
  tag: string
  /** 상태 문구 앞에 붙는 말 — 예: 'KB손해보험 고객등록은 완료됐지만 ' */
  prefix?: string
  /** 발송 도구 표시명 — '엔팩스' · '솔라피' */
  senderLabel: string
  /** 표시용 공식 접수 FAX (모르면 생략) */
  fax?: string
  /** 실패 상세 (워커가 이미 민감값을 가린 문구) */
  detail: string
  /** [팩스보내기]까지 눌렀는지 — 완료를 확인하지 못한 경우 true */
  unconfirmed?: boolean
}

/** 워커가 요청 메모에 남길 팩스 실패 문구. */
export function buildRegistrationFaxFailureNote(input: RegistrationFaxFailureNoteInput): string {
  const tag = String(input.tag ?? '').trim() || 'KB자동화'
  const prefix = String(input.prefix ?? '')
  const sender = String(input.senderLabel ?? '').trim() || '엔팩스'
  const detail = String(input.detail ?? '').trim()
  const fax = String(input.fax ?? '').trim()
  const body = input.unconfirmed
    ? `동의서 팩스 발송 확인 필요(${sender}) — ${sender} 발송결과를 먼저 확인해 주세요(이미 나갔을 수 있음): ${detail}`
    : `동의서 팩스 미발송(${sender}) — PC 워커를 다시 실행하거나 직접 팩스${fax ? `(${fax})` : ''}로 보내주세요: ${detail}`
  return `[${tag}] ${prefix}${body}`
}

/**
 * 요청 메모에서 고객등록 동의서 팩스 실패 상태를 읽는다. 해당하지 않으면 null.
 * 워커가 남긴 메모([…자동화] … 동의서 팩스 …)만 본다 — 총무가 직접 쓴 일반 메모는 걸러진다.
 */
export function parseRegistrationFaxFailureNote(note: string | null | undefined): RegistrationFaxFailure | null {
  const raw = String(note ?? '').replace(/\s+/g, ' ').trim()
  if (!raw || !AUTOMATION_TAG_RE.test(raw)) return null
  const m = FAILURE_MARKER_RE.exec(raw)
  if (!m) return null
  const kind: RegistrationFaxFailureKind = /발송\s*확인\s*필요/.test(m[1]) ? 'unconfirmed' : 'not_sent'
  const rest = raw.slice(m.index + m[0].length).trim()
  return { kind, detail: rest || raw }
}
