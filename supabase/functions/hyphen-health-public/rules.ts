// SJ INVEST — 하이픈(Hyphen) TR슬림 '내 진료내역 조회(심평원)' 고객 간편인증 공개 링크 공용 규칙
// (Deno 엣지 · node 테스트 겸용)
//
// Deno 전역은 쓰지 않는다(Web Crypto 만 사용) — node --test 에서 그대로 불러 검증한다.
//  - 링크 토큰: 24바이트(48 hex) 랜덤 → sha256(`${id}:${token}`) 해시만 DB에 저장
//  - 링크 유효: 24시간 · 1회용(완료 시 잠금)
//  - 하이픈 요청 본문: POST https://api.hyphen.im/in0165001213
//      loginMethod:'EASY', diseaseItemYn:'Y', sensitiveCondYn:'Y', step 기본 'kakao'
//  - 응답 basicMedicalTreatmentInfoList[] → 기존 SJ-OS(CODEF) 호환 result 로 정규화
//  - 성명·주민등록번호·휴대폰번호는 저장·로그하지 않는다(입력 검증에만 사용)

export const HYPHEN_API_URL = 'https://api.hyphen.im/in0165001213'
export const HYPHEN_LINK_TTL_MS = 24 * 60 * 60 * 1000
export const TOKEN_BYTES = 24
export const MAX_START_ATTEMPTS = 3
export const HYPHEN_DEFAULT_PERIOD_MONTHS = 60
export const HYPHEN_MAX_PERIOD_MONTHS = 60
export const HYPHEN_DEFAULT_STEP = 'kakao'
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

export interface HyphenInput {
  name: string
  ssn1: string
  ssn2: string
  mobileNo: string
  step: string
}

export type HyphenInputResult = { ok: true; value: HyphenInput } | { ok: false; error: string }

/** start/confirm 공통 입력 검증 — 값은 정규화(공백·하이픈 제거)만 하고 그대로 돌려준다(저장 안 함). */
export function validateHyphenInput(raw: Record<string, unknown>): HyphenInputResult {
  const name = normalizeName(raw.name, '')
  if (name.length < 2) return { ok: false, error: '성명을 다시 확인해 주세요.' }
  const ssn1 = digits(raw.ssn1)
  if (!validateSsn1(ssn1)) return { ok: false, error: '주민등록번호 앞 6자리를 다시 확인해 주세요.' }
  const ssn2 = digits(raw.ssn2)
  if (!validateSsn2(ssn2)) return { ok: false, error: '주민등록번호 뒤 7자리를 다시 확인해 주세요.' }
  const mobileNo = digits(raw.mobileNo)
  if (!validateMobile(mobileNo)) return { ok: false, error: '휴대폰번호를 다시 확인해 주세요.' }
  const step = normalizeStep(raw.step)
  if (!step) return { ok: false, error: '간편인증 수단을 다시 골라 주세요.' }
  return { ok: true, value: { name, ssn1, ssn2, mobileNo, step } }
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
}

/**
 * 하이픈 POST /in0165001213 요청 본문.
 *  - loginMethod:'EASY' · diseaseItemYn:'Y'(상병코드) · sensitiveCondYn:'Y'(민감상병) 고정
 *  - 2차 호출(confirm)에만 step_data 를 켠다.
 */
export function buildHyphenBody(input: HyphenBodyInput): Record<string, unknown> {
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

/** 하이픈 키(HYPHEN_USER_ID / HYPHEN_HKEY) 미설정 안내 — 없으면 null. */
export function hyphenConfigError(env: { userId?: string | null; hkey?: string | null }): string | null {
  if ((env.userId ?? '').trim() && (env.hkey ?? '').trim()) return null
  return '하이픈 간편인증 연동 키가 아직 설정되지 않았어요. 담당 설계사에게 알려 주시고, 지금은 [대신 심평원 PDF로 올리기]로 진행해 주세요.'
}

export function extractStepData(payload: unknown): string {
  const p = (payload ?? {}) as { data?: Record<string, unknown> }
  const d = (p.data ?? {}) as Record<string, unknown>
  return String(d.step_data ?? '').trim()
}

export type HyphenStartClassified =
  | { kind: 'ok'; stepData: string }
  | { kind: 'error'; code: string; message: string }

/** 1차 요청(인증 요청) 응답 판정 — step_data 를 받았는지. */
export function classifyHyphenStart(payload: unknown): HyphenStartClassified {
  const p = (payload ?? {}) as { common?: Record<string, unknown>; data?: Record<string, unknown> }
  const common = p.common ?? {}
  const errYn = String(common.errYn ?? '').toUpperCase() === 'Y' || common.errYn === true
  const errMsg = String(common.errMsg ?? p.data?.errMsg ?? '').trim()
  const errCd = String(common.errCd ?? '').trim()
  if (errYn || errMsg) return { kind: 'error', code: errCd || 'HYPHEN_ERROR', message: errMsg || '하이픈 인증 요청에 실패했습니다.' }
  const stepData = extractStepData(payload)
  if (!stepData) return { kind: 'error', code: 'NO_STEP_DATA', message: '하이픈 인증 요청 응답이 올바르지 않습니다.' }
  return { kind: 'ok', stepData }
}

export type HyphenResultClassified =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'waiting'; code: string; message: string }

/**
 * 2차 요청(승인 확인) 응답 판정.
 * 승인 전이면 하이픈이 오류(common.errYn='Y' 등)를 주거나 목록이 비어 있다 → waiting(재시도 안내).
 * basicMedicalTreatmentInfoList 가 배열이면 승인 완료로 본다(빈 배열이면 진료내역 0건).
 */
export function classifyHyphenResult(payload: unknown): HyphenResultClassified {
  const p = (payload ?? {}) as { common?: Record<string, unknown>; data?: Record<string, unknown> }
  const common = p.common ?? {}
  const data = p.data ?? {}
  const errYn = String(common.errYn ?? '').toUpperCase() === 'Y' || common.errYn === true
  const errMsg = String(common.errMsg ?? data.errMsg ?? '').trim()
  const errCd = String(common.errCd ?? '').trim()
  if (!errYn && !errMsg && Array.isArray(data.basicMedicalTreatmentInfoList)) {
    return { kind: 'ok', data }
  }
  return {
    kind: 'waiting',
    code: errCd || 'WAITING',
    message: '아직 인증이 확인되지 않았어요. 카카오톡에서 [확인]을 누른 뒤 다시 눌러 주세요.'
  }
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
