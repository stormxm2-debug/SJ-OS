/**
 * 건강기록 조회 고객 링크 — 솔라피 자동 문자 발송 공용 규칙 (화면 · 엣지 함수 · 테스트 공용).
 *
 * 설계사가 만든 고객용 공개 링크(두 종류)를 고객 휴대폰으로 문자(LMS)로 바로 보낸다:
 *   - hyphen_auth : <origin>/?hira-auth=1&r=<요청id>&t=<토큰>     (하이픈 간편인증·문자 인증)
 *   - pdf_upload  : <origin>/?hira-upload=1&r=<요청id>&t=<토큰>   (심평원 PDF 업로드)
 *
 * 보안 원칙
 *  - 보낼 수 있는 링크는 **우리 사이트(허용 origin)의 이 두 링크 형식뿐**이다 — 임의 주소를 문자로
 *    대신 보내 주는 오픈 릴레이(피싱 문자 발송)를 막는다. http·다른 호스트·다른 경로·다른 쿼리·해시 금지.
 *  - 받는 번호는 010 11자리(하이픈·공백 제거, +82 10 → 010)만. 화면·로그에는 끝 4자리만 남긴다.
 *  - 고객 이름은 문자에는 가운데를 가린 표시 이름(김○종)만, 로그에는 이름·번호·토큰을 남기지 않는다.
 *
 * 엣지 함수(supabase/functions/send-hira-link-sms/index.ts)가 이 파일을 그대로 import 한다
 * (src/shared/insurance/*.ts 를 쓰는 send-claim-fax 와 같은 방식).
 */

/** 문자로 보낼 수 있는 우리 사이트 origin — 기본값. 배포 환경에서 HIRA_SMS_ALLOWED_ORIGINS 로 덧붙인다. */
export const HIRA_SMS_DEFAULT_ORIGINS = ['https://sj-invest.pages.dev'] as const

export const HIRA_SMS_KINDS = ['hyphen_auth', 'pdf_upload'] as const
export type HiraLinkSmsKind = (typeof HIRA_SMS_KINDS)[number]

export function isHiraLinkSmsKind(v: string): v is HiraLinkSmsKind {
  return (HIRA_SMS_KINDS as readonly string[]).includes(v)
}

/** 확인 칸·안내에 쓰는 링크 종류 이름. */
export const HIRA_SMS_KIND_LABEL: Record<HiraLinkSmsKind, string> = {
  hyphen_auth: '심평원 진료내역 간편인증',
  pdf_upload: '심평원 PDF 업로드'
}

/** 고객 링크 유효기간 — health-upload-public · hyphen-health-public 과 같은 24시간. */
export const HIRA_SMS_LINK_TTL_HOURS = 24
export const HIRA_SMS_TTL_NOTE = `${HIRA_SMS_LINK_TTL_HOURS}시간 이내 1회용`
export const HIRA_SMS_BRAND_FALLBACK = 'SJ INVEST'

/** 솔라피 문자 한도 — SMS 90바이트(UTF-8), LMS 2000바이트. */
export const SMS_MAX_BYTES = 90
export const LMS_MAX_BYTES = 2000

/** 솔라피 문자 발신에 필요한 시크릿 "이름" (값 아님). 설정 안내에 그대로 보여 준다. */
export const SOLAPI_REQUIRED_SECRETS = ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER_PHONE'] as const

// ── 휴대폰 번호 ────────────────────────────────────────────────────────────────

export function digitsOnly(v: string): string {
  return String(v ?? '').replace(/\D/g, '')
}

/** 받는 번호 정리 — 하이픈·공백 제거, +82 10 국가번호는 010 으로. */
export function normalizePhone(v: string): string {
  let d = digitsOnly(v)
  if (/^8210\d{8}$/.test(d)) d = `0${d.slice(2)}`
  return d
}

/** 받는 번호 검증 — 010 11자리만. 문제가 없으면 null. */
export function phoneProblem(v: string): string | null {
  const raw = String(v ?? '').trim()
  if (!raw) return '받는 분 휴대폰 번호를 입력해 주세요.'
  const d = normalizePhone(raw)
  if (!d) return '받는 분 휴대폰 번호를 숫자로 입력해 주세요.'
  if (!/^010\d{8}$/.test(d)) return '휴대폰 번호를 확인해 주세요. (010으로 시작하는 11자리 · 예: 010-1234-5678)'
  return null
}

