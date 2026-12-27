/**
 * 엔팩스(EnFax) 인증번호 문자 → PC 워커 자동 입력(OTP 릴레이) — 공용 규칙.
 *
 * 왜 있나
 *  - 엔팩스는 보안로그인(휴대폰 인증번호)을 요구할 때가 있다. 지금까지는 사람이 열린 크롬 창에
 *    직접 입력해야 했고, 자리를 비우면 로그인 대기 시간(기본 5분)이 지나 발송이 취소됐다.
 *  - 안드로이드 폰의 MacroDroid 가 '엔팩스' 문자가 오면 그 원문을 엣지 함수(ingest-enfax-otp)로
 *    보내고, 서버는 **인증번호 숫자만** 짧게(3분) 보관한다. PC 워커가 보안로그인 화면을 만나면
 *    그 값을 한 번만 꺼내 열린 창에 입력한다.
 *
 * 보안 원칙 (이 파일이 지키는 것)
 *  - 문자 원문은 어디에도 저장하지 않는다 — 엣지는 숫자 코드만 뽑아 보관한다.
 *  - 인증번호는 3분 만료 · 1회 소비(꺼내는 순간 DB 에서 code = NULL).
 *  - 로그·응답·에러 문구에 인증번호를 남기지 않는다. 이 파일의 함수는 코드를 돌려주기만 하고
 *    스스로 로그를 쓰지 않는다.
 *  - 기기 토큰은 `${staff_id}:${secret}` 모양이고, DB 에는 sha256(secret) 해시만 둔다.
 *    비교는 길이·내용이 새지 않게 상수 시간으로 한다.
 *
 * 쓰는 곳
 *  - 엣지 함수 supabase/functions/ingest-enfax-otp/index.ts (문자 → 코드 추출 · 토큰 검증)
 *  - PC 워커 workers/kb-automation (토큰 발급 CLI · 인증번호 입력)
 *  - 테스트 test/enfaxOtpRelay*.test.mjs
 */

export const ENFAX_OTP_SOURCE = 'enfax'
/** 인증번호 보관 시간 — 문자 수신 뒤 3분. 지나면 워커가 꺼내지 못한다(DB 함수가 expired · code NULL 로 정리). */
export const ENFAX_OTP_TTL_MINUTES = 3
export const ENFAX_OTP_TTL_MS = ENFAX_OTP_TTL_MINUTES * 60 * 1000

/** 인증번호 자리수 — 엔팩스는 보통 6자리지만 4~8자리까지 받는다. */
export const ENFAX_OTP_MIN_DIGITS = 4
export const ENFAX_OTP_MAX_DIGITS = 8

export const ENFAX_OTP_TABLE = 'enfax_otp_inbox'
export const ENFAX_OTP_TOKEN_TABLE = 'worker_otp_tokens'
export const ENFAX_OTP_CLAIM_RPC = 'claim_latest_enfax_otp'
export const ENFAX_OTP_MIGRATION_FILE = '20261228_enfax_otp_relay.sql'
export const ENFAX_OTP_FUNCTION_NAME = 'ingest-enfax-otp'

/** PC 워커 .env — MacroDroid 에 넣을 기기 토큰(워커 CLI 가 발급해 보여 준다). 워커 자신은 쓰지 않는다. */
export const ENFAX_OTP_TOKEN_ENV_KEY = 'ENFAX_OTP_RELAY_TOKEN'
/** 인증번호 문자를 자동으로 꺼내 입력할지 (기본 ON — 꺼도 사람이 직접 입력하는 예전 동작 그대로). */
export const ENFAX_OTP_RELAY_ENV_KEY = 'ENFAX_OTP_RELAY'
/** 인증번호를 꺼내 보는 간격(밀리초) — 기본 2000. */
export const ENFAX_OTP_POLL_MS_ENV_KEY = 'ENFAX_OTP_RELAY_POLL_MS'
export const ENFAX_OTP_DEFAULT_POLL_MS = 2000

/** 엣지 함수가 돌려주는 이유 코드 — 응답에 인증번호는 절대 넣지 않는다. */
export const ENFAX_OTP_REASONS = [
  'ok', // 저장 완료
  'no_token', // 토큰이 없음
  'bad_token', // 토큰이 틀렸거나 폐기됨
  'no_text', // 문자 원문이 없음
  'not_enfax', // 엔팩스 문자가 아님(다른 보험사·택배 등)
  'no_code', // 엔팩스 문자지만 인증번호 숫자를 못 찾음
  'too_many', // 최근에 너무 많이 들어옴(잠시 뒤 다시)
  'server_error' // 서버 설정·저장 실패
] as const
export type EnfaxOtpReason = (typeof ENFAX_OTP_REASONS)[number]

const OTP_CODE_RE = new RegExp(`^\\d{${ENFAX_OTP_MIN_DIGITS},${ENFAX_OTP_MAX_DIGITS}}$`)

/** 4~8자리 숫자만 인증번호로 인정한다. */
export function isEnfaxOtpCode(raw: unknown): boolean {
  return OTP_CODE_RE.test(String(raw ?? '').trim())
}

