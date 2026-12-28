/**
 * 고객등록 동의서 팩스 실패 안내 — 워커가 요청 메모(customer_registrations.note)에 남기는 문구를 만들고,
 * SJ 앱 화면이 그 메모에서 "팩스가 아직 안 나갔다 · 발송 확인 필요" 상태를 읽어 재시도 안내를 보여 준다.
 *
 *  · not_sent    — 발송되지 않은 것이 확실한 실패(사람 확인 대기 10분 초과 · 로그인 실패 · 첨부 실패 등).
 *                  저장된 고객 서명이 그대로 남아 있으므로 PC 워커를 다시 실행하면 다시 보낼 수 있다.
 *  · unconfirmed — 눌렀거나 발송 화면이 바뀌었는데 완료를 확인하지 못함. 이미 나갔을 수 있어
 *                  엔팩스 발송결과를 먼저 확인한 뒤에만 다시 보내야 한다(중복 발송 금지).
 *
 * 중복 발송 방지: 워커는 [팩스보내기]를 누르기 **직전에** unconfirmed 메모를 먼저 남긴다. 창이 꺼지거나 다른 PC 가
 * 이어받아도 이 메모가 남아 있으면 같은 서명으로 다시 보내지 않는다. 메모 끝의 '확인번호'는 어느 서명의 발송인지
 * 구분하는 값(서명 시각을 바꾼 짧은 글자)이라, 새로 서명받으면 예전 메모에 막히지 않는다.
 * 사람이 앱에서 [안 나갔음 · 다시 보내기]를 누르면 buildRegistrationFaxResendNote 문구로 바뀌고 그때 다시 보낸다.
 *
 * ⚠ 이 파일에는 고객 이름·팩스번호 같은 값을 넣지 않는다 — 문구와 판별 규칙만 둔다.
 */

export type RegistrationFaxFailureKind = 'not_sent' | 'unconfirmed'

export interface RegistrationFaxFailure {
  kind: RegistrationFaxFailureKind
  /** 메모에서 상태 문구를 뺀 상세 설명 */
  detail: string
  /** 어느 서명의 발송인지 — faxSignatureMark(signedAt). 예전 메모에는 없다 */
  signatureMark?: string
}

const AUTOMATION_TAG_RE = /\[[^\]]*자동화\]/
// 예: "동의서 팩스 발송 실패(엔팩스) — …", "동의서 팩스 발송 확인 필요(엔팩스) — …", "동의서 팩스 미발송(엔팩스) — …"
const FAILURE_MARKER_RE =
  /동의서\s*팩스\s*(발송\s*확인\s*필요|발송\s*실패|미발송)\s*(?:\([^)]*\))?\s*(?:[—–-]\s*)?/

// 예: "[KB자동화] 동의서 팩스 재발송 요청(엔팩스) — … (확인번호 mjq2k3a1-mjq2p000)"
const RESEND_MARKER_RE = /동의서\s*팩스\s*재발송\s*요청/
const SIGNATURE_MARK_RE = /\s*\(확인번호 ([0-9a-z]+)(?:-([0-9a-z]+))?\)/
const PREVIOUS_MEMO_LABEL = ' · 이전 메모: '
/** 메모 칸(2,000자)에서 확인번호가 잘리지 않게 긴 오류 문구를 줄인다. */
const DETAIL_MAX = 600

/** 서명 시각 → 확인번호. 같은 서명이면 워커와 앱에서 항상 같은 값이다. 시각을 읽지 못하면 ''. */
export function faxSignatureMark(signedAt: string | null | undefined): string {
  const ms = Date.parse(String(signedAt ?? ''))
  return Number.isFinite(ms) && ms > 0 ? ms.toString(36) : ''
}

/** 요청 메모 중 사람이 쓴 부분 — 워커가 메모를 덮어써도 사라지지 않게 이어 붙인다. */
export function humanRegistrationMemo(note: string | null | undefined): string {
  const raw = String(note ?? '').trim()
  if (!raw) return ''
  if (!/^\[[^\]]*자동화\]/.test(raw)) return raw.slice(0, 500)
  const at = raw.indexOf(PREVIOUS_MEMO_LABEL)
  return at < 0 ? '' : raw.slice(at + PREVIOUS_MEMO_LABEL.length).trim().slice(0, 500)
}