/** 입력 칸 표시용 — 숫자만 남겨 010-1234-5678 꼴로 하이픈을 넣는다(최대 11자리). */
export function formatPhoneInput(v: string): string {
  const all = digitsOnly(v)
  let d = all.slice(0, 11)
  if (/^8210\d{8}$/.test(all)) d = `0${all.slice(2, 11)}`
  if (d.length <= 3) return d
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`
}

/** 저장·표시용 하이픈 형식(010-1234-5678). */
export function formatPhone(v: string): string {
  const d = normalizePhone(v)
  return d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}` : d
}

/** 화면·로그용 마스킹 — 끝 4자리만 남긴다. (01012345678 → 010-****-5678) */
export function maskPhone(v: string): string {
  const d = digitsOnly(v)
  if (!d) return '****'
  if (d.length >= 8) return `${d.slice(0, 3)}-****-${d.slice(-4)}`
  if (d.length >= 4) return `****-${d.slice(-4)}`
  return `****-${d}`
}

/** 문자 앱을 여는 1탭 링크(sms:) — 문구를 미리 채운다. */
export function smsHref(phone: string, text: string): string {
  const d = normalizePhone(phone)
  return `sms:${d}?body=${encodeURIComponent(String(text ?? ''))}`
}

// ── 고객 이름(가운데 가리기) ────────────────────────────────────────────────────

/** 이름에서 글자만 남긴다 — 숫자(전화번호·생년월일 등)는 이름에 섞여 있어도 버린다. */
function nameLetters(raw: string): string {
  return String(raw ?? '')
    .replace(/[\s\-_.]/g, '')
    .replace(/[^가-힣ㄱ-ㅎA-Za-z○*]/g, '')
}

/** 문자에 넣을 표시 이름 — 가운데를 가린다. (김세종 → 김○종, 홍길 → 홍○, 이미 가린 김○수 → 그대로) */
export function maskName(raw: string): string {
  const s = nameLetters(raw)
  if (!s) return ''
  if (/[○*]/.test(s)) return s.slice(0, 12)
  const chars = [...s]
  if (chars.length === 1) return chars[0]
  if (chars.length === 2) return `${chars[0]}○`
  const middle = Math.min(chars.length - 2, 3)
  return `${chars[0]}${'○'.repeat(middle)}${chars[chars.length - 1]}`.slice(0, 12)
}

// ── 링크 주소 검증 (오픈 릴레이 방지) ────────────────────────────────────────────

export const HIRA_SMS_MAX_URL_LENGTH = 600

const REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/
const LINK_QUERY_KEYS = new Set(['hira-auth', 'hira-upload', 'r', 't'])

/** 환경변수(HIRA_SMS_ALLOWED_ORIGINS)의 쉼표 목록 → https origin 만 남긴다. 경로·http·스크립트는 버린다. */
export function parseAllowedOrigins(raw?: string | null): string[] {
  const out: string[] = []
  for (const part of String(raw ?? '').split(',')) {
    const s = part.trim().replace(/\/+$/, '')
    if (!s) continue
    try {
      const u = new URL(s)
      if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) continue
      if (!out.includes(u.origin)) out.push(u.origin)
    } catch {
      /* 무시 */
    }
  }
  return out
}

