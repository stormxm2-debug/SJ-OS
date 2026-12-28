/**
 * SJ INVEST — 하이픈(Hyphen) 한국신용정보원 '실손형 보장 지급' (in0017000052) 순수 규칙 모듈.
 * 엣지 함수(index.ts)와 단독 테스트가 같이 쓴다.
 *
 *  - 요청 헤더: Content-Type · User-Id(HYPHEN_USER_ID) · Hkey(HYPHEN_HKEY) · user-tr-no(거래고유번호)
 *    · Hyphen-Gustation: 'Y' 는 HYPHEN_USE_TESTBED 가 켜져 있을 때만(운영에서는 넣지 않는다).
 *  - 요청 본문: { userId, userPw } — 고객의 내보험다보여(Credit4U) 아이디·비밀번호. 이 모듈 밖(로그·DB·응답)에 남기지 않는다.
 *  - 응답 정규화: data.list[] → { rows, coNm, goodsNm, polNo, orgnAccdOccrDtm, pmntAmt, dtlPmntList[] } 문자열 필드만 남긴다.
 *  - 오류 판정: 기존 hyphen-health-public 과 같은 방식(네트워크 / HTML·비-JSON / HTTP 오류 / common.errYn·errCd·errMsg).
 *    오류 문구에 고객 아이디·비밀번호가 섞여 오면 '***' 로 가린다.
 */

export const HYPHEN_CREDIT4U_URL = 'https://api.hyphen.im/in0017000052'
export const HYPHEN_ERRMSG_MAX = 200
export const MAX_LIST_ITEMS = 500
export const MAX_DETAIL_ITEMS = 200

/** 화면 안내 문구(공식 계약 아님 — 실손형만 대조됨을 명시). */
export const CREDIT4U_ONLY_NOTICE = '실손형 보장 지급내역만 대조되며, 수술비·진단비·일당 등 정액형은 별도 확인이 필요합니다.'

export const CREDIT4U_MSG_NETWORK = '하이픈 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
export const CREDIT4U_MSG_NON_JSON = '하이픈 서버 연결이 차단되었거나 응답 형식이 올바르지 않습니다.'

/** HYPHEN_USE_TESTBED 값 판정 — hyphen-health-public 과 같은 기준(Y/TRUE/1). 운영에서는 비워 둔다. */
export function isTestbedFlag(v: string | null | undefined): boolean {
  return ['Y', 'TRUE', '1'].includes((v ?? '').trim().toUpperCase())
}

/** 하이픈 키(HYPHEN_USER_ID / HYPHEN_HKEY) 미설정 안내 — 없으면 null. */
export function hyphenConfigError(env: { userId?: string | null; hkey?: string | null }): string | null {
  if ((env.userId ?? '').trim() && (env.hkey ?? '').trim()) return null
  return '하이픈 연동 키가 아직 설정되지 않았습니다. 담당자에게 HYPHEN_USER_ID·HYPHEN_HKEY 시크릿 설정을 요청해 주세요.'
}

/** 하이픈 실손 지급 조회 요청 헤더. Hyphen-Gustation 은 시험 모드일 때만 넣는다. */
export function credit4uHeaders(input: {
  userId: string
  hkey: string
  userTrNo?: string
  useTestbed?: boolean
}): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Id': input.userId,
    Hkey: input.hkey
  }
  const tr = (input.userTrNo ?? '').trim()
  if (tr) h['user-tr-no'] = tr
  if (input.useTestbed) h['Hyphen-Gustation'] = 'Y'
  return h
}

export interface Credit4uInput {
  userId: string
  userPw: string
}

export type Credit4uInputResult = { ok: true; value: Credit4uInput } | { ok: false; error: string }

/** 요청 본문 검증 — 오류 문구에 입력값을 되풀이하지 않는다. */
export function validateCredit4uInput(raw: Record<string, unknown>): Credit4uInputResult {
  const userId = typeof raw.userId === 'string' ? raw.userId.trim() : ''
  const userPw = typeof raw.userPw === 'string' ? raw.userPw : ''
  if (!userId) return { ok: false, error: '내보험다보여 아이디를 입력해 주세요.' }
  if (!userPw.trim()) return { ok: false, error: '내보험다보여 비밀번호를 입력해 주세요.' }
  if (userId.length > 100) return { ok: false, error: '아이디가 너무 깁니다. 다시 확인해 주세요.' }
  if (userPw.length > 200) return { ok: false, error: '비밀번호가 너무 깁니다. 다시 확인해 주세요.' }
  return { ok: true, value: { userId, userPw } }
}

