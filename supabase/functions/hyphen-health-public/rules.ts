// SJ INVEST — 하이픈(Hyphen) TR슬림 '내 진료내역 조회(심평원)' 고객 간편인증 공개 링크 공용 규칙
// (Deno 엣지 · node 테스트 겸용)
//
// Deno 전역은 쓰지 않는다(Web Crypto 만 사용) — node --test 에서 그대로 불러 검증한다.
//  - 링크 토큰: 24바이트(48 hex) 랜덤 → sha256(`${id}:${token}`) 해시만 DB에 저장
//  - 링크 유효: 24시간 · 1회용(완료 시 잠금)
//  - 하이픈 요청 본문: POST https://api.hyphen.im/in0165001213
//      간편인증: loginMethod:'EASY', diseaseItemYn:'Y', sensitiveCondYn:'Y', step 기본 'kakao'
//      문자인증: loginMethod:'SMS', mobileCo(SK/SM/KT/KM/LG/LM), step 'captcha'/'captchaRefresh'/'identityCheck',
//               step_input(보안문자 또는 SMS인증번호), userData(직전 응답의 세션값) — 공식 개발가이드(OpenAPI) 기준
//  - 응답 basicMedicalTreatmentInfoList[] → 기존 SJ-OS(CODEF) 호환 result 로 정규화
//  - 성명·주민등록번호·휴대폰번호는 저장·로그하지 않는다(입력 검증에만 사용)

export const HYPHEN_API_URL = 'https://api.hyphen.im/in0165001213'
export const HYPHEN_LINK_TTL_MS = 24 * 60 * 60 * 1000
export const TOKEN_BYTES = 24
export const MAX_START_ATTEMPTS = 3
/**
 * 1차 요청 진행 중 표시의 유효 시간 — 함수가 도중에 끊겨도 이 시간이 지나면 저절로 풀린다.
 * 하이픈 1차 응답은 고객이 휴대폰에서 승인할 때까지 오지 않으므로, 엣지 함수 응답 한도(150초)에 맞춘다.
 */
export const START_IN_FLIGHT_MS = 150 * 1000
/**
 * 1차 인증 요청 1번당 2차(승인 확인) 호출 한도 — 고객 화면의 MAX_HYPHEN_CONFIRM_ATTEMPTS 와 같은 값.
 * 1차가 링크당 3회이므로 2차는 링크당 최대 9회다.
 */
export const MAX_CONFIRM_ATTEMPTS = 3
/** 2차 확인 진행 중 표시의 유효 시간 — 1차와 같은 이유로 엣지 함수 응답 한도(150초)에 맞춘다. */
export const CONFIRM_IN_FLIGHT_MS = 150 * 1000
export const HYPHEN_DEFAULT_PERIOD_MONTHS = 60
export const HYPHEN_MAX_PERIOD_MONTHS = 60
export const HYPHEN_DEFAULT_STEP = 'kakao'
/**
 * 문자(SMS) 인증 통신사 코드 — 하이픈 공식 개발가이드의 mobileCo 값.
 * SK(SKT) · SM(SK알뜰폰) · KT(KT) · KM(KT알뜰폰) · LG(LGU+) · LM(LG알뜰폰)
 */
export const HYPHEN_CARRIERS = [
  { v: 'SK', label: 'SKT' },
  { v: 'SM', label: 'SK 알뜰폰' },
  { v: 'KT', label: 'KT' },
  { v: 'KM', label: 'KT 알뜰폰' },
  { v: 'LG', label: 'LG U+' },
  { v: 'LM', label: 'LG U+ 알뜰폰' }
] as const
export type HyphenCarrier = (typeof HYPHEN_CARRIERS)[number]['v']
/** 하이픈 공식 개발가이드의 SMS 인증 step 값 — 보안문자 조회·확인 / 보안문자 새로고침 / 인증문자 확인. */
export const HYPHEN_SMS_STEPS = ['captcha', 'captchaRefresh', 'identityCheck'] as const
export type HyphenSmsPhase = 'captcha' | 'sms'
/** 문자인증 요청(보안문자 받기)은 링크당 3회까지 — 간편인증과 같은 한도. */
export const MAX_SMS_START_ATTEMPTS = 3
/** 문자인증 1세션에서 보안문자·인증번호 확인은 5회까지. */
export const MAX_SMS_CONFIRM_ATTEMPTS = 5
/** 보안문자 이미지(base64 data URL) 최대 길이 — 응답·요청 남용 차단. */
export const HYPHEN_CAPTCHA_MAX_LEN = 120_000
/** 하이픈에 다시 보내는 세션값(userData) 최대 길이. */
export const HYPHEN_USER_DATA_MAX_LEN = 4000
export const HYPHEN_STEPS = [
  'kakao',
  'pass',
  'kica',
  'kb',
  'naver',
  'toss',
  'payco',
  'shinhan',
  'banksalad',
  'nh',
  'hana'
] as const