export function allowedOriginsOf(extra: string[] = []): string[] {
  const out: string[] = [...HIRA_SMS_DEFAULT_ORIGINS]
  for (const o of extra) {
    const s = String(o ?? '').trim().replace(/\/+$/, '')
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

export type HiraLinkUrlCheck =
  | { ok: true; url: string; origin: string; kind: HiraLinkSmsKind; requestId: string }
  | { ok: false; code: 'URL_REQUIRED' | 'URL_TOO_LONG' | 'URL_NOT_ALLOWED' | 'KIND_INVALID' | 'URL_KIND_MISMATCH'; error: string }

const URL_NOT_ALLOWED: HiraLinkUrlCheck = {
  ok: false,
  code: 'URL_NOT_ALLOWED',
  error: '이 링크는 문자로 보낼 수 없어요. 건강기록 조회 화면에서 만든 고객 링크만 보낼 수 있습니다.'
}

/**
 * 보낼 링크 검증 — 허용된 우리 사이트의 두 링크 형식(?hira-auth=1 / ?hira-upload=1 + r·t)만 통과.
 * kind 를 함께 주면 주소의 링크 종류와 같은지도 확인한다.
 */
export function checkHiraLinkUrl(raw: string, opts: { kind?: string; extraOrigins?: string[] } = {}): HiraLinkUrlCheck {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, code: 'URL_REQUIRED', error: '보낼 링크가 없어요.' }
  if (opts.kind !== undefined && opts.kind !== '' && !isHiraLinkSmsKind(opts.kind)) {
    return { ok: false, code: 'KIND_INVALID', error: '보낼 링크 종류가 올바르지 않아요.' }
  }
  if (s.length > HIRA_SMS_MAX_URL_LENGTH) return { ok: false, code: 'URL_TOO_LONG', error: '링크가 너무 길어 문자로 보낼 수 없어요.' }
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return URL_NOT_ALLOWED
  }
  if (u.protocol !== 'https:') return URL_NOT_ALLOWED
  if (u.username || u.password || u.hash) return URL_NOT_ALLOWED
  if (u.pathname !== '/') return URL_NOT_ALLOWED
  if (!allowedOriginsOf(opts.extraOrigins).includes(u.origin)) return URL_NOT_ALLOWED

  const keys = [...u.searchParams.keys()]
  if (keys.some((k) => !LINK_QUERY_KEYS.has(k))) return URL_NOT_ALLOWED
  if (new Set(keys).size !== keys.length) return URL_NOT_ALLOWED
  const isAuth = u.searchParams.get('hira-auth') === '1'
  const isUpload = u.searchParams.get('hira-upload') === '1'
  if (isAuth === isUpload) return URL_NOT_ALLOWED
  const kind: HiraLinkSmsKind = isAuth ? 'hyphen_auth' : 'pdf_upload'
  const r = u.searchParams.get('r') ?? ''
  const t = u.searchParams.get('t') ?? ''
  if (!REQUEST_ID_RE.test(r) || !LINK_TOKEN_RE.test(t)) return URL_NOT_ALLOWED
  if (opts.kind && opts.kind !== kind) {
    return { ok: false, code: 'URL_KIND_MISMATCH', error: '링크 종류가 주소와 달라요. 화면을 새로고침한 뒤 다시 시도해 주세요.' }
  }
  return { ok: true, url: u.toString(), origin: u.origin, kind, requestId: r }
}

// ── 문자 문구 ──────────────────────────────────────────────────────────────────

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(String(text ?? '')).length
}

/** 솔라피 문자 종류 — 90바이트 이하면 SMS, 넘으면 LMS. */
export function smsTypeFor(text: string): 'SMS' | 'LMS' {
  return utf8Bytes(text) <= SMS_MAX_BYTES ? 'SMS' : 'LMS'
}

export interface HiraLinkSmsMessage {
  type: 'SMS' | 'LMS'
  subject: string
  text: string
  bytes: number
}

// ── 간편인증(hyphen_auth) 링크 안내 문구 — 확정 문구 ──────────────────────────────

/** 간편인증 링크 안내 문구 첫 줄. */
export const HIRA_AUTH_BRAND_LINE = '삼성화재금융서비스 | SJ INVEST'

/** 간편인증 링크 LMS 제목. */
export const HIRA_AUTH_SMS_SUBJECT = '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내'

/**
 * 건강기록 조회 간편인증 링크 안내 문구 — 확정 문구 그대로(한 글자도 임의로 바꾸지 않는다).
 * 솔라피 문자(LMS) · 문자 앱(sms:) · 카톡 문구 복사 · PC 워커 대기열 제목이 모두 이 한 곳을 쓴다.
 * `{link}` 자리에만 실제 인증 링크를 넣는다.
 */
export function buildHiraAuthGuideText(url: string): string {
  return [
    HIRA_AUTH_BRAND_LINE,
    '',
    '원활한 상담을 위해 건강보험심사평가원(심평원)',
    '진료기록 확인을 요청드립니다.',
    '',
    '병원 기록을 바탕으로 누락된 보험금이 있는지',
    '점검하여 상세히 설명드리겠습니다.',
    '',
    '아래 보안 페이지에서 본인 확인을 완료해 주세요.',
    String(url ?? '').trim()
  ].join('\n')
}

/**
 * 고객에게 보낼 문자 문구.
 *  - hyphen_auth(간편인증) : 확정 문구 그대로 + 링크 (이름·브랜드·유효기간 안내 없음)
 *  - pdf_upload(0원 PDF 업로드) : 가운데를 가린 이름(선택) + 링크 + 24시간 1회용 안내 — 성격이 달라 그대로 둔다.
 * 화면의 문자앱(sms:) 대체 문구와 서버가 실제로 보내는 문구가 같도록 한 곳에서 만든다.
 */