/** 문자열 안에 섞여 온 고객 아이디·비밀번호를 '***' 로 가린다. */
export function redactSecrets(text: string, secrets?: (string | null | undefined)[]): string {
  let out = String(text ?? '')
  for (const s of secrets ?? []) {
    const v = String(s ?? '')
    if (v.length >= 2) out = out.split(v).join('***')
  }
  return out
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function firstNonEmpty(...values: unknown[]): string {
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

function clipText(v: unknown, max = 120): string {
  if (v === null || v === undefined) return ''
  return String(v)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

// ── 응답 정규화 ───────────────────────────────────────────────────────────────

export interface Credit4uPayoutDetail {
  rows: string
  pmntDt: string
  pmntClass: string
  pmntResnNm: string
  pmntJgmnRstNm: string
  pmntAmt: string
}

export interface Credit4uPayoutRecord {
  rows: string
  coNm: string
  goodsNm: string
  polNo: string
  orgnAccdOccrDtm: string
  pmntAmt: string
  dtlPmntList: Credit4uPayoutDetail[]
}

/** data.list[] 를 화면·대조에 필요한 문자열 필드만 담아 정규화한다(자격증명·기타 필드는 버린다). */
export function normalizeCredit4uList(payload: unknown): Credit4uPayoutRecord[] {
  const p = asRecord(payload)
  const data = asRecord(p.data)
  const list = data.list
  if (!Array.isArray(list)) return []
  const out: Credit4uPayoutRecord[] = []
  for (const item of list.slice(0, MAX_LIST_ITEMS)) {
    const r = asRecord(item)
    if (Object.keys(r).length === 0) continue
    const detailsRaw = Array.isArray(r.dtlPmntList) ? r.dtlPmntList.slice(0, MAX_DETAIL_ITEMS) : []
    const details: Credit4uPayoutDetail[] = []
    for (const d of detailsRaw) {
      const dr = asRecord(d)
      if (Object.keys(dr).length === 0) continue
      details.push({
        rows: clipText(dr.rows, 120),
        pmntDt: clipText(dr.pmntDt, 40),
        pmntClass: clipText(dr.pmntClass, 60),
        pmntResnNm: clipText(dr.pmntResnNm, 120),
        pmntJgmnRstNm: clipText(dr.pmntJgmnRstNm, 120),
        pmntAmt: clipText(dr.pmntAmt, 40)
      })
    }
    out.push({
      rows: clipText(r.rows, 120),
      coNm: clipText(r.coNm, 120),
      goodsNm: clipText(r.goodsNm, 200),
      polNo: clipText(r.polNo, 80),
      orgnAccdOccrDtm: clipText(r.orgnAccdOccrDtm, 40),
      pmntAmt: clipText(r.pmntAmt, 40),
      dtlPmntList: details
    })
  }
  return out
}

export function countPayoutDetails(payouts: Credit4uPayoutRecord[]): number {
  return payouts.reduce((sum, p) => sum + (Array.isArray(p.dtlPmntList) ? p.dtlPmntList.length : 0), 0)
}

// ── 응답 판정 ─────────────────────────────────────────────────────────────────

export interface Credit4uCallResult {
  ok: boolean
  status: number
  contentType: string
  isJson: boolean
  jsonError: string
  payload: unknown
}

export type Credit4uClassified =
  | { kind: 'ok'; payouts: Credit4uPayoutRecord[]; entryCount: number; detailCount: number }
  | { kind: 'error'; code: string; message: string; errCd: string }

function normalizeCall(call: Partial<Credit4uCallResult> | null | undefined): Credit4uCallResult {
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

function clipShort(v: unknown, max = 40): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max)
}

/** console.error 에 남길 안전한 진단 필드 — 응답 본문·errMsg·고객 아이디·비밀번호·하이픈 키는 담지 않는다. */
export function credit4uLogMeta(
  call: Partial<Credit4uCallResult> | null | undefined,
  code: string,
  errCd = ''
): { code: string; status: number; contentType: string; errCd: string; topKeys: string[]; dataKeys: string[] } {
  const c = normalizeCall(call)
  const p = asRecord(c.payload)
  return {
    code: clipShort(code, 40),
    status: c.status,
    contentType: c.contentType.includes('html') ? 'html' : c.isJson ? 'json' : !c.contentType ? 'empty' : 'other',
    errCd: clipShort(errCd, 40),
    topKeys: Object.keys(p).slice(0, 12),
    dataKeys: Object.keys(asRecord(p.data)).slice(0, 12)
  }
}

/**
 * 하이픈 실손 지급 조회 응답 판정.
 *  - 네트워크 실패 / HTML(WAF 차단)·비-JSON / HTTP 오류 / common.errYn·errMsg → error(코드·안내)
 *  - 정상 → data.list 를 정규화해 ok 로 돌려준다(목록이 없으면 0건).
 *  - opts.secrets(고객 아이디·비밀번호)는 오류 문구에 섞여 왔을 때 가리기 위해서만 쓴다.
 */
export function classifyCredit4uPayout(
  call: Partial<Credit4uCallResult> | null | undefined,
  opts?: { secrets?: (string | null | undefined)[] }
): Credit4uClassified {
  const c = normalizeCall(call)
  const secrets = opts?.secrets ?? []
  const fail = (code: string, message: string, errCd = ''): Credit4uClassified => ({
    kind: 'error',
    code,
    message: redactSecrets(message, secrets),
    errCd: clipShort(errCd, 40)
  })
  if (c.status === 0) return fail('HYPHEN_NETWORK', CREDIT4U_MSG_NETWORK)
  if (c.contentType.includes('html') || !c.isJson) return fail('HYPHEN_HTML_OR_NON_JSON', CREDIT4U_MSG_NON_JSON)
  const p = asRecord(c.payload)
  const common = asRecord(p.common)
  const data = asRecord(p.data)
  const errYn = errYes(common.errYn) || errYes(data.errYn) || errYes(p.errYn)
  const errMsg = firstNonEmpty(common.errMsg, data.errMsg, p.errMsg)
  const errCd = firstNonEmpty(common.errCd, data.errCd, p.errCd)
  const detail = redactSecrets(clipText(errMsg, HYPHEN_ERRMSG_MAX), secrets)
  const tail = [clipShort(errCd, 40) ? `[${clipShort(errCd, 40)}]` : '', detail].filter(Boolean).join(' ')
  if (!c.ok || c.status < 200 || c.status >= 300) {
    const prefix = `하이픈 지급내역 조회가 실패했습니다. (HTTP ${c.status})`
    return fail(`HYPHEN_HTTP_${c.status}`, tail ? `${prefix} ${tail}` : prefix, errCd)
  }
  if (errYn || errMsg) {
    const prefix = '실손 지급내역 조회에 실패했습니다.'
    return fail('HYPHEN_ERROR', tail ? `${prefix} ${tail}` : prefix, errCd)
  }
  const payouts = normalizeCredit4uList(p)
  return {
    kind: 'ok',
    payouts,
    entryCount: payouts.length,
    detailCount: countPayoutDetails(payouts)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 내보험다보여(Credit4U) 아이디 찾기 · 비밀번호 찾기 (하이픈 in0017000779 / in0017000780)
//
//  - 공식 문서(하이픈 API 문서 · 세종님 캡처 2026-12-26):
//      아이디 찾기   POST https://api.hyphen.im/in0017000779  step init → captcha → sms
//      비밀번호 찾기 POST https://api.hyphen.im/in0017000780  step init → captcha → sms → change
//  - 헤더는 실손 지급 조회(credit4uHeaders)와 같다(Content-Type · User-Id · Hkey · user-tr-no · 시험모드 Hyphen-Gustation).
//  - 단계 사이 값(step_data · proxy · user-tr-no)은 응답으로 돌려주고 다음 요청에 그대로 이어 보낸다(서버 저장 없음).
//  - 성명 · 생년월일 · 성별 · 휴대폰번호 · 아이디 · 임시비번 · 새 비밀번호 · 보안문자/인증번호 · step_data · proxy 는
//    로그·응답 메시지·저장소 어디에도 남기지 않는다(오류 문구에 섞여 오면 '***' 로 가린다).
// ─────────────────────────────────────────────────────────────────────────────

export const HYPHEN_FIND_ID_URL = 'https://api.hyphen.im/in0017000779'
export const HYPHEN_FIND_PW_URL = 'https://api.hyphen.im/in0017000780'

export type RecoveryAction = 'find_id' | 'find_pw'
export type RecoveryStep = 'init' | 'captcha' | 'sms' | 'change'
export type RecoveryAuthType = 'mobile' | 'app'
export type RecoverySendMethod = 'mobile' | 'email'
export type RecoveryMobileCo = 'SKT' | 'KTF' | 'LGT' | 'SKM' | 'KTM' | 'LGM'
export type RecoveryNextStep = 'captcha' | 'sms' | 'change' | 'done'

/** 통신사 코드 — 문서상 SKT/KTF/LGT/SKM/KTM/LGM (KT·LG 가 아니라 KTF·LGT). */
export const RECOVERY_MOBILE_COS: readonly RecoveryMobileCo[] = ['SKT', 'KTF', 'LGT', 'SKM', 'KTM', 'LGM']

/** 화면에서 쓰는 통신사 선택지 — 값은 문서 코드, 라벨만 알기 쉽게. */
export const RECOVERY_MOBILE_CO_OPTIONS: ReadonlyArray<{ value: RecoveryMobileCo; label: string }> = [
  { value: 'SKT', label: 'SKT' },
  { value: 'KTF', label: 'KT' },
  { value: 'LGT', label: 'LG U+' },
  { value: 'SKM', label: 'SKT 알뜰폰' },
  { value: 'KTM', label: 'KT 알뜰폰' },
  { value: 'LGM', label: 'LG U+ 알뜰폰' }
]

const MOBILE_CO_ALIASES: Record<string, RecoveryMobileCo> = {
  SKT: 'SKT',
  SK: 'SKT',
  'SK텔레콤': 'SKT',
  SKT알뜰폰: 'SKM',
  SK알뜰폰: 'SKM',
  SKM: 'SKM',
  KTF: 'KTF',
  KT: 'KTF',
  KTF알뜰폰: 'KTM',
  KT알뜰폰: 'KTM',
  KTM: 'KTM',
  LGT: 'LGT',
  LG: 'LGT',
  LGU: 'LGT',
  'LGU+': 'LGT',
  'LG+': 'LGT',
  LG유플러스: 'LGT',
  LGM: 'LGM',
  LG알뜰폰: 'LGM',
  'LGU+알뜰폰': 'LGM',
  LGU알뜰폰: 'LGM'
}

/** 통신사 입력 정규화 — SKT/KTF/LGT/SKM/KTM/LGM 만 돌려주고 나머지는 null (KT·LG·LGU+ 같은 표기도 문서 코드로). */
export function normalizeMobileCo(v: unknown): RecoveryMobileCo | null {
  const key = String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
  return MOBILE_CO_ALIASES[key] ?? null
}

/** 본인인증 방식 — 'mobile'(문자 SMS) | 'app'(PASS). 문서 외 표기도 받아 준다. */
export function normalizeAuthType(v: unknown): RecoveryAuthType | null {
  const key = String(v ?? '').trim().toLowerCase()
  if (key === 'mobile' || key === 'sms' || key === '문자') return 'mobile'
  if (key === 'app' || key === 'pass') return 'app'
  return null
}

/** 발송 방법 — 'mobile'(휴대폰) | 'email'(이메일). */
export function normalizeSendMethod(v: unknown): RecoverySendMethod | null {
  const key = String(v ?? '').trim().toLowerCase()
  if (key === 'mobile' || key === 'sms' || key === '휴대폰') return 'mobile'
  if (key === 'email' || key === '이메일') return 'email'
  return null
}

/** 생년월일 8자리(YYYYMMDD) — 구분자를 지우고 실제 달력 날짜인지 확인한다. */
export function normalizeBirth(v: unknown): string {
  const d = String(v ?? '').replace(/[^0-9]/g, '')
  if (!/^\d{8}$/.test(d)) return ''
  const y = Number(d.slice(0, 4))
  const m = Number(d.slice(4, 6))
  const day = Number(d.slice(6, 8))
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || day < 1 || day > 31) return ''
  const dt = new Date(Date.UTC(y, m - 1, day))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== day) return ''
  return d
}

/** 휴대폰번호 — 숫자만 남겨 10~11자리(01로 시작)인지 확인한다. 잘못되면 빈 문자열. */
export function normalizeMobileNo(v: unknown): string {
  let d = String(v ?? '').replace(/[^0-9]/g, '')
  if (/^10\d{8}$/.test(d)) d = `0${d}`
  return /^01\d{8,9}$/.test(d) ? d : ''
}

/** 단계 사이 거래고유번호(user-tr-no 헤더) — 이전 응답에서 받은 값이 안전한 형식이면 그대로, 아니면 새 UUID. */
export function recoveryUserTrNo(raw: unknown, makeUuid: () => string = () => crypto.randomUUID()): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  return /^[A-Za-z0-9_-]{8,80}$/.test(s) ? s : makeUuid()
}

function recoveryStr(v: unknown, max: number): string {
  const s = typeof v === 'string' ? v.trim() : ''
  return s.length > max ? '' : s
}

/** 다음 단계 — init→captcha→sms→(비밀번호 찾기만 change)→done. */
export function nextRecoveryStep(action: RecoveryAction, step: RecoveryStep): RecoveryNextStep {
  if (step === 'init') return 'captcha'
  if (step === 'captcha') return 'sms'
  if (step === 'sms') return action === 'find_pw' ? 'change' : 'done'
  return 'done'
}

export interface PreparedRecoveryRequest {
  action: RecoveryAction
  url: string
  step: RecoveryStep
  next: RecoveryNextStep
  /** 하이픈으로 보낼 본문(허용된 필드만) */
  body: Record<string, string>
  /** user-tr-no 헤더 값(이전 응답에서 이어받았거나 새 UUID) */
  userTrNo: string
  /** 오류 문구에 섞여 오면 가릴 값들(성명·생년월일·휴대폰·아이디·비밀번호·보안문자/인증번호·step_data·proxy) */
  secrets: string[]
}

export type PreparedRecoveryResult = { ok: true; value: PreparedRecoveryRequest } | { ok: false; code: string; error: string }

const RECOVERY_STEP_DATA_MAX = 4000
const RECOVERY_PROXY_MAX = 4000
const RECOVERY_STEP_INPUT_MAX = 60
const RECOVERY_PW_MAX = 200
const RECOVERY_USER_ID_MAX = 100

export const RECOVERY_MSG_NEED_FRESH = '보안문자 응답 정보가 없습니다. 처음부터 다시 시도해 주세요.'

/**
 * 아이디 찾기 · 비밀번호 찾기 요청 본문 검증·조립.
 *  - 오류 문구에 입력값(성명·생년월일·휴대폰·비밀번호·보안문자 등)을 되풀이하지 않는다.
 *  - 본문에는 문서에 있는 필드만 담는다.
 *      · 항상: step · userName · birth · gender · mobileCo · authType
 *      · captcha: mobileNo · step_data · step_input · proxy
 *      · sms: step_data · step_input(문자 인증일 때 필수) · proxy · sendMethod · (find_pw) userId
 *      · change: userId · tmpPw · userPw · proxy · (있으면) step_data
 */
export function buildRecoveryRequest(
  action: RecoveryAction,
  raw: Record<string, unknown>,
  makeUuid: () => string = () => crypto.randomUUID()
): PreparedRecoveryResult {
  const fail = (error: string, code = 'INPUT_INVALID'): PreparedRecoveryResult => ({ ok: false, code, error })
  const steps: RecoveryStep[] = action === 'find_pw' ? ['init', 'captcha', 'sms', 'change'] : ['init', 'captcha', 'sms']
  const step = String(raw.step ?? '').trim().toLowerCase() as RecoveryStep
  if (!steps.includes(step)) return fail('요청 단계가 올바르지 않습니다.')

  const userName = typeof raw.userName === 'string' ? raw.userName.trim() : ''
  if (!userName) return fail('성명을 입력해 주세요.')
  if (userName.length > 40) return fail('성명이 너무 깁니다. 다시 확인해 주세요.')

  const birth = normalizeBirth(raw.birth)
  if (!birth) return fail('생년월일 8자리(YYYYMMDD)를 확인해 주세요.')

  const gender = String(raw.gender ?? '').trim()
  if (!/^[1-9]$/.test(gender)) return fail('성별(주민번호 뒷자리 첫 번째 자리) 1자리를 선택해 주세요.')

  const mobileCo = normalizeMobileCo(raw.mobileCo)
  if (!mobileCo) return fail('통신사를 선택해 주세요.')

  const authType = normalizeAuthType(raw.authType)
  if (!authType) return fail('본인인증 방식(SMS 또는 PASS)을 선택해 주세요.')

  const body: Record<string, string> = { step, userName, birth, gender, mobileCo, authType }
  const secrets: string[] = [userName, birth, gender]

  if (step === 'captcha') {
    const mobileNo = normalizeMobileNo(raw.mobileNo)
    if (!mobileNo) return fail('휴대폰번호를 확인해 주세요.')
    const stepData = recoveryStr(raw.step_data, RECOVERY_STEP_DATA_MAX)
    const proxy = recoveryStr(raw.proxy, RECOVERY_PROXY_MAX)
    if (!stepData || !proxy) return fail(RECOVERY_MSG_NEED_FRESH)
    const stepInput = recoveryStr(raw.step_input, RECOVERY_STEP_INPUT_MAX)
    if (!stepInput) return fail('보안문자를 입력해 주세요.')
    body.mobileNo = mobileNo
    body.step_data = stepData
    body.step_input = stepInput
    body.proxy = proxy
    secrets.push(mobileNo, stepData, stepInput, proxy)
  } else if (step === 'sms') {
    const stepData = recoveryStr(raw.step_data, RECOVERY_STEP_DATA_MAX)
    const proxy = recoveryStr(raw.proxy, RECOVERY_PROXY_MAX)
    if (!stepData || !proxy) return fail(RECOVERY_MSG_NEED_FRESH)
    const stepInput = recoveryStr(raw.step_input, RECOVERY_STEP_INPUT_MAX)
    if (!stepInput && authType === 'mobile') return fail('인증번호를 입력해 주세요.')
    const sendMethod = normalizeSendMethod(raw.sendMethod)
    if (!sendMethod) return fail('발송 방법(휴대폰 또는 이메일)을 선택해 주세요.')
    body.step_data = stepData
    if (stepInput) body.step_input = stepInput
    body.proxy = proxy
    body.sendMethod = sendMethod
    secrets.push(stepData, stepInput, proxy)
    if (action === 'find_pw') {
      const userId = recoveryStr(raw.userId, RECOVERY_USER_ID_MAX)
      if (!userId) return fail('내보험다보여 아이디를 입력해 주세요.')
      body.userId = userId
      secrets.push(userId)
    }
  } else if (step === 'change') {
    const userId = recoveryStr(raw.userId, RECOVERY_USER_ID_MAX)
    if (!userId) return fail('내보험다보여 아이디를 입력해 주세요.')
    const tmpPw = typeof raw.tmpPw === 'string' ? raw.tmpPw : ''
    const userPw = typeof raw.userPw === 'string' ? raw.userPw : ''
    if (!tmpPw.trim()) return fail('임시비밀번호를 입력해 주세요.')
    if (tmpPw.length > RECOVERY_PW_MAX) return fail('임시비밀번호가 너무 깁니다. 다시 확인해 주세요.')
    if (!userPw.trim()) return fail('새 비밀번호를 입력해 주세요.')
    if (userPw.length > RECOVERY_PW_MAX) return fail('새 비밀번호가 너무 깁니다. 다시 확인해 주세요.')
    const proxy = recoveryStr(raw.proxy, RECOVERY_PROXY_MAX)
    if (!proxy) return fail(RECOVERY_MSG_NEED_FRESH)
    const stepData = recoveryStr(raw.step_data, RECOVERY_STEP_DATA_MAX)
    body.userId = userId
    body.tmpPw = tmpPw
    body.userPw = userPw
    body.proxy = proxy
    if (stepData) body.step_data = stepData
    secrets.push(userId, tmpPw, userPw, proxy, stepData)
  }

  return {
    ok: true,
    value: {
      action,
      url: action === 'find_pw' ? HYPHEN_FIND_PW_URL : HYPHEN_FIND_ID_URL,
      step,
      next: nextRecoveryStep(action, step),
      body,
      userTrNo: recoveryUserTrNo(raw.userTrNo, makeUuid),
      secrets: secrets.filter(Boolean)
    }
  }
}

// ── 응답 판정 ─────────────────────────────────────────────────────────────────

export interface RecoveryCallResult extends Credit4uCallResult {}

const RECOVERY_CAPTCHA_MAX = 120_000
const RECOVERY_CAPTCHA_DATA_URI_RE = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i

/** base64 정리 — 줄바꿈·공백 제거, URL-safe(-_)를 표준(+/)로, 빠진 패딩(=) 채움. 형식이 깨졌으면 ''. */
function normalizeRecoveryBase64(raw: string): string {
  let b = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!b || !/^[A-Za-z0-9+/]+={0,2}$/.test(b)) return ''
  b = b.replace(/=+$/, '')
  const mod = b.length % 4
  if (mod === 1) return ''
  if (mod) b += '='.repeat(4 - mod)
  return b
}

