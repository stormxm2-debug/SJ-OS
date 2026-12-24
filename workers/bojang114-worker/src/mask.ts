/**
 * 민감정보 마스킹 유틸 (순수 함수).
 *
 * ⚠ 절대 원칙: 비밀번호·JWT·토큰·주민등록번호·전화번호·생년월일·고객 실명은
 *    로그·콘솔·결과 JSON·커밋 어디에도 평문으로 남기지 않는다.
 */

export type SecretMap = ReadonlyMap<string, string> | Record<string, string>

const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g
const BEARER_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi
const TOKEN_QUERY_RE = /([?&](?:token|jwt|access_token|accesstoken|auth|authorization|key|session|sessionid)=)([^&#\s"']+)/gi
const RRN_RE = /(?<!\d)(\d{6})[- ]?(\d{7})(?!\d)/g
const PHONE_RE = /(?<!\d)(01[016789])[- .]?(\d{3,4})[- .]?(\d{4})(?!\d)/g
const EMAIL_RE = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g
const PASSWORD_LABEL_RE = /((?:password|passwd|pass|pw|비밀\s*번호|비번|패스워드)\s*["']?\s*[:=]\s*["']?)([^\s"',;]+)/gi
const OTP_LABEL_RE = /((?:OTP|인증\s*번호|인증\s*코드)\s*[:=]?\s*)(\d{4,8})(?!\d)/gi
const ID_LABEL_RE =
  /((?:\buserId\b|\buser_id\b|\bloginId\b|\blogin_id\b|\bBOJANG_USER_ID\b|아이디)\s*["']?\s*[:=]\s*["']?)([^\s"',;&]+)/gi
const SIGNATURE_DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/gi

/** URL 쿼리에서 마스킹할 키. */
const SENSITIVE_QUERY_KEY_RE = /token|jwt|auth|key|pw|pass|secret|session/i
/** 객체에서 값을 통째로 가릴 키. */
const SENSITIVE_OBJECT_KEY_RE =
  /^(token|jwt|access_?token|refresh_?token|authorization|cookie|password|passwd|pw|secret|api_?key|rrn|resident(number|id|no|registration)?|ssn)$/i

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 아이디 마스킹 — abcd1234 → ab*** */
export function maskId(id: string | null | undefined): string {
  const s = String(id ?? '').trim()
  if (!s) return '(아이디없음)'
  if (s.length <= 2) return '***'
  return `${s.slice(0, 2)}***`
}

/** 이름 마스킹 — 홍길동 → 홍*동 */
export function maskName(name: string | null | undefined): string {
  const s = String(name ?? '').trim()
  if (!s) return '(이름없음)'
  if (s.length <= 1) return s
  if (s.length === 2) return `${s[0]}*`
  return `${s[0]}${'*'.repeat(s.length - 2)}${s[s.length - 1]}`
}

/** 생년월일 마스킹 — 1990-04-19 → 1990-**-** */
export function maskBirthDate(birthDate: string | null | undefined): string {
  const s = String(birthDate ?? '').trim()
  if (!s) return '(생년월일없음)'
  const m = /^(\d{4})[-.]?(\d{2})[-.]?(\d{2})$/.exec(s)
  if (!m) return '****-**-**'
  return `${m[1]}-**-**`
}

/** JWT 는 값 대신 길이만 남긴다. */
export function maskJwtToken(token: string | null | undefined): string {
  const s = String(token ?? '')
  if (!s) return '[JWT없음]'
  return `[JWT ${s.length}자]`
}

/** URL 안의 토큰·인증 쿼리 값을 가린다. 파싱이 안 되면 정규식으로 가린다. */
export function redactUrl(raw: string): string {
  const s = String(raw ?? '')
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.username || u.password) {
      u.username = '***'
      u.password = ''
    }
    for (const [k, v] of [...u.searchParams.entries()]) {
      if (SENSITIVE_QUERY_KEY_RE.test(k)) {
        u.searchParams.set(k, `[가림 ${v.length}자]`)
      }
    }
    if (u.pathname === '/' && !u.search && !u.hash) return u.origin
    return u.toString()
  } catch {
    return s.replace(TOKEN_QUERY_RE, (_m, label: string) => `${label}[가림]`)
  }
}

/**
 * 민감정보 마스킹 (순수 함수).
 *  1) 등록된 비밀값(비밀번호·JWT 등) → 지정 토큰 (긴 값부터)
 *  2) JWT 모양 → [JWT]
 *  3) Bearer 토큰 → Bearer [토큰]
 *  4) URL 쿼리 token=... → token=[가림]
 *  5) 주민등록번호 6+7자리 → [주민번호]
 *  6) 휴대폰 번호 → 010-****-5678
 *  7) 이메일 → a***@domain
 *  8) "password=..." / "비밀번호: ..." → [비밀번호]
 *  9) "OTP 123456" → [OTP]
 * 10) "userId=..." / "아이디: ..." → [아이디]
 */
export function maskSensitive(input: string, secrets?: SecretMap): string {
  let out = String(input ?? '')
  if (!out) return ''

  const entries =
    secrets instanceof Map ? [...secrets.entries()] : secrets ? Object.entries(secrets) : []
  entries
    .filter(([, value]) => typeof value === 'string' && value.length >= 4)
    .sort((a, b) => b[1].length - a[1].length)
    .forEach(([token, value]) => {
      out = out.replace(new RegExp(escapeRegExp(value), 'g'), token || '[비밀값]')
    })

  out = out.replace(SIGNATURE_DATA_URL_RE, '[서명 이미지]')
  out = out.replace(JWT_RE, '[JWT]')
  out = out.replace(BEARER_RE, (_m, label: string) => `${label}[토큰]`)
  out = out.replace(TOKEN_QUERY_RE, (_m, label: string) => `${label}[가림]`)
  out = out.replace(RRN_RE, '[주민번호]')
  out = out.replace(PHONE_RE, (_m, head: string, mid: string, tail: string) => `${head}-${'*'.repeat(mid.length)}-${tail}`)
  out = out.replace(EMAIL_RE, (_m, first: string, domain: string) => `${first}***@${domain}`)
  out = out.replace(PASSWORD_LABEL_RE, (_m, label: string) => `${label}[비밀번호]`)
  out = out.replace(OTP_LABEL_RE, (_m, label: string) => `${label}[OTP]`)
  out = out.replace(ID_LABEL_RE, (_m, label: string) => `${label}[아이디]`)
  return out
}

/** 객체·배열 깊은 복사 + 문자열 마스킹 (로그·결과 JSON 저장용). */
export function maskDeep(value: unknown, secrets?: SecretMap): unknown {
  if (typeof value === 'string') return maskSensitive(value, secrets)
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, secrets))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_OBJECT_KEY_RE.test(k) && v !== null && v !== undefined && v !== '') {
        out[k] = '[비밀값]'
      } else {
        out[k] = maskDeep(v, secrets)
      }
    }
    return out
  }
  return value
}