export function buildHiraLinkSmsMessage(input: {
  kind: HiraLinkSmsKind
  url: string
  customerName?: string
  brandName?: string
}): HiraLinkSmsMessage {
  const url = String(input.url ?? '').trim()
  if (input.kind === 'hyphen_auth') {
    const text = buildHiraAuthGuideText(url)
    return { type: smsTypeFor(text), subject: HIRA_AUTH_SMS_SUBJECT, text, bytes: utf8Bytes(text) }
  }
  const brand = String(input.brandName ?? '').trim() || HIRA_SMS_BRAND_FALLBACK
  const who = maskName(input.customerName ?? '')
  const nameTag = who ? `${who}님, ` : ''
  const text = [`[${brand}] ${nameTag}심평원 진료정보 PDF를 아래 링크에 올려 주세요. (0원 · 10초)`, url, `(${HIRA_SMS_TTL_NOTE})`].join('\n')
  const bytes = utf8Bytes(text)
  const type = bytes <= SMS_MAX_BYTES ? 'SMS' : 'LMS'
  const subject = `[${brand}] 심평원 PDF 업로드`
  return { type, subject, text, bytes }
}

/** 발송 완료 안내 문구 — 화면에 그대로 보여 준다. */
export function hiraLinkSmsSentText(kind: HiraLinkSmsKind, maskedPhone: string): string {
  const tail = kind === 'pdf_upload' ? '고객님이 PDF 올리면 여기로 바로 알림 와요' : '고객님 인증 끝나면 여기로 바로 알림 와요'
  return `✅ ${maskedPhone}로 발송 완료! ${tail}`
}

/** 설정 안내에 보여 줄 빠진 시크릿 이름 — 없으면 빈 배열. */
export function missingSolapiSecrets(present: { apiKey?: string; apiSecret?: string; senderPhone?: string }): string[] {
  const missing: string[] = []
  if (!String(present.apiKey ?? '').trim()) missing.push('SOLAPI_API_KEY')
  if (!String(present.apiSecret ?? '').trim()) missing.push('SOLAPI_API_SECRET')
  const sender = digitsOnly(String(present.senderPhone ?? ''))
  if (!/^[0-9]{9,11}$/.test(sender)) missing.push('SOLAPI_SENDER_PHONE')
  return missing
}

// ── 솔라피 요청·로그 ────────────────────────────────────────────────────────────

export interface SolapiSmsPayload {
  message: {
    to: string
    from: string
    type: 'SMS' | 'LMS'
    text: string
    subject?: string
  }
}

/** 솔라피 POST /messages/v4/send 본문 — 문자는 to·from·type·text(+LMS subject). */
export function buildSolapiSmsPayload(input: {
  to: string
  from: string
  text: string
  type: 'SMS' | 'LMS'
  subject?: string
}): SolapiSmsPayload {
  const message: SolapiSmsPayload['message'] = {
    to: normalizePhone(input.to),
    from: digitsOnly(input.from),
    type: input.type,
    text: input.text
  }
  if (input.type === 'LMS' && input.subject) message.subject = input.subject
  return { message }
}

/**
 * 솔라피 HMAC-SHA256 인증 헤더 문자열 — 엣지 함수(WebCrypto)와 PC 워커(node:crypto)가 같은 형식을 쓰도록
 * 서명 계산은 각자 하고 헤더 조립만 이 함수로 맞춘다. (send-mms·send-claim-fax 와 같은 형식)
 */
export function buildSolapiAuthHeader(input: {
  apiKey: string
  date: string
  salt: string
  signature: string
}): string {
  return `HMAC-SHA256 apiKey=${input.apiKey}, date=${input.date}, salt=${input.salt}, signature=${input.signature}`
}

/**
 * 로그 한 줄에 남겨도 되는 값만 — 전화번호는 끝 4자리만. 링크·토큰·고객 이름은 넣지 않는다.
 */
export function smsLogMeta(input: { kind: string; toPhone: string; type: string; ok: boolean; code?: string }): Record<string, string | boolean> {
  const meta: Record<string, string | boolean> = {
    kind: input.kind,
    to: maskPhone(input.toPhone),
    type: input.type,
    ok: input.ok
  }
  if (input.code) meta.code = input.code
  return meta
}

/** 솔라피 오류 문구에 번호가 섞여 와도 끝 4자리만 남기고 200자로 자른다. */
export function safeProviderError(message: string, toPhone: string): string {
  let out = String(message ?? '').trim()
  const d = digitsOnly(toPhone)
  if (d.length >= 4) {
    const masked = maskPhone(d)
    out = out.split(d).join(masked)
    const hyphen = formatPhone(d)
    if (hyphen !== d) out = out.split(hyphen).join(masked)
  }
  return out.slice(0, 200)
}