/** 접두어 없는 원본 base64 의 매직 바이트로 이미지 형식을 알아낸다(못 알아내면 ''). */
function detectRecoveryImageMime(b64: string): string {
  if (b64.startsWith('iVBORw0KGgo')) return 'png'
  if (b64.startsWith('/9j/')) return 'jpeg'
  if (b64.startsWith('R0lGOD')) return 'gif'
  if (b64.startsWith('UklGR')) return 'webp'
  if (b64.startsWith('Qk')) return 'bmp'
  return ''
}

/**
 * 보안문자 이미지 — 화면에 바로 싣는 data URL 로만 돌려준다.
 *  - 외부 URL(http/https) · javascript: · SVG 등은 거부한다.
 *  - data:image/(png|jpeg|jpg|gif|bmp|webp);base64,... 와 접두어 없는 원본 base64 를 받는다.
 *  - 원본 base64 는 매직 바이트로 실제 형식을 판별해 알맞은 MIME 을 붙인다(JPEG 를 PNG 로 잘못 붙여 깨지는 것 방지).
 *    매직을 못 알아본 원본 base64 는 충분히 길 때만(>=100자) PNG 로 본다.
 */
export function normalizeRecoveryCaptchaImage(v: unknown): string {
  const s = String(v ?? '').trim()
  if (!s || s.length > RECOVERY_CAPTCHA_MAX) return ''
  const uri = RECOVERY_CAPTCHA_DATA_URI_RE.exec(s)
  if (uri) {
    const mimeRaw = uri[1].toLowerCase()
    const mime = mimeRaw === 'jpg' ? 'jpeg' : mimeRaw
    const b64 = normalizeRecoveryBase64(s.slice(uri[0].length))
    if (!b64) return ''
    return `data:image/${mime};base64,${b64}`
  }
  // data:image/svg+xml · http(s):// · javascript: 처럼 다른 스킴은 전부 거부한다.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return ''
  const b64 = normalizeRecoveryBase64(s)
  if (!b64) return ''
  const detected = detectRecoveryImageMime(b64)
  if (detected) return `data:image/${detected};base64,${b64}`
  if (b64.length >= 100) return `data:image/png;base64,${b64}`
  return ''
}