/** 워커 메모 뒤에 사람이 쓴 메모(humanRegistrationMemo)를 이어 붙인다. */
export function withPreviousMemo(note: string, memo: string | null | undefined): string {
  const text = String(memo ?? '').trim()
  return text ? `${note}${PREVIOUS_MEMO_LABEL}${text}` : note
}

/** 엔팩스 발송 상세 문구가 '이미 나갔을 수 있음'(확인 필요)인지 — 보험금 청구 대기열 화면도 쓴다. */
export function isEnfaxUnconfirmedDetail(detail: string | null | undefined): boolean {
  return /발송\s*완료를\s*확인하지\s*못했습니다/.test(String(detail ?? ''))
}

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
  /** 확인 필요일 때 어느 서명의 발송인지 — faxSignatureMark(signedAt) */
  signatureMark?: string
  /** 덮어쓰기 전에 사람이 써 둔 메모 — humanRegistrationMemo(note) */
  previousMemo?: string
}

/** 워커가 요청 메모에 남길 팩스 실패 문구. */
export function buildRegistrationFaxFailureNote(input: RegistrationFaxFailureNoteInput): string {
  const tag = String(input.tag ?? '').trim() || 'KB자동화'
  const prefix = String(input.prefix ?? '')
  const sender = String(input.senderLabel ?? '').trim() || '엔팩스'
  const detail = String(input.detail ?? '').trim().slice(0, DETAIL_MAX)
  const mark = input.unconfirmed && input.signatureMark ? ` (확인번호 ${input.signatureMark})` : ''
  const fax = String(input.fax ?? '').trim()
  const body = input.unconfirmed
    ? `동의서 팩스 발송 확인 필요(${sender}) — ${sender} 발송결과를 먼저 확인해 주세요(이미 나갔을 수 있음): ${detail}`
    : `동의서 팩스 미발송(${sender}) — PC 워커를 다시 실행하거나 직접 팩스${fax ? `(${fax})` : ''}로 보내주세요: ${detail}`
  return withPreviousMemo(`[${tag}] ${prefix}${body}${mark}`, input.previousMemo)
}

/**
 * 사람이 엔팩스 발송결과에서 '나가지 않았음'을 확인하고 다시 보내기를 요청한 메모.
 * 뒤 번호(요청 시각)가 매번 달라서, 켜져 있는 워커도 요청할 때마다 한 번씩만 다시 보낸다.
 */
export function buildRegistrationFaxResendNote(input: {
  tag: string
  senderLabel: string
  signatureMark: string
  requestedAtMs: number
  previousMemo?: string
}): string {
  return withPreviousMemo(
    `[${input.tag}] 동의서 팩스 재발송 요청(${input.senderLabel}) — 발송결과에서 나가지 않은 것을 확인했습니다. PC 워커가 다시 보냅니다. (확인번호 ${input.signatureMark}-${Math.max(1, Math.floor(input.requestedAtMs)).toString(36)})`,
    input.previousMemo
  )
}

/** 재발송 요청 메모를 읽는다. 해당하지 않으면 null. */
export function parseRegistrationFaxResendNote(
  note: string | null | undefined
): { signatureMark: string; token: string } | null {
  const raw = String(note ?? '').replace(/\s+/g, ' ').trim()
  if (!AUTOMATION_TAG_RE.test(raw) || !RESEND_MARKER_RE.test(raw)) return null
  const m = SIGNATURE_MARK_RE.exec(raw)
  return m && m[2] ? { signatureMark: m[1], token: m[2] } : null
}

/**
 * 이 메모 때문에 이 서명으로 팩스를 다시 보내면 안 되는지.
 * 확인번호가 없는 예전 메모는 어느 서명인지 알 수 없어 안전하게 막는다.
 */
export function blocksFaxResend(note: string | null | undefined, signedAt: string | null | undefined): boolean {
  const failure = parseRegistrationFaxFailureNote(note)
  if (failure?.kind !== 'unconfirmed') return false
  return !failure.signatureMark || failure.signatureMark === faxSignatureMark(signedAt)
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
  const mark = SIGNATURE_MARK_RE.exec(raw)
  const rest = raw
    .slice(m.index + m[0].length)
    .replace(SIGNATURE_MARK_RE, '')
    .trim()
  return { kind, detail: rest || raw, ...(mark ? { signatureMark: mark[1] } : {}) }
}
