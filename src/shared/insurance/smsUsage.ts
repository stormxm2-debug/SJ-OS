/**
 * 회원별 SMS/LMS 발송 사용량·월 예상 비용 원장 공용 규칙 (화면 · 엣지 함수 · 테스트 공용).
 *
 * 원장 표: public.staff_sms_usage_logs (supabase/migrations/20261227_staff_sms_usage_logs.sql)
 *  - send-hira-link-sms 엣지 함수가 솔라피 발송 성공(messageId/groupId) 뒤 1행을 service_role 로 넣는다.
 *  - 저장은 최소한만: staff_id·kind·msg_type·unit_cost(보낸 시점 단가 스냅샷)·masked_phone(010-****-1234)·
 *    provider_message_id·created_at. 번호 원문·토큰·고객 이름은 넣지 않는다.
 *  - 금액은 **예상 참고치**다. 기본 단가 SMS 20원 / LMS 50원(추정치)이고 Edge Function 시크릿
 *    SOLAPI_SMS_UNIT_COST · SOLAPI_LMS_UNIT_COST 로 바꿀 수 있다. 실제 청구는 솔라피 정산 내역 기준.
 *
 * 월 경계는 한국 시간(Asia/Seoul, UTC+9) 기준이다. (YYYY-MM)
 *
 * 엣지 함수(supabase/functions/send-hira-link-sms/index.ts)가 이 파일을 그대로 import 한다
 * (src/shared/insurance/*.ts 를 쓰는 send-claim-fax 와 같은 방식).
 */
import { maskPhone, normalizePhone } from './hiraLinkSms.ts'

export const SMS_USAGE_TABLE = 'staff_sms_usage_logs'
export const SMS_USAGE_MIGRATION_FILE = '20261227_staff_sms_usage_logs.sql'

export type SmsMsgType = 'SMS' | 'LMS'
export const SMS_MSG_TYPES: readonly SmsMsgType[] = ['SMS', 'LMS']

export type SmsUsageKind = 'hyphen_auth' | 'pdf_upload'
export const SMS_USAGE_KINDS: readonly SmsUsageKind[] = ['hyphen_auth', 'pdf_upload']

/** 기본 단가(원) — 솔라피 정산 전 참고용 추정치. env 로 덮어쓴다. */
export const SMS_UNIT_COST_DEFAULT: Readonly<Record<SmsMsgType, number>> = Object.freeze({ SMS: 20, LMS: 50 })

/** 단가 덮어쓰기 환경변수 이름 (값 아님). */
export const SMS_UNIT_COST_ENV_KEYS: Readonly<Record<SmsMsgType, string>> = Object.freeze({
  SMS: 'SOLAPI_SMS_UNIT_COST',
  LMS: 'SOLAPI_LMS_UNIT_COST'
})

export interface SmsUnitCosts {
  SMS: number
  LMS: number
}

/** 예상 금액 안내 문구 — 기본값 그대로면 브리프 문구와 정확히 같다. */
export function smsUsageFootnote(costs: SmsUnitCosts = SMS_UNIT_COST_DEFAULT): string {
  return `예상 금액은 단가 설정(SMS ${costs.SMS}원 / LMS ${costs.LMS}원) 기준 참고치이며, 실제 청구는 솔라피 정산 내역 기준입니다.`
}

export const SMS_USAGE_FOOTNOTE = smsUsageFootnote(SMS_UNIT_COST_DEFAULT)

// ── 단가 ─────────────────────────────────────────────────────────────────────────

/** 단가 문자열 → 0 이상 정수(원). 비었거나 숫자가 아니면 fallback. */
export function parseSmsUnitCost(raw: unknown, fallback: number): number {
  const s = String(raw ?? '').trim()
  if (!/^\d{1,7}$/.test(s)) return fallback
  const n = Number(s)
  return Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000 ? n : fallback
}

/** Edge Function 환경변수(SOLAPI_SMS_UNIT_COST · SOLAPI_LMS_UNIT_COST) → 단가. */
export function resolveSmsUnitCosts(env: { sms?: unknown; lms?: unknown } = {}): SmsUnitCosts {
  return {
    SMS: parseSmsUnitCost(env.sms, SMS_UNIT_COST_DEFAULT.SMS),
    LMS: parseSmsUnitCost(env.lms, SMS_UNIT_COST_DEFAULT.LMS)
  }
}

export function smsUnitCostFor(msgType: SmsMsgType, costs: SmsUnitCosts = SMS_UNIT_COST_DEFAULT): number {
  return msgType === 'LMS' ? costs.LMS : costs.SMS
}