export interface RecoveryChallenge {
  stepData: string
  proxy: string
  captchaImage: string
}

export type RecoveryClassified =
  | {
      kind: 'ok'
      stepData: string
      proxy: string
      captchaImage: string
      /** 아이디 찾기 최종 단계 응답에 아이디가 함께 온 경우에만(문서에 없는 선택 필드) */
      foundId: string
      /** 하이픈이 안내 문구를 돌려준 경우(보통 빈 문자열 · 중간 성공 안내는 정제한 errMsg) */
      message: string
      errCd: string
    }
  | { kind: 'error'; code: string; message: string; errCd: string; challenge: RecoveryChallenge }

/** 하이픈이 실패가 아니라 다음 단계 진행 안내(errYn:'Y' + errCd)로 돌려주는 중간 성공 코드. */
export const RECOVERY_INTERMEDIATE_INIT_CODE = 'L0002-100'
/** 실패를 뜻하는 문구 — 이런 낱말이 하나라도 있으면 중간 성공으로 보지 않는다. */
const RECOVERY_FAILURE_MSG_RE =
  /(불일치|일치하지|틀렸|틀림|오류|실패|잘못|만료|초과|없는|없습니다|미일치|재시도|않|되지|불가|거부|차단|제한|잠김|invalid|fail|error|mismatch|wrong|expired|denied)/i