/** 직원이 넘긴 링크 origin — http(s) + 호스트만 허용(경로·따옴표 등 주입 차단). */
export function sanitizeOrigin(o: string): string {
  const s = (o ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[A-Za-z0-9.\-:]+$/.test(s) ? s : ''
}

export function normalizeName(v: unknown, fallback = ''): string {
  const s = String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  return (s || fallback).slice(0, 40)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isUuid(v: unknown): boolean {
  return typeof v === 'string' && UUID_RE.test(v)
}

/** 링크 상태·만료·사용 여부 판정. */
export function canClaimLink(
  status: string | null | undefined,
  linkUsedAt: string | null | undefined,
  expiresAt: string | null | undefined,
  nowMs: number
): { ok: true } | { ok: false; code: 'LINK_USED' | 'LINK_INVALID'; error: string } {
  if (status === 'completed' || linkUsedAt) {
    return { ok: false, code: 'LINK_USED', error: '이미 진료내역을 가져온 링크입니다.' }
  }
  if (status === 'expired' || !expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= nowMs) {
    return { ok: false, code: 'LINK_INVALID', error: '링크가 유효하지 않거나 만료되었습니다. 담당 설계사에게 새 링크를 요청해 주세요.' }
  }
  return { ok: true }
}

export type ConsentDecision =
  | { ok: true; already: boolean; consentAt: string }
  | { ok: false; code: 'LINK_USED' | 'LINK_INVALID'; error: string }

/** 고객 STEP 1 동의 기록 판정(멱등). */
export function consentDecision(
  row: { status?: string | null; link_used_at?: string | null; link_expires_at?: string | null; consent_at?: string | null },
  nowMs: number
): ConsentDecision {
  const claim = canClaimLink(row.status, row.link_used_at, row.link_expires_at, nowMs)
  if (!claim.ok) return claim
  const at = typeof row.consent_at === 'string' && Number.isFinite(Date.parse(row.consent_at)) ? row.consent_at : null
  if (row.status === 'consented' || at) {
    return { ok: true, already: true, consentAt: at ?? new Date(nowMs).toISOString() }
  }
  return { ok: true, already: false, consentAt: new Date(nowMs).toISOString() }
}

/** 예측 불가 랜덤 토큰(기본 24바이트 = 48 hex). */
export function randomToken(byteLength: number = TOKEN_BYTES): string {
  const b = new Uint8Array(byteLength)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 링크 id 에 묶인 토큰과 그 해시 — DB에는 해시만 저장한다. */
export async function issueLinkToken(id: string, byteLength: number = TOKEN_BYTES): Promise<{ token: string; tokenHash: string }> {
  const token = randomToken(byteLength)
  return { token, tokenHash: await sha256Hex(`${id}:${token}`) }
}

export async function tokenMatches(id: string, token: string, storedHash: string | null | undefined): Promise<boolean> {
  if (!storedHash || !token) return false
  return (await sha256Hex(`${id}:${token}`)) === storedHash
}

// ── 입력 검증(성명·주민번호·휴대폰) ──────────────────────────────────────────
// 오류 메시지에 입력값을 절대 넣지 않는다.
const digits = (v: unknown): string => String(v ?? '').replace(/\D/g, '')

export function normalizeStep(v: unknown): string {
  const s = String(v ?? '')
    .trim()
    .toLowerCase()
  if (!s) return HYPHEN_DEFAULT_STEP
  return (HYPHEN_STEPS as readonly string[]).includes(s) ? s : ''
}

export function validateSsn1(v: unknown): boolean {
  const d = digits(v)
  if (d.length !== 6) return false
  const mm = Number(d.slice(2, 4))
  const dd = Number(d.slice(4, 6))
  if (mm < 1 || mm > 12 || dd < 1) return false
  const lastDay = new Date(2000 + Number(d.slice(0, 2)), mm, 0).getDate()
  return dd <= lastDay
}

export function validateSsn2(v: unknown): boolean {
  const d = digits(v)
  return d.length === 7 && /^[1-8]/.test(d)
}

export function validateMobile(v: unknown): boolean {
  const d = digits(v)
  return /^010\d{8}$/.test(d) || /^01[16789]\d{7,8}$/.test(d)
}

/** 통신사 코드 — 하이픈 mobileCo 값(SK/SM/KT/KM/LG/LM)만 허용. 모르면 ''. */
export function normalizeCarrier(v: unknown): HyphenCarrier | '' {
  const s = String(v ?? '')
    .trim()
    .toUpperCase()
  return HYPHEN_CARRIERS.some((c) => c.v === s) ? (s as HyphenCarrier) : ''
}

export type HyphenAuthMethod = 'easy' | 'sms'

/** 인증 방식 — 'sms' 만 문자인증, 그 밖(빈 값 포함)은 기존 간편인증. */
export function normalizeAuthMethod(v: unknown): HyphenAuthMethod {
  return String(v ?? '').trim().toLowerCase() === 'sms' ? 'sms' : 'easy'
}

/** 보안문자·SMS 인증번호 입력값 — 제어문자 제거, 영숫자만, 1~12자. 형식이 아니면 ''. */
export function normalizeStepInput(v: unknown): string {
  const s = String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, '')
  if (!s || s.length > 12 || !/^[0-9A-Za-z]+$/.test(s)) return ''
  return s
}

export interface HyphenInput {
  name: string
  ssn1: string
  ssn2: string
  mobileNo: string
  step: string
  authMethod: HyphenAuthMethod
  mobileCo: string
}

export type HyphenInputResult = { ok: true; value: HyphenInput } | { ok: false; error: string }

/** start/confirm 공통 입력 검증 — 값은 정규화(공백·하이픈 제거)만 하고 그대로 돌려준다(저장 안 함). */
export function validateHyphenInput(raw: Record<string, unknown>): HyphenInputResult {
  const authMethod = normalizeAuthMethod(raw.authMethod)
  const name = normalizeName(raw.name, '')
  if (name.length < 2) return { ok: false, error: '성명을 다시 확인해 주세요.' }
  const ssn1 = digits(raw.ssn1)
  if (!validateSsn1(ssn1)) return { ok: false, error: '주민등록번호 앞 6자리를 다시 확인해 주세요.' }
  const ssn2 = digits(raw.ssn2)
  if (!validateSsn2(ssn2)) return { ok: false, error: '주민등록번호 뒤 7자리를 다시 확인해 주세요.' }
  const mobileNo = digits(raw.mobileNo)
  if (!validateMobile(mobileNo)) return { ok: false, error: '휴대폰번호를 다시 확인해 주세요.' }
  if (authMethod === 'sms') {
    const mobileCo = normalizeCarrier(raw.mobileCo)
    if (!mobileCo) return { ok: false, error: '휴대폰 통신사를 골라 주세요.' }
    return { ok: true, value: { name, ssn1, ssn2, mobileNo, step: '', authMethod, mobileCo } }
  }
  const step = normalizeStep(raw.step)
  if (!step) return { ok: false, error: '간편인증 수단을 다시 골라 주세요.' }
  return { ok: true, value: { name, ssn1, ssn2, mobileNo, step, authMethod, mobileCo: '' } }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 조회 기간(기본 최근 5년) — KST 오늘 기준 YYYYMMDD. */
export function periodRange(nowMs: number, months: number = HYPHEN_DEFAULT_PERIOD_MONTHS): { sdate: string; edate: string } {
  const k = new Date(nowMs + 9 * 60 * 60 * 1000)
  const m = Math.min(HYPHEN_MAX_PERIOD_MONTHS, Math.max(1, Math.round(Number(months) || HYPHEN_DEFAULT_PERIOD_MONTHS)))
  const s = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth() - m, k.getUTCDate()))
  const ymd = (d: Date): string => `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
  return { sdate: ymd(s), edate: ymd(k) }
}

export interface HyphenBodyInput extends HyphenInput {
  sdate: string
  edate: string
  stepData?: string
  /** 문자인증 step — 'captcha' | 'captchaRefresh' | 'identityCheck' (간편인증이면 무시). */
  smsStep?: string
  /** 문자인증 인증단계 입력값(보안문자 또는 SMS 인증번호). */
  stepInput?: string
  /** 문자인증 인증단계 사용데이터 — 직전 응답의 data.userData. */
  userData?: string
}

/**
 * 하이픈 POST /in0165001213 요청 본문.
 *  - 간편인증: loginMethod:'EASY' · diseaseItemYn:'Y'(상병코드) · sensitiveCondYn:'Y'(민감상병) 고정
 *    · 2차 호출(confirm)에만 step_data 를 켠다.
 *  - 문자인증: loginMethod:'SMS' · mobileCo(통신사 코드) · step(captcha/captchaRefresh/identityCheck)
 *    · step_input(보안문자 또는 인증번호) · userData(직전 응답의 세션값) — 하이픈 문서의 필드만 보낸다.
 */
export function buildHyphenBody(input: HyphenBodyInput): Record<string, unknown> {
  if (input.authMethod === 'sms') {
    const body: Record<string, unknown> = {
      loginMethod: 'SMS',
      ssn1: input.ssn1,
      ssn2: input.ssn2,
      name: input.name,
      mobileNo: input.mobileNo,
      mobileCo: input.mobileCo,
      step: input.smsStep,
      sdate: input.sdate,
      edate: input.edate,
      diseaseItemYn: 'Y',
      sensitiveCondYn: 'Y'
    }
    if (input.stepInput) body.step_input = input.stepInput
    if (input.userData) body.userData = input.userData
    return body
  }
  const body: Record<string, unknown> = {
    loginMethod: 'EASY',
    ssn1: input.ssn1,
    ssn2: input.ssn2,
    name: input.name,
    mobileNo: input.mobileNo,
    step: input.step,
    sdate: input.sdate,
    edate: input.edate,
    diseaseItemYn: 'Y',
    sensitiveCondYn: 'Y'
  }
  if (input.stepData) body.step_data = input.stepData
  return body
}

/** 하이픈 요청 헤더 — 시크릿은 Deno.env 에서만 받아 넣는다(로그·저장 금지). */
export function hyphenHeaders(input: {
  userId: string
  hkey: string
  userTrNo: string
  useTestbed?: boolean
}): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Id': input.userId,
    Hkey: input.hkey,
    'user-tr-no': input.userTrNo
  }
  if (input.useTestbed) h['Hyphen-Gustation'] = 'Y'
  return h
}

/** HYPHEN_USE_TESTBED 값 판정 — 켜져 있으면 하이픈이 실제 고객이 아닌 시험용 응답을 줄 수 있다. */
export function isTestbedFlag(v: string | null | undefined): boolean {
  return ['Y', 'TRUE', '1'].includes((v ?? '').trim().toUpperCase())
}

/** 하이픈 키(HYPHEN_USER_ID / HYPHEN_HKEY) 미설정 안내 — 없으면 null. */
export function hyphenConfigError(env: { userId?: string | null; hkey?: string | null }): string | null {
  if ((env.userId ?? '').trim() && (env.hkey ?? '').trim()) return null
  return '하이픈 간편인증 연동 키가 아직 설정되지 않았어요. 담당 설계사에게 알려 주시고, 지금은 [대신 심평원 PDF로 올리기]로 진행해 주세요.'
}

// ── 하이픈 호출 응답 판정 ─────────────────────────────────────────────────────
// callHyphen() 이 돌려주는 메타({ ok, status, contentType, isJson, jsonError, payload })를
// 통째로 받아, 네트워크 / HTML(차단 페이지)·비-JSON / HTTP 오류 / 하이픈 errMsg / 빈 step_data 를 구분한다.
// 응답 본문·errMsg·성명·주민번호·휴대폰·키는 로그에 남기지 않는다(오류 안내에만 errMsg 200자 cap 노출).

export interface HyphenCallResult {
  ok: boolean
  status: number
  contentType: string
  isJson: boolean
  jsonError: string
  payload: unknown
}

export interface HyphenErrorClassified {
  kind: 'error'
  code: string
  message: string
  errCd: string
}

export type HyphenStartClassified =
  | { kind: 'ok'; stepData: string }
  | { kind: 'done'; data: Record<string, unknown> }
  | HyphenErrorClassified

export type HyphenResultClassified =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'waiting'; code: string; message: string }
  | HyphenErrorClassified

export const HYPHEN_MSG_NETWORK = '하이픈 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
export const HYPHEN_MSG_NON_JSON = '하이픈 서버 연결이 차단되었거나 응답 형식이 올바르지 않습니다.'
export const HYPHEN_ERRMSG_MAX = 200

const asRecord = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/** 처음으로 비어 있지 않은 문자열 — common.errMsg 가 '' 일 때 data.errMsg 로 넘어간다. */
export function firstNonEmpty(...values: unknown[]): string {
  for (const v of values) {
    if (v === null || v === undefined) continue
    const s = String(v).trim()
    if (s) return s
  }
  return ''
}

function errYes(v: unknown): boolean {
  return v === true || String(v ?? '').trim().toUpperCase() === 'Y'
}

function clipErrMsg(v: string): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, HYPHEN_ERRMSG_MAX)
}

function clipShort(v: unknown, max = 40): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max)
}

function normalizeHyphenCall(call: Partial<HyphenCallResult> | null | undefined): HyphenCallResult {
  if (!call || typeof call !== 'object') {
    return { ok: false, status: 0, contentType: '', isJson: false, jsonError: 'EMPTY_BODY', payload: null }
  }
  const statusRaw = Number(call.status)
  const status = Number.isFinite(statusRaw) ? statusRaw : 0
  const payload = call.payload ?? null
  const isJson = call.isJson === undefined ? payload !== null && typeof payload === 'object' : Boolean(call.isJson)
  return {
    ok: Boolean(call.ok),
    status,
    contentType: String(call.contentType ?? '').trim().toLowerCase(),
    isJson,
    jsonError: String(call.jsonError ?? ''),
    payload
  }
}

/** 로그용 content-type 분류 — 'json' | 'html' | 'other' | 'empty'. */
export function hyphenContentTypeKind(
  call: Partial<HyphenCallResult> | null | undefined
): 'json' | 'html' | 'other' | 'empty' {
  const c = normalizeHyphenCall(call)
  if (c.contentType.includes('html')) return 'html'
  if (c.isJson) return 'json'
  if (!c.contentType || c.jsonError === 'EMPTY_BODY') return 'empty'
  return 'other'
}

/** 로그용 top-level 키 목록(키 이름만, 길이·개수 제한). */
export function hyphenTopKeys(payload: unknown): string[] {
  if (payload === null || typeof payload !== 'object') return []
  return Object.keys(payload as Record<string, unknown>)
    .map((k) => clipShort(k, 40))
    .filter(Boolean)
    .slice(0, 12)
}

/**
 * console.error 에 남길 안전한 진단 필드 — { code, status, contentType, errCd, topKeys, dataKeys } 만(키는 이름만).
 * 응답 본문·errMsg·성명·주민번호·휴대폰·키는 절대 포함하지 않는다.
 */
export function hyphenLogMeta(
  call: Partial<HyphenCallResult> | null | undefined,
  code: string,
  errCd = ''
): { code: string; status: number; contentType: 'json' | 'html' | 'other' | 'empty'; errCd: string; topKeys: string[]; dataKeys: string[] } {
  const c = normalizeHyphenCall(call)
  return {
    code: clipShort(code, 40),
    status: c.status,
    contentType: hyphenContentTypeKind(c),
    errCd: clipShort(errCd, 40),
    topKeys: hyphenTopKeys(c.payload),
    dataKeys: hyphenTopKeys(asRecord(asRecord(c.payload).data))
  }
}

function hyphenError(code: string, message: string, errCd = ''): HyphenErrorClassified {
  return { kind: 'error', code, message, errCd: clipShort(errCd, 40) }
}

function hyphenErrorWithDetail(prefix: string, errCd: string, errMsg: string): string {
  const cd = clipShort(errCd, 40)
  const detail = clipErrMsg(errMsg)
  const tail = [cd ? `[${cd}]` : '', detail].filter(Boolean).join(' ')
  return tail ? `${prefix} ${tail}` : prefix
}

/** 호출 메타·HTTP 상태·하이픈 공통 오류 분기 — 실패가 아니면 null. */
function classifyHyphenCall(c: HyphenCallResult, errorPrefix: string): HyphenErrorClassified | null {
  if (c.status === 0) {
    return hyphenError('HYPHEN_NETWORK', HYPHEN_MSG_NETWORK)
  }
  if (c.contentType.includes('html') || !c.isJson) {
    return hyphenError('HYPHEN_HTML_OR_NON_JSON', HYPHEN_MSG_NON_JSON)
  }
  const p = asRecord(c.payload)
  const common = asRecord(p.common)
  const data = asRecord(p.data)
  const errYn = errYes(common.errYn) || errYes(data.errYn) || errYes(p.errYn)
  const errMsg = firstNonEmpty(common.errMsg, data.errMsg, p.errMsg)
  const errCd = firstNonEmpty(common.errCd, data.errCd, p.errCd)
  if (!c.ok || c.status < 200 || c.status >= 300) {
    return hyphenError(
      `HYPHEN_HTTP_${c.status}`,
      hyphenErrorWithDetail(`하이픈 서버가 오류를 반환했습니다. (HTTP ${c.status})`, errCd, errMsg),
      errCd
    )
  }
  if (errYn || errMsg) {
    return hyphenError('HYPHEN_ERROR', hyphenErrorWithDetail(errorPrefix, errCd, errMsg), errCd)
  }
  return null
}

export function extractStepData(payload: unknown): string {
  const p = asRecord(payload)
  const d = asRecord(p.data)
  return String(d.step_data ?? '').trim()
}

/**
 * 1차 요청(인증 요청) 응답 판정.
 * 하이픈은 고객이 휴대폰에서 승인할 때까지 기다렸다가 1차 응답에 진료내역을 바로 담아 준다(2026-12-25 실측 47~53초)
 * → done. step_data 만 오면 2차 확인이 필요한 응답 → ok. 둘 다 없을 때만 NO_STEP_DATA.
 */
export function classifyHyphenStart(call: Partial<HyphenCallResult> | null | undefined): HyphenStartClassified {
  const c = normalizeHyphenCall(call)
  const failure = classifyHyphenCall(c, '하이픈 인증 요청에 실패했습니다.')
  if (failure) return failure
  const stepData = extractStepData(c.payload)
  const data = asRecord(asRecord(c.payload).data)
  const list = data.basicMedicalTreatmentInfoList
  if (Array.isArray(list) && (list.length > 0 || !stepData)) return { kind: 'done', data }
  if (!stepData) return hyphenError('NO_STEP_DATA', '하이픈 인증 요청 응답이 올바르지 않습니다.')
  return { kind: 'ok', stepData }
}

/**
 * 2차 요청(승인 확인) 응답 판정.
 * 네트워크·HTML·HTTP 오류·하이픈 errMsg 는 code 를 살려 error 로 돌려주고,
 * 정상 JSON 인데 목록이 아직 없을 때만 waiting(재시도 안내)이다.
 * basicMedicalTreatmentInfoList 가 배열이면 승인 완료로 본다(빈 배열이면 진료내역 0건).
 */
export function classifyHyphenResult(call: Partial<HyphenCallResult> | null | undefined): HyphenResultClassified {
  const c = normalizeHyphenCall(call)
  const failure = classifyHyphenCall(c, '하이픈 인증 확인에 실패했습니다.')
  if (failure) return failure
  const p = asRecord(c.payload)
  const data = asRecord(p.data)
  if (Array.isArray(data.basicMedicalTreatmentInfoList)) {
    return { kind: 'ok', data }
  }
  return {
    kind: 'waiting',
    code: 'WAITING',
    message: '아직 인증이 확인되지 않았어요. 카카오톡에서 [확인]을 누른 뒤 다시 눌러 주세요.'
  }
}

// ── 문자(SMS) 인증 응답 판정 ─────────────────────────────────────────────────
// 하이픈 문서(내 진료정보 조회): loginMethod 'SMS' · mobileCo(SK/SM/KT/KM/LG/LM) ·
//   step captcha(보안문자 조회 및 확인) / captchaRefresh(보안문자 새로고침) / captchaPass(보안문자 자동인증) /
//   identityCheck(인증문자 확인) · step_input(보안문자 또는 SMS인증번호) · userData(직전 응답값)
//   응답 data: captcha_img · userData · step_data · cookieData + 진료내역 목록.
// captcha_img 는 이미지 data URL로만 받는다(외부 URL·스크립트 금지).
//
// 하이픈 응답의 captcha_img 는 접두어 없는 원본 base64(실측: credit4u 와 같은 JPEG)로 오거나,
// 선언한 MIME 이 실제 바이트와 다르거나, 줄바꿈·URL-safe(-_)·빠진 패딩·이스케이프된 슬래시(\)가
// 섞여 올 수 있다. hyphen-credit4u-payout/rules.ts 의 normalizeRecoveryCaptchaImage 와 같은 규칙으로
// 매직 바이트를 확인해 실제 형식의 data URL 로만 돌려준다.

const HYPHEN_CAPTCHA_DATA_URI_RE = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i
/** 하이픈 응답에서 보안문자 이미지를 담는 필드 이름 후보(문서 필드 captcha_img + 흔한 다른 이름). */
export const HYPHEN_CAPTCHA_FIELD_KEYS = ['captcha_img', 'captchaImg', 'captchaImage', 'captcha', 'img', 'image'] as const

/** base64 정리 — 이스케이프된 슬래시(\/)·줄바꿈·공백 제거, URL-safe(-_)를 표준(+/)로, 빠진 패딩(=) 채움. 형식이 깨졌으면 ''. */
function normalizeHyphenBase64(raw: string): string {
  let b = raw.replace(/\\\//g, '/').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!b || !/^[A-Za-z0-9+/]+={0,2}$/.test(b)) return ''
  b = b.replace(/=+$/, '')
  const mod = b.length % 4
  if (mod === 1) return ''
  if (mod) b += '='.repeat(4 - mod)
  return b
}

/** base64 가 담은 바이트 수 — 디코딩 없이 계산. */
function captchaBase64Bytes(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad)
}

/** 접두어 없는 base64 의 첫 바이트를 풀어 실제 이미지 형식을 알아낸다(못 알아내면 ''). */
function detectHyphenImageMime(b64: string): string {
  let head = ''
  try {
    head = atob(b64.slice(0, 16))
  } catch {
    return ''
  }
  if (head.length >= 8 && head.charCodeAt(0) === 0x89 && head.slice(1, 4) === 'PNG' && head.slice(4, 8) === '\r\n\x1a\n') return 'png'
  if (head.length >= 3 && head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 && head.charCodeAt(2) === 0xff) return 'jpeg'
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.slice(0, 6))) return 'gif'
  if (head.length >= 12 && head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP') return 'webp'
  if (head.length >= 2 && head.slice(0, 2) === 'BM') return 'bmp'
  return ''
}

function bytesToBase64(bin: string): string {
  try {
    return btoa(bin)
  } catch {
    return ''
  }
}

/** 16진수로 온 이미지(짝수 길이, 이미지 표지로 시작)를 base64 로 바꾼다. 아니면 null. */
function hexCaptchaToBase64(raw: string): { b64: string; mime: string } | null {
  const h = raw.replace(/^0x/i, '').replace(/\s+/g, '')
  if (h.length < 200 || h.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(h)) return null
  if (!/^(ffd8ff|89504e47|47494638|52494646|424d)/i.test(h)) return null
  let bin = ''
  for (let i = 0; i < h.length; i += 2) bin += String.fromCharCode(parseInt(h.slice(i, i + 2), 16))
  const b64 = bytesToBase64(bin)
  const mime = b64 ? detectHyphenImageMime(b64) : ''
  return mime ? { b64, mime } : null
}

/** 이미지 표지(매직 바이트)가 시작하는 자리 — 앞 64바이트 안에서 찾는다. 못 찾으면 -1. */
function imageMagicOffset(bin: string): number {
  const max = Math.min(bin.length, 64)
  for (let i = 0; i < max; i += 1) {
    const c = bin.charCodeAt(i)
    if (c === 0xff && bin.charCodeAt(i + 1) === 0xd8 && bin.charCodeAt(i + 2) === 0xff) return i
    if (c === 0x89 && bin.slice(i + 1, i + 4) === 'PNG') return i
    if (bin.slice(i, i + 4) === 'GIF8') return i
  }
  return -1
}

/**
 * 못 알아본 base64 를 한 번 더 풀어 본다.
 *  - double : base64 를 풀었더니 또 base64 글자(/9j/… 또는 iVBOR…)인 경우
 *  - offset : 풀었더니 이미지 앞에 머리 바이트가 몇 개 붙어 있는 경우(그 앞을 잘라 낸다)
 */
function recoverCaptchaBase64(b64: string): { b64: string; mime: string; how: 'double' | 'offset' } | null {
  let bin = ''
  try {
    bin = atob(b64)
  } catch {
    return null
  }
  const inner = bin.trim()
  if (/^(\/9j\/|iVBORw0KGgo|R0lGOD|UklGR|Qk)/.test(inner)) {
    const b = normalizeHyphenBase64(inner)
    const mime = b ? detectHyphenImageMime(b) : ''
    if (mime) return { b64: b, mime, how: 'double' }
  }
  const at = imageMagicOffset(bin)
  if (at > 0) {
    const b = bytesToBase64(bin.slice(at))
    const mime = b ? detectHyphenImageMime(b) : ''
    if (mime) return { b64: b, mime, how: 'offset' }
  }
  return null
}

/** 진단용 — 풀어 낸 첫 4바이트를 16진수로(이미지 형식 표지만 보이고 내용은 알 수 없다). */
function captchaHeadHex(b64: string): string {
  try {
    return Array.from(atob(b64.slice(0, 8)).slice(0, 4), (ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  } catch {
    return 'xx'
  }
}

export interface CaptchaImageMeta {
  field: string
  format: string
  bytes: number
}

export interface CaptchaInspected {
  image: string
  /** 로그·진단용 — 필드 이름 · 형식 · 바이트 수만(원문·base64·개인정보 없음). */
  meta: CaptchaImageMeta
}

function safeCaptchaFieldName(field: unknown): string {
  const s = String(field ?? '').replace(/[^A-Za-z0-9_.]/g, '')
  return s.slice(0, 40) || 'unknown'
}

/** 보안문자 이미지 값 하나를 검사해 data URL 로 정규화하고 안전한 진단 메타를 돌려준다. */
export function inspectCaptchaImage(v: unknown, field = 'captcha_img'): CaptchaInspected {
  const f = safeCaptchaFieldName(field)
  const raw = String(v ?? '').trim()
  if (!raw) return { image: '', meta: { field: f, format: 'empty', bytes: 0 } }
  if (raw.length > HYPHEN_CAPTCHA_MAX_LEN) {
    return { image: '', meta: { field: f, format: 'too_long', bytes: raw.length } }
  }
  const uri = HYPHEN_CAPTCHA_DATA_URI_RE.exec(raw)
  if (uri) {
    const declared = uri[1].toLowerCase() === 'jpg' ? 'jpeg' : uri[1].toLowerCase()
    const b64 = normalizeHyphenBase64(raw.slice(uri[0].length))
    if (!b64) return { image: '', meta: { field: f, format: 'invalid-base64', bytes: raw.length } }
    const bytes = captchaBase64Bytes(b64)
    const detected = detectHyphenImageMime(b64)
    const mime = detected || declared
    const format = detected && detected !== declared ? `data-uri:${mime}(was ${declared})` : `data-uri:${mime}`
    return { image: `data:image/${mime};base64,${b64}`, meta: { field: f, format, bytes } }
  }
  // data:image/svg+xml · http(s):// · javascript: 처럼 다른 스킴은 전부 거부한다.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    const scheme = (raw.slice(0, raw.indexOf(':')).toLowerCase().replace(/[^a-z0-9+.-]/g, '') || 'other').slice(0, 20)
    return { image: '', meta: { field: f, format: `rejected-scheme:${scheme}`, bytes: raw.length } }
  }
  // HTML·JSON 오류 본문은 이미지가 아니다 — 그대로 넣으면 깨진 이미지가 된다.
  if (/^(?:<!doctype|<html|<[a-z][\s\S]*>|\{[\s\S]*\}|\[[\s\S]*\])/i.test(raw)) {
    return { image: '', meta: { field: f, format: 'non-image-text', bytes: raw.length } }
  }
  // 16진수 문자열(ffd8ff… / 89504e47…)로 오는 이미지 — 16진수도 base64 글자라 먼저 본다.
  const hex = hexCaptchaToBase64(raw)
  if (hex) return { image: `data:image/${hex.mime};base64,${hex.b64}`, meta: { field: f, format: `hex:${hex.mime}`, bytes: captchaBase64Bytes(hex.b64) } }
  const b64 = normalizeHyphenBase64(raw)
  if (!b64) return { image: '', meta: { field: f, format: 'invalid-base64', bytes: raw.length } }
  const bytes = captchaBase64Bytes(b64)
  const detected = detectHyphenImageMime(b64)
  if (detected) return { image: `data:image/${detected};base64,${b64}`, meta: { field: f, format: `raw:${detected}`, bytes } }
  // 두 번 base64 로 싸였거나, 이미지 앞에 머리 바이트가 붙어 온 경우를 풀어 본다.
  const recovered = recoverCaptchaBase64(b64)
  if (recovered) {
    return { image: `data:image/${recovered.mime};base64,${recovered.b64}`, meta: { field: f, format: `${recovered.how}:${recovered.mime}`, bytes: captchaBase64Bytes(recovered.b64) } }
  }
  // 못 알아본 형식 — 진단용으로 첫 4바이트만(이미지 형식 표지, 개인정보 아님) 남긴다.
  if (b64.length >= 100) return { image: `data:image/png;base64,${b64}`, meta: { field: f, format: `raw:unknown-long:h=${captchaHeadHex(b64)}`, bytes } }
  return { image: '', meta: { field: f, format: 'raw:unknown-short', bytes } }
}

/**
 * 보안문자 이미지 — 화면에 바로 싣는 data URL 로만 돌려준다.
 *  - 외부 URL(http/https) · javascript: · SVG 등은 거부한다.
 *  - data:image/(png|jpeg|jpg|gif|bmp|webp);base64,... 와 접두어 없는 원본 base64 를 받는다.
 *  - 원본 base64 는 매직 바이트로 실제 형식을 판별해 알맞은 MIME 을 붙인다(JPEG 를 PNG 로 잘못 붙여 깨지는 것 방지).
 *    매직을 못 알아본 원본 base64 는 충분히 길 때만(>=100자) PNG 로 본다.
 */
export function normalizeCaptchaImage(v: unknown): string {
  return inspectCaptchaImage(v).image
}

/** 응답 data 에서 보안문자 이미지가 담긴 필드를 찾는다 — 문서 필드(captcha_img) + 흔한 다른 이름·한 겹 중첩까지. */
export function pickCaptchaImageField(data: unknown): { field: string; value: unknown } {
  const d = asRecord(data)
  const has = (v: unknown): boolean => v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== ''
  for (const k of HYPHEN_CAPTCHA_FIELD_KEYS) {
    if (has(d[k])) return { field: k, value: d[k] }
  }
  for (const k of HYPHEN_CAPTCHA_FIELD_KEYS) {
    const v = d[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = v as Record<string, unknown>
      for (const ik of HYPHEN_CAPTCHA_FIELD_KEYS) {
        if (has(inner[ik])) return { field: `${k}.${ik}`, value: inner[ik] }
      }
    }
  }
  return { field: 'none', value: '' }
}

/** console 에 남길 보안문자 진단 — 필드 이름 · 형식 · 바이트 수만(원문·base64·개인정보 없음). */
export function captchaLogMeta(call: Partial<HyphenCallResult> | null | undefined): CaptchaImageMeta {
  const c = normalizeHyphenCall(call)
  const data = asRecord(asRecord(c.payload).data)
  const picked = pickCaptchaImageField(data)
  if (picked.field === 'none') return { field: 'none', format: 'none', bytes: 0 }
  return inspectCaptchaImage(picked.value, picked.field).meta
}

/** 응답 data 의 세션값(userData) — 문자인증 다음 호출에 그대로 돌려 보낸다. */
export function extractUserData(payload: unknown): string {
  const d = asRecord(asRecord(payload).data)
  return String(d.userData ?? '')
    .trim()
    .slice(0, HYPHEN_USER_DATA_MAX_LEN)
}

export type HyphenSmsClassified =
  | { kind: 'done'; data: Record<string, unknown> }
  | { kind: 'captcha'; captchaImage: string; userData: string; message: string; errCd: string }
  | { kind: 'sms'; userData: string }
  | HyphenErrorClassified

/**
 * 문자인증 응답 판정(요청·보안문자 확인·인증번호 확인 공용).
 *  - 네트워크·HTML·HTTP 오류 → error (공통 분류 그대로)
 *  - 정상 + 진료내역 배열 → done
 *  - 보안문자 이미지가 있으면 → captcha (errMsg 가 있으면 "보안문자 불일치" 안내로 같이 돌려준다)
 *  - 오류 표시(errYn/errMsg) → error (인증번호 불일치 등)
 *  - userData 만 있으면 → sms (문자 발송됨 / 다음 단계는 identityCheck)
 *  - 그 밖에는 오류
 */
export function classifyHyphenSms(
  call: Partial<HyphenCallResult> | null | undefined,
  phase: 'start' | 'captcha' | 'sms'
): HyphenSmsClassified {
  const c = normalizeHyphenCall(call)
  if (c.status === 0) return hyphenError('HYPHEN_NETWORK', HYPHEN_MSG_NETWORK)
  if (c.contentType.includes('html') || !c.isJson) return hyphenError('HYPHEN_HTML_OR_NON_JSON', HYPHEN_MSG_NON_JSON)
  const p = asRecord(c.payload)
  const common = asRecord(p.common)
  const data = asRecord(p.data)
  const errYn = errYes(common.errYn) || errYes(data.errYn) || errYes(p.errYn)
  const errMsg = firstNonEmpty(common.errMsg, data.errMsg, p.errMsg)
  const errCd = firstNonEmpty(common.errCd, data.errCd, p.errCd)
  if (!c.ok || c.status < 200 || c.status >= 300) {
    return hyphenError(
      `HYPHEN_HTTP_${c.status}`,
      hyphenErrorWithDetail(`하이픈 서버가 오류를 반환했습니다. (HTTP ${c.status})`, errCd, errMsg),
      errCd
    )
  }
  const userData = extractUserData(c.payload)
  const list = data.basicMedicalTreatmentInfoList
  if (Array.isArray(list) && !errYn) return { kind: 'done', data }
  const captchaPick = pickCaptchaImageField(data)
  const captchaImage = normalizeCaptchaImage(captchaPick.value)
  if (captchaImage) {
    return {
      kind: 'captcha',
      captchaImage,
      userData,
      message: clipErrMsg(errMsg),
      errCd: clipShort(errCd, 40)
    }
  }
  if (errYn || errMsg) {
    return hyphenError('HYPHEN_ERROR', hyphenErrorWithDetail('하이픈 문자인증에 실패했습니다.', errCd, errMsg), errCd)
  }
  if (userData && phase !== 'sms') return { kind: 'sms', userData }
  if (userData && phase === 'sms') {
    return hyphenError('SMS_NO_RESULT', '아직 인증 결과가 준비되지 않았어요. 잠시 후 다시 시도해 주세요.')
  }
  return hyphenError('NO_CHALLENGE', '하이픈 문자인증 응답이 올바르지 않습니다.')
}

/** 2차(confirm) user-tr-no — 1차에서 two_way 에 저장해 둔 UUID 를 재사용하고, 없거나 이상할 때만 새로 만든다. */
export function reuseUserTrNo(
  twoWay: Record<string, unknown> | null | undefined,
  makeUuid: () => string = () => crypto.randomUUID()
): string {
  const saved = twoWay && typeof twoWay === 'object' ? String((twoWay as Record<string, unknown>).userTrNo ?? '').trim() : ''
  return isUuid(saved) ? saved : makeUuid()
}

// ── 응답 정규화 — 기존 SJ-OS(CODEF) result 형식 ───────────────────────────────
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim())

export function numOf(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const n = Number(str(v).replace(/[^\d.-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

function ymd8(v: unknown): string {
  const d = digits(v)
  return d.length >= 8 ? d.slice(0, 8) : d
}

/** 입원·외래 구분 — 하이픈 inOutpatient 이 코드(1·2·3)면 한글로, 이미 한글이면 그대로. */
export function treatTypeOf(v: unknown): string {
  const s = str(v)
  if (!s) return ''
  if (/입원|외래|응급|약국|퇴원/.test(s)) return s
  const map: Record<string, string> = { '1': '입원', '2': '외래', '3': '응급' }
  return map[s] ?? s
}

/**
 * 하이픈 data → SJ-OS result (CODEF 호환 필드명).
 *  resBasicTreatList / resDetailTreatList / resPrescribeDrugList + source:'hyphen' + extractedAt
 */
export function mapHyphenResult(data: Record<string, unknown>, extractedAt: string = new Date().toISOString()): Record<string, unknown> {
  const basicRaw = Array.isArray(data.basicMedicalTreatmentInfoList) ? (data.basicMedicalTreatmentInfoList as Record<string, unknown>[]) : []
  const detailRaw = Array.isArray(data.detailedMedicalTreatmentInfoList) ? (data.detailedMedicalTreatmentInfoList as Record<string, unknown>[]) : []
  const prescribeRaw = Array.isArray(data.prescriptionFormulationInfoList)
    ? (data.prescriptionFormulationInfoList as Record<string, unknown>[])
    : []

  const resBasicTreatList = basicRaw.map((r) => ({
    resTreatStartDate: ymd8(r.treatmentStartDate),
    resHospitalName: str(r.medicalCenter),
    resDepartment: str(r.diagDept),
    resTreatType: treatTypeOf(r.inOutpatient),
    resDiseaseCode: str(r.primaryDxCode),
    resDiseaseName: str(r.primaryDxName),
    resVisitDays: numOf(r.numberVisitDays),
    resTotalAmount: numOf(r.totalMedicalExpenses),
    resDeductibleAmt: numOf(r.medicalExpensesIPaid),
    resPublicCharge: numOf(r.amtBenefited)
  }))

  const resDetailTreatList = detailRaw.map((r) => ({
    resTreatStartDate: ymd8(r.treatmentStartDate),
    resHospitalName: str(r.medicalCenter),
    resCodeName: str(r.medicalDetails),
    resOneDose: str(r.singleDose),
    resDailyDosesNumber: str(r.singleDoseCount),
    resTotalDosingdays: numOf(r.totalDosingDays)
  }))

  const resPrescribeDrugList = prescribeRaw.map((r) => ({
    resTreatStartDate: ymd8(r.treatmentStartDate),
    resHospitalName: str(r.medicalCenter),
    resTreatType: str(r.prescriptionFilled),
    resDrugName: str(r.medicineName),
    resIngredients: str(r.componentName),
    resOneDose: str(r.singleDose),
    resDailyDosesNumber: str(r.singleDoseCount),
    resTotalDosingdays: numOf(r.totalDosingDays)
  }))

  return {
    resBasicTreatList,
    resDetailTreatList,
    resPrescribeDrugList,
    source: 'hyphen',
    extractedAt,
    diseaseItemYn: 'Y'
  }
}

/** 정규화 결과 요약 — 화면·알림용 건수. */
export function hyphenCounts(result: Record<string, unknown>): { count: number; dxCount: number } {
  const list = Array.isArray(result.resBasicTreatList) ? (result.resBasicTreatList as Record<string, unknown>[]) : []
  return { count: list.length, dxCount: list.filter((r) => str(r.resDiseaseCode)).length }
}

/** 링크당 1차 인증 요청 한도(과금·남용 차단) — 남았으면 true. */
export function canStartAttempt(meta: Record<string, unknown> | null | undefined): boolean {
  const n = Number((meta ?? {}).startCount ?? 0)
  return !Number.isFinite(n) || n < MAX_START_ATTEMPTS
}

/** 시작 시각으로 진행 중을 판정한다 — 표시가 지워지지 않아도 저절로 풀린다. */
function isInFlight(startedAt: unknown, nowMs: number, windowMs: number): boolean {
  const at = Date.parse(str(startedAt))
  return Number.isFinite(at) && Math.abs(nowMs - at) < windowMs
}

/** 이미 보낸 1차 요청이 아직 진행 중인지(request_meta.startingAt). */
export function isStartInFlight(meta: Record<string, unknown> | null | undefined, nowMs: number): boolean {
  return isInFlight((meta ?? {}).startingAt, nowMs, START_IN_FLIGHT_MS)
}

/** 링크당 문자인증 요청(보안문자 받기) 한도 — 남았으면 true. */
export function canSmsStartAttempt(meta: Record<string, unknown> | null | undefined): boolean {
  const n = Number((meta ?? {}).smsStartCount ?? 0)
  return !Number.isFinite(n) || n < MAX_SMS_START_ATTEMPTS
}

/** 이미 보낸 문자인증 요청이 아직 진행 중인지(request_meta.smsStartingAt). */
export function isSmsStartInFlight(meta: Record<string, unknown> | null | undefined, nowMs: number): boolean {
  return isInFlight((meta ?? {}).smsStartingAt, nowMs, START_IN_FLIGHT_MS)
}

/** 문자인증 세션(two_way)에서 보안문자·인증번호 확인을 더 부를 수 있는지. */
export function canSmsConfirmAttempt(twoWay: Record<string, unknown> | null | undefined): boolean {
  return Number((twoWay ?? {}).smsConfirmCount ?? 0) < MAX_SMS_CONFIRM_ATTEMPTS
}

/** 이미 보낸 문자인증 확인이 아직 진행 중인지(two_way.smsConfirmingAt). */
export function isSmsConfirmInFlight(twoWay: Record<string, unknown> | null | undefined, nowMs: number): boolean {
  return isInFlight((twoWay ?? {}).smsConfirmingAt, nowMs, CONFIRM_IN_FLIGHT_MS)
}

/** 문자인증 세션인지 — authMethod 'SMS' · phase(captcha|sms) · userTrNo. 인증번호 단계(sms)는 userData 가 있어야 이어 간다. */
export function isSmsSession(twoWay: Record<string, unknown> | null | undefined): boolean {
  if (!twoWay || typeof twoWay !== 'object') return false
  const t = twoWay as Record<string, unknown>
  if (t.authMethod !== 'SMS' || (t.phase !== 'captcha' && t.phase !== 'sms') || !isUuid(t.userTrNo)) return false
  if (t.phase === 'captcha') return true
  return typeof t.userData === 'string' && t.userData.trim().length > 0
}

/** 이 인증 세션(two_way)에서 2차 확인을 더 부를 수 있는지 — 횟수는 1차를 새로 받을 때만 0으로 돌아간다. */
export function canConfirmAttempt(twoWay: Record<string, unknown> | null | undefined): boolean {
  return Number((twoWay ?? {}).confirmCount ?? 0) < MAX_CONFIRM_ATTEMPTS
}

/** 이미 보낸 2차 확인이 아직 진행 중인지(two_way.confirmingAt). */
export function isConfirmInFlight(twoWay: Record<string, unknown> | null | undefined, nowMs: number): boolean {
  return isInFlight((twoWay ?? {}).confirmingAt, nowMs, CONFIRM_IN_FLIGHT_MS)
}

/** 담당 설계사 알림 문구(기존 웹 푸시 재사용). 고객명 외 개인정보를 넣지 않는다. */
export function hyphenNotifyMessage(kind: 'consent' | 'upload', customerName: string): { title: string; body: string } {
  const name = normalizeName(customerName, '고객')
  if (kind === 'consent') {
    return {
      title: `🔔 ${name}님 심평원 동의 완료!`,
      body: `${name}님이 간편인증으로 심평원 진료내역을 가져오는 데 동의했습니다. 인증이 끝나면 바로 알려 드립니다.`
    }
  }
  return {
    title: `📤 ${name}님 심평원 진료내역 도착 — 상병코드 포함`,
    body: `${name}님의 심평원 진료내역(상병코드 포함)을 간편인증으로 가져왔습니다. 건강기록에서 확인하세요.`
  }
}