// ── 한국 시간 월 경계 ─────────────────────────────────────────────────────────────

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/** 그 시각이 속한 한국 시간 월 키 (YYYY-MM). 잘못된 값이면 현재 시각 기준. */
export function smsMonthKeyKst(at: Date | string | number = new Date()): string {
  let t = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : new Date(String(at ?? '')).getTime()
  if (!Number.isFinite(t)) t = Date.now()
  return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 7)
}

export function isValidSmsMonth(month: unknown): month is string {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false
  const y = Number(month.slice(0, 4))
  return y >= 2000 && y <= 2100
}

/** YYYY-MM → 한국 시간 그 달의 [시작, 다음 달 시작) UTC ISO 범위. 잘못된 달이면 null. */
export function smsMonthRangeKst(month: string): { startIso: string; endIso: string } | null {
  if (!isValidSmsMonth(month)) return null
  const y = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7)) - 1
  const start = Date.UTC(y, m, 1) - KST_OFFSET_MS
  const end = Date.UTC(y, m + 1, 1) - KST_OFFSET_MS
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString() }
}

/** '2026-12' → '2026년 12월' */
export function smsMonthLabel(month: string): string {
  if (!isValidSmsMonth(month)) return String(month ?? '')
  return `${month.slice(0, 4)}년 ${Number(month.slice(5, 7))}월`
}

/** ISO 시각 → 한국 시간 'YYYY-MM-DD HH:mm'. 잘못된 값이면 '—'. */
export function formatSmsKstDateTime(iso: unknown): string {
  const t = new Date(String(iso ?? '')).getTime()
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t + KST_OFFSET_MS)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

/** 원화 표시 — 1,234원 */
export function formatSmsWon(won: number): string {
  const n = Number.isFinite(won) ? Math.max(0, Math.round(won)) : 0
  return `${n.toLocaleString('ko-KR')}원`
}

// ── 원장 행 만들기 · 경고 ─────────────────────────────────────────────────────────

export interface StaffSmsUsageLogRow {
  staff_id: string
  kind: SmsUsageKind
  msg_type: SmsMsgType
  unit_cost: number
  masked_phone: string
  provider_message_id: string | null
}

export const MASKED_PHONE_RE = /^[0-9]{3}-\*{4}-[0-9]{4}$/

/**
 * edge 함수가 넣을 원장 1행 — 번호는 마스킹(maskPhone)만, 나머지는 검증된 값만.
 * 형식이 맞지 않으면 null(그냥 기록을 건너뛴다 — 문자 발송 응답은 실패시키지 않는다).
 */
export function buildStaffSmsUsageLog(input: {
  staffId: string
  kind: string
  msgType: string
  toPhone: string
  providerMessageId?: unknown
  costs?: SmsUnitCosts
}): StaffSmsUsageLogRow | null {
  const staffId = String(input.staffId ?? '').trim()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(staffId)) return null
  if (!(SMS_USAGE_KINDS as readonly string[]).includes(String(input.kind))) return null
  if (!(SMS_MSG_TYPES as readonly string[]).includes(String(input.msgType))) return null
  const phone = normalizePhone(String(input.toPhone ?? ''))
  if (!/^010\d{8}$/.test(phone)) return null
  const masked = maskPhone(phone)
  if (!MASKED_PHONE_RE.test(masked)) return null
  const costs = input.costs ?? SMS_UNIT_COST_DEFAULT
  const unitCost = smsUnitCostFor(input.msgType as SmsMsgType, costs)
  const rawPid = input.providerMessageId === undefined || input.providerMessageId === null ? '' : String(input.providerMessageId).trim()
  const providerMessageId = rawPid ? rawPid.slice(0, 128) : null
  return {
    staff_id: staffId,
    kind: input.kind as SmsUsageKind,
    msg_type: input.msgType as SmsMsgType,
    unit_cost: unitCost,
    masked_phone: masked,
    provider_message_id: providerMessageId
  }
}

/** 표가 아직 없거나(미적용 SQL) 스키마 캐시에 없는 오류인지. */
export function isSmsUsageTableMissing(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null
  const code = String(e?.code ?? '')
  const msg = String(e?.message ?? '')
  return code === '42P01' || code === 'PGRST205' || /relation .* does not exist|could not find the table/i.test(msg)
}

/** best-effort 기록 실패 경고 한 줄용 — 번호·토큰·고객 이름 없이 표 이름·코드만. */
export function smsUsageLogWarning(error: unknown): Record<string, string | boolean> {
  const e = error as { code?: unknown } | null
  const code = String(e?.code ?? '').trim() || 'UNKNOWN'
  const missingTable = isSmsUsageTableMissing(error)
  return {
    table: SMS_USAGE_TABLE,
    code,
    missingTable,
    note: missingTable
      ? `${SMS_USAGE_MIGRATION_FILE} 미적용 — 사용량 기록만 건너뜀(문자 발송은 완료).`
      : '사용량 기록 실패 — 문자 발송은 완료.'
  }
}