/** init 응답이 '캡차·본인인증 요청 완료' 처럼 다음 단계(보안문자)를 안내하는 문구. */
const RECOVERY_CHALLENGE_ISSUED_RE =
  /(캡차\s*인증?\s*요청\s*완료|본인\s*인증\s*요청\s*완료|보안\s*문자\s*(?:요청|발급)\s*완료|캡차\s*(?:요청|발급)\s*완료|요청\s*완료|발급\s*완료|인증번호\s*발송)/i
/** captcha 응답이 '본인인증 요청 완료 · 인증번호 발송' 처럼 다음 단계(sms)를 안내하는 문구. */
const RECOVERY_NEXT_STAGE_RE =
  /(요청\s*완료|인증\s*완료|발송\s*완료|전송\s*완료|인증번호\s*발송|발송되었|전송되었|요청되었)/i

/**
 * errYn:'Y' + errCd/errMsg 가 '실패'가 아니라 다음 단계 진행 안내인지 판단한다.
 *  - init: errCd === 'L0002-100'(캡차인증 요청 완료) 또는 캡차 요청 완료 안내 + 실제 보안문자/step_data 가 있을 때만.
 *  - captcha: 요청 완료 · 인증번호 발송 안내 + 다음 step_data 가 있을 때만.
 *  - 불일치·오류·실패·틀림 같은 실패 문구가 있으면 언제나 false(진짜 오류).
 */