/** 엔팩스가 보낸 문자인지 — '엔팩스' 또는 'enfax'(대소문자 무시). */
export function hasEnfaxMarker(text: unknown): boolean {
  const s = String(text ?? '')
  return /엔\s*팩스|enfax/i.test(s)
}

/**
 * 문자 원문에서 인증번호 숫자만 뽑는다. 엔팩스 문자가 아니면 null.
 *  - '인증번호/인증코드/인증확인번호/OTP/verification code' 앞뒤의 숫자만 본다.
 *  - 그런 표시가 없더라도 **인증·보안·코드 같은 말이 함께 있는 엔팩스 문자**면 4~8자리 숫자 중
 *    6자리를 먼저 고른다. 인증과 무관한 숫자(예: "잔여 씨앗 1200개")는 인증번호로 보지 않는다.
 *  - 반환값은 숫자 문자열뿐 — 원문은 어디에도 남기지 않는다.
 */
export function extractEnfaxOtp(text: unknown): string | null {
  const body = String(text ?? '')
  if (!body || !hasEnfaxMarker(body)) return null

  const after = /(?:인증\s*번호|인증\s*코드|인증\s*확인\s*번호|OTP|verification(?:\s*code)?)\D{0,12}(\d{4,8})/gi
  const before = /(\d{4,8})[^0-9\n]{0,16}?인증\s*(?:번호|코드)/gi
  const found: string[] = []
  let m: RegExpExecArray | null
  while ((m = after.exec(body)) !== null) found.push(m[1])
  while ((m = before.exec(body)) !== null) found.push(m[1])
  if (found.length > 0) {
    const six = found.filter((x) => x.length === 6)
    return six.length > 0 ? six[six.length - 1] : found[found.length - 1]
  }

  // 표시 문구 없이 숫자만 있는 엔팩스 문자 — 인증·보안과 무관한 숫자는 버린다(광고·잔여량).
  if (!/인증|보안|코드|otp|verification/i.test(body)) return null
  const all = body.match(/\d{4,8}/g) ?? []
  if (all.length === 0) return null
  const six = all.filter((x) => x.length === 6)
  return six.length > 0 ? six[six.length - 1] : all[all.length - 1]
}

// ── 기기 토큰 ────────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOKEN_SECRET_RE = /^[0-9a-f]{32,128}$/i

/** 기기 토큰 — `<staff_id>:<secret>`. 직원마다 하나이고, 서버에는 secret 의 sha256 만 남는다. */
export function buildEnfaxOtpToken(staffId: string, secret: string): string {
  const id = String(staffId ?? '').trim()
  const s = String(secret ?? '').trim()
  if (!UUID_RE.test(id)) throw new Error('직원 ID 형식이 올바르지 않아 기기 토큰을 만들 수 없습니다.')
  if (!TOKEN_SECRET_RE.test(s)) throw new Error('토큰 secret 은 32자 이상의 16진수여야 합니다.')
  return `${id}:${s}`
}

/** 기기 토큰을 직원 ID 와 secret 으로 나눈다. 모양이 틀리면 null(어떤 직원 것인지도 알 수 없게). */
export function parseEnfaxOtpToken(raw: unknown): { staffId: string; secret: string } | null {
  const s = String(raw ?? '').trim()
  if (!s || s.length > 200) return null
  const at = s.indexOf(':')
  if (at <= 0 || at === s.length - 1) return null
  const staffId = s.slice(0, at)
  const secret = s.slice(at + 1)
  if (!UUID_RE.test(staffId) || !TOKEN_SECRET_RE.test(secret)) return null
  return { staffId: staffId.toLowerCase(), secret }
}

/** 새 토큰 secret — 32바이트 난수(16진수 64자). */
export function randomEnfaxOtpSecret(bytes = 32): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 상수 시간 문자열 비교 — 길이와 내용이 어디서 달라도 같은 시간이 걸린다.
 * (해시끼리 비교하므로 길이는 같지만, 타이밍으로 한 글자씩 알아내지 못하게 한다.)
 */
export function constantTimeEquals(a: unknown, b: unknown): boolean {
  const x = String(a ?? '')
  const y = String(b ?? '')
  let diff = x.length ^ y.length
  const len = Math.max(x.length, y.length)
  for (let i = 0; i < len; i += 1) {
    diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0)
  }
  return diff === 0
}

/** sha256 16진수 — 엣지(WebCrypto)와 워커 모두에서 같은 값이 나온다. */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text ?? '')))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 워커 콘솔·화면 안내 문구 — 인증번호 값은 어디에도 넣지 않는다. */
export const ENFAX_OTP_RELAY_ON_NOTICE =
  '보안로그인(휴대폰 인증번호) 단계입니다 — 엔팩스 인증번호 문자가 오면 워커가 열린 창에 자동으로 입력합니다.'
export const ENFAX_OTP_RELAY_OFF_NOTICE =
  '보안로그인(휴대폰 인증번호) 단계입니다 — 열린 엔팩스 크롬 창에서 휴대폰으로 받은 인증번호를 직접 입력해 주세요.'
