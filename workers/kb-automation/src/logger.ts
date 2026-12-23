/**
 * 워커 로거 + 민감값 마스킹.
 *
 * ⚠ 주민등록번호 뒷자리 · 비밀번호 · OTP 코드 · 서명 이미지는 로그 파일/콘솔에
 *    평문으로 절대 나가면 안 된다. 모든 로그 줄은 이 모듈의 maskSensitive 를 거친다.
 */

export type LogSink = (line: string) => void

export interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  debug(message: string): void
  /** 민감값을 기억해 두었다가 이후 모든 로그에서 token 으로 바꾼다. */
  secret(value: string | null | undefined, token?: string): void
  /** 지금까지 쌓인(마스킹된) 로그 줄 */
  readonly lines: readonly string[]
}

const SIGNATURE_DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/gi
const RRN_RE = /(?<!\d)(\d{6})[- ]?(\d{7})(?!\d)/g
const OTP_LABEL_RE = /((?:OTP|인증\s*번호|인증\s*코드)\s*[:=]?\s*)(\d{4,8})(?!\d)/gi
const PASSWORD_LABEL_RE = /((?:password|passwd|비밀\s*번호|비번)\s*[:=]?\s*)([^\s,;]+)/gi

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 민감정보 마스킹 (순수 함수).
 *  1) 서명 이미지 data URL → [서명 이미지]
 *  2) 등록된 비밀값(비밀번호·OTP·주민번호 등) → 지정 토큰 (긴 값부터)
 *  3) 주민등록번호 모양 6+7자리 → [주민번호]
 *  4) "OTP: 123456" / "인증번호 123456" → [OTP]
 *  5) "password=..." / "비밀번호: ..." → [비밀번호]
 */
export function maskSensitive(
  input: string,
  secrets?: ReadonlyMap<string, string> | Record<string, string>
): string {
  let out = String(input ?? '')
  if (!out) return ''

  out = out.replace(SIGNATURE_DATA_URL_RE, '[서명 이미지]')

  const entries =
    secrets instanceof Map
      ? [...secrets.entries()]
      : secrets
        ? Object.entries(secrets)
        : []
  entries
    .filter(([value]) => typeof value === 'string' && value.length >= 4)
    .sort((a, b) => b[0].length - a[0].length)
    .forEach(([value, token]) => {
      out = out.replace(new RegExp(escapeRegExp(value), 'g'), token || '[비밀값]')
    })

  out = out.replace(RRN_RE, '[주민번호]')
  out = out.replace(OTP_LABEL_RE, (_m, label: string) => `${label}[OTP]`)
  out = out.replace(PASSWORD_LABEL_RE, (_m, label: string) => `${label}[비밀번호]`)
  return out
}

export interface CreateLoggerOptions {
  prefix?: string
  /** 로그 한 줄 출력 대상 (기본: 안 쓰면 선별 sink 없음 — lines 에만 쌓임) */
  sink?: LogSink
  /** 처음부터 등록해 둘 비밀값 */
  secrets?: Array<{ value: string; token?: string }>
  /** debug 로그 출력 여부 (기본 false) */
  verbose?: boolean
  now?: () => Date
}

export function createLogger(opts: CreateLoggerOptions = {}): Logger {
  const secretMap = new Map<string, string>()
  const lines: string[] = []
  const now = opts.now ?? (() => new Date())
  const prefix = opts.prefix ? `[${opts.prefix}] ` : ''

  for (const s of opts.secrets ?? []) {
    if (s && typeof s.value === 'string' && s.value.length >= 4) secretMap.set(s.value, s.token ?? '[비밀값]')
  }

  function emit(level: string, message: string): void {
    const ts = now().toISOString()
    const masked = maskSensitive(`${prefix}${message}`, secretMap)
    const line = `[${ts}] [${level}] ${masked}`
    lines.push(line)
    opts.sink?.(line)
  }

  return {
    info: (m) => emit('INFO', m),
    warn: (m) => emit('WARN', m),
    error: (m) => emit('ERROR', m),
    debug: (m) => {
      if (opts.verbose) emit('DEBUG', m)
    },
    secret: (value, token) => {
      if (typeof value === 'string' && value.length >= 4) {
        secretMap.set(value, token ?? '[비밀값]')
      }
    },
    get lines() {
      return lines
    }
  }
}

/** 이름 마스킹(로그용) — 홍길동 → 홍*동 / 김세종 → 김*종 */
export function maskName(name: string | null | undefined): string {
  const s = String(name ?? '').trim()
  if (!s) return '(이름없음)'
  if (s.length <= 1) return s
  if (s.length === 2) return `${s[0]}*`
  return `${s[0]}${'*'.repeat(s.length - 2)}${s[s.length - 1]}`
}