export function isRecoveryIntermediateSuccess(
  step: RecoveryStep,
  errCd: string,
  errMsg: string,
  challenge: { stepData: string; proxy: string; captchaImage: string }
): boolean {
  if (step !== 'init' && step !== 'captcha') return false
  const msg = String(errMsg ?? '').trim()
  if (RECOVERY_FAILURE_MSG_RE.test(msg)) return false
  if (step === 'init') {
    const issued = errCd === RECOVERY_INTERMEDIATE_INIT_CODE || RECOVERY_CHALLENGE_ISSUED_RE.test(msg)
    return issued && Boolean(challenge.stepData || challenge.captchaImage)
  }
  return Boolean(challenge.stepData) && RECOVERY_NEXT_STAGE_RE.test(msg)
}

/**
 * 아이디 찾기 · 비밀번호 찾기 응답 판정 — hyphen-health-public 과 같은 진단 코드.
 *  - 네트워크 / HTML(WAF 차단)·비-JSON → HYPHEN_NETWORK · HYPHEN_HTML_OR_NON_JSON
 *  - HTTP 오류 → HYPHEN_HTTP_<status>, common.errYn·errMsg → HYPHEN_ERROR
 *  - 보안문자 오답처럼 새 보안문자가 같이 오면 challenge 에 담아 돌려준다(화면이 바로 다시 물을 수 있게).
 *  - init·captcha 단계인데 step_data 도 보안문자도 없으면 NO_STEP_DATA.
 *  - opts.secrets 는 오류 문구에 섞여 온 개인정보를 가리기 위해서만 쓴다.
 */