// ── 월별 집계 ────────────────────────────────────────────────────────────────────

export interface SmsUsageLedgerRow {
  staff_id?: unknown
  staff_name?: unknown
  msg_type?: unknown
  unit_cost?: unknown
  created_at?: unknown
}

export interface StaffSmsUsageRow {
  staffId: string
  staffName: string
  sms: number
  lms: number
  total: number
  cost: number
  lastSentAt: string
}

export interface SmsUsageTotals {
  sms: number
  lms: number
  total: number
  cost: number
  staffCount: number
}

function validUnitCost(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null
  const s = typeof raw === 'number' ? String(raw) : String(raw).trim()
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) && Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : null
}

function ledgerUnitCost(raw: unknown, msgType: SmsMsgType, fallback: SmsUnitCosts): number {
  const n = validUnitCost(raw)
  return n === null ? smsUnitCostFor(msgType, fallback) : n
}

/**
 * 원장 행들 → 직원별 월 집계 (SMS 건수·LMS 건수·합계 건수·예상 금액·마지막 발송일).
 * 금액은 행에 남은 unit_cost 스냅샷을 쓴다(없으면 현재 단가 fallback).
 * 정렬: 예상 금액 desc → 합계 건수 desc → 이름 asc. 알 수 없는 msg_type 행은 무시.
 */
export function aggregateStaffSmsUsage(
  rows: readonly SmsUsageLedgerRow[],
  opts: { names?: Record<string, string>; costs?: SmsUnitCosts } = {}
): { rows: StaffSmsUsageRow[]; totals: SmsUsageTotals } {
  const costs = opts.costs ?? SMS_UNIT_COST_DEFAULT
  const names = opts.names ?? {}
  const by = new Map<string, StaffSmsUsageRow>()
  for (const r of rows ?? []) {
    const staffId = String(r?.staff_id ?? '').trim()
    const msgType = String(r?.msg_type ?? '').trim() as SmsMsgType
    if (!staffId || !(SMS_MSG_TYPES as readonly string[]).includes(msgType)) continue
    const created = String(r?.created_at ?? '')
    const createdMs = new Date(created).getTime()
    const cost = ledgerUnitCost(r?.unit_cost, msgType, costs)
    let cur = by.get(staffId)
    if (!cur) {
      const nameFromRow = String(r?.staff_name ?? '').trim()
      cur = {
        staffId,
        staffName: String(names[staffId] ?? '').trim() || nameFromRow || '이름 없음',
        sms: 0,
        lms: 0,
        total: 0,
        cost: 0,
        lastSentAt: ''
      }
      by.set(staffId, cur)
    }
    if (msgType === 'SMS') cur.sms += 1
    else cur.lms += 1
    cur.total += 1
    cur.cost += cost
    const curLast = cur.lastSentAt ? new Date(cur.lastSentAt).getTime() : -Infinity
    if (Number.isFinite(createdMs) && createdMs > curLast) cur.lastSentAt = created
  }
  const list = [...by.values()].sort(
    (a, b) => b.cost - a.cost || b.total - a.total || a.staffName.localeCompare(b.staffName, 'ko')
  )
  const totals: SmsUsageTotals = { sms: 0, lms: 0, total: 0, cost: 0, staffCount: list.length }
  for (const r of list) {
    totals.sms += r.sms
    totals.lms += r.lms
    totals.total += r.total
    totals.cost += r.cost
  }
  return { rows: list, totals }
}

/** 원장 행들에서 보낸 시점 단가를 읽는다(종류별 가장 최근 행의 unit_cost). 없으면 fallback. */
export function inferSmsUnitCostsFromLedger(
  rows: readonly SmsUsageLedgerRow[],
  fallback: SmsUnitCosts = SMS_UNIT_COST_DEFAULT
): SmsUnitCosts {
  const out: SmsUnitCosts = { ...fallback }
  const newest: Record<SmsMsgType, number> = { SMS: -Infinity, LMS: -Infinity }
  for (const r of rows ?? []) {
    const msgType = String(r?.msg_type ?? '').trim() as SmsMsgType
    if (!(SMS_MSG_TYPES as readonly string[]).includes(msgType)) continue
    const n = validUnitCost(r?.unit_cost)
    if (n === null) continue
    const t = new Date(String(r?.created_at ?? '')).getTime()
    if (Number.isFinite(t) && t > newest[msgType]) {
      newest[msgType] = t
      out[msgType] = n
    }
  }
  return out
}
