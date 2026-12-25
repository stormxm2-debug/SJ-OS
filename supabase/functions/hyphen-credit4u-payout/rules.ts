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