export function classifyRecovery(
  call: Partial<Credit4uCallResult> | null | undefined,
  opts: { action: RecoveryAction; step: RecoveryStep; secrets?: (string | null | undefined)[] }
): RecoveryClassified {
  const c = normalizeCall(call)
  const secrets = opts?.secrets ?? []
  const label = opts.action === 'find_pw' ? '비밀번호 찾기' : '아이디 찾기'
  const empty: RecoveryChallenge = { stepData: '', proxy: '', captchaImage: '' }
  const fail = (code: string, message: string, errCd = '', challenge: RecoveryChallenge = empty): RecoveryClassified => ({
    kind: 'error',
    code,
    message: redactSecrets(message, secrets),
    errCd: clipShort(errCd, 40),
    challenge
  })
  if (c.status === 0) return fail('HYPHEN_NETWORK', CREDIT4U_MSG_NETWORK)
  if (c.contentType.includes('html') || !c.isJson) return fail('HYPHEN_HTML_OR_NON_JSON', CREDIT4U_MSG_NON_JSON)
  const p = asRecord(c.payload)
  const common = asRecord(p.common)
  const data = asRecord(p.data)
  const errYn = errYes(common.errYn) || errYes(data.errYn) || errYes(p.errYn)
  const errMsg = firstNonEmpty(common.errMsg, data.errMsg, p.errMsg)
  const errCd = firstNonEmpty(common.errCd, data.errCd, p.errCd)
  const stepData = recoveryStr(data.step_data, RECOVERY_STEP_DATA_MAX)
  const proxy = recoveryStr(data.proxy, RECOVERY_PROXY_MAX)
  const captchaImage = normalizeRecoveryCaptchaImage(data.captcha_img)
  const foundId = opts.action === 'find_id' && opts.step === 'sms' ? recoveryStr(data.userId, RECOVERY_USER_ID_MAX) : ''
  const challenge: RecoveryChallenge = { stepData, proxy, captchaImage }
  const detail = redactSecrets(clipText(errMsg, HYPHEN_ERRMSG_MAX), secrets)
  const tail = [clipShort(errCd, 40) ? `[${clipShort(errCd, 40)}]` : '', detail].filter(Boolean).join(' ')
  if (!c.ok || c.status < 200 || c.status >= 300) {
    const prefix = `하이픈 ${label} 요청이 실패했습니다. (HTTP ${c.status})`
    return fail(`HYPHEN_HTTP_${c.status}`, tail ? `${prefix} ${tail}` : prefix, errCd)
  }
  if (
    (errYn || errMsg || errCd) &&
    isRecoveryIntermediateSuccess(opts.step, clipShort(errCd, 40), errMsg, challenge)
  ) {
    // 예: init → L0002-100 '캡차인증 요청 완료' + captcha_img·step_data — 실패가 아니라 보안문자 단계로 넘어간 성공 응답.
    return { kind: 'ok', stepData, proxy, captchaImage, foundId, message: detail, errCd: clipShort(errCd, 40) }
  }
  if (errYn || errMsg) {
    const prefix = `${label}에 실패했습니다.`
    return fail('HYPHEN_ERROR', tail ? `${prefix} ${tail}` : prefix, errCd, challenge)
  }
  if ((opts.step === 'init' || opts.step === 'captcha') && !stepData && !captchaImage) {
    return fail('NO_STEP_DATA', '하이픈 응답에 다음 단계 정보가 없습니다. 잠시 후 다시 시도해 주세요.', errCd)
  }
  return { kind: 'ok', stepData, proxy, captchaImage, foundId, message: '', errCd: '' }
}

/** console.error 에 남길 안전한 진단 필드 — 응답 본문·errMsg·개인정보·하이픈 키는 담지 않는다. */
export function recoveryLogMeta(
  call: Partial<Credit4uCallResult> | null | undefined,
  action: RecoveryAction,
  step: RecoveryStep,
  code: string,
  errCd = ''
): { action: string; step: string; code: string; status: number; contentType: string; errCd: string; topKeys: string[]; dataKeys: string[] } {
  const base = credit4uLogMeta(call, code, errCd)
  return { action: clipShort(action, 10), step: clipShort(step, 10), ...base }
}
